import { crc32 } from 'node:zlib';

import { type Entry, fromBuffer, type ZipFile } from 'yauzl';

import { printableFileName } from '../file-names';
import type { ExtractedSource } from './limits';
import { MAX_PASSAGE_TEXT, MAX_PASSAGES, MAX_TEXT } from './limits';

// Run only in the bounded document worker. No archive path is written to disk,
// no HTML or remote reference is opened and no inner binary is decoded as text.
const expandedLimit = 16 * 1024 * 1024;
const partLimit = 256;
const plain = /\.(?:txt|md|csv|tsv|log|jsonl|srt|vtt)$/i;
const safeName = (s: string) =>
  printableFileName(s)
    .replace(/[\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 100);
function utf8(bytes: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0') || /^\s*%PDF-[0-9]/i.test(text))
    throw new Error('Binary data');
  return text;
}

function decodeQuoted(value: string) {
  if (/=(?![a-f\d]{2})/i.test(value))
    throw new Error('Invalid quoted-printable');
  return Buffer.from(
    value.replace(/=([\da-f]{2})/gi, (_, pair: string) =>
      String.fromCharCode(parseInt(pair, 16))
    ),
    'latin1'
  );
}
function decodeBase64(value: string) {
  const code = value.replace(/[ \t\r\n]/g, '');
  if (code.length % 4 || !/^[\da-z+/]*={0,2}$/i.test(code))
    throw new Error('Invalid base64');
  const bytes = Buffer.from(code, 'base64');
  if (bytes.toString('base64') !== code) throw new Error('Noncanonical base64');
  return bytes;
}
// MIME headers arrive as octets. Decode UTF-8 and RFC 2047 words separately
// from body transfer encodings to avoid turning accented names into mojibake.
function decodeHeader(value: string) {
  const header = utf8(Buffer.from(value, 'latin1'));
  const joined = header.replace(/\?=[ \t]+(?==\?[^? \t]+\?[bq]\?)/gi, '?=');
  return joined.replace(
    /=\?([^?\s]{1,60})\?([bq])\?([^?\s]+)\?=/gi,
    (_, charset: string, encoding: string, payload: string) => {
      if (!/^(?:utf-8|us-ascii)$/i.test(charset))
        throw new Error('Unknown header charset');
      const text = utf8(
        /^b$/i.test(encoding)
          ? decodeBase64(payload)
          : decodeQuoted(payload.replaceAll('_', ' '))
      );
      if (/[\r\n]/.test(text)) throw new Error('Invalid encoded header');
      return text;
    }
  );
}
function partFilename(value: string) {
  const extended = /(?:^|;)\s*(?:filename|name)\*\s*=\s*([^;]+)/i.exec(value);
  if (extended) {
    try {
      return decodeURIComponent(
        extended[1].trim().replace(/^utf-8'[^']*'/i, '')
      );
    } catch {
      return 'unsupported attachment';
    }
  }
  const normal =
    /(?:^|;)\s*(?:filename|name)\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(value);
  return normal?.[1] ?? normal?.[2]?.trim();
}

export async function readContainer(
  bytes: Buffer,
  name: string
): Promise<ExtractedSource> {
  const passages: ExtractedSource['passages'] = [];
  const notes = new Set<string>();
  let units = 0,
    expanded = 0,
    characters = 0;
  function note(text: string) {
    if (notes.size < 7) notes.add(text);
    else notes.add('Additional parts were omitted. Inspect the original.');
  }
  function append(label: string, text: string) {
    for (let offset = 0, part = 1; offset < text.length; part++) {
      const room = Math.min(MAX_PASSAGE_TEXT, MAX_TEXT - characters);
      if (room < 2 || passages.length >= MAX_PASSAGES) {
        note('The container reached the text limit.');
        return;
      }
      let end = Math.min(offset + room, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const piece = text.slice(offset, end);
      if (piece.trim())
        passages.push({ locator: label + ', part ' + part, text: piece });
      characters += piece.length;
      offset = end;
    }
  }
  function message(raw: Buffer, depth: number) {
    if (++units > partLimit || depth > 4) {
      note('Message nesting or part count exceeded the limit.');
      return;
    }
    const slot = units;
    const source = raw.toString('latin1');
    const split = source.search(/\r?\n\r?\n/);
    if (split <= 0 || split > 65536) {
      note('An email header was missing or too large.');
      return;
    }
    const lines = source
      .slice(0, split)
      .replace(/\r?\n[ \t]+/g, ' ')
      .split(/\r?\n/);
    const field = (name: string) =>
      lines
        .find(line => line.toLowerCase().startsWith(name + ':'))
        ?.slice(name.length + 1)
        .trim() ?? '';
    const type = field('content-type') || 'text/plain';
    const disposition = field('content-disposition');
    const attachment = partFilename(disposition) ?? partFilename(type);
    const label =
      'Email ' + slot + (attachment ? ' · ' + safeName(attachment) : '');
    const headers = lines
      .filter(line => /^(?:From|To|Cc|Subject|Date|Message-ID):/i.test(line))
      .map(line => {
        try {
          return decodeHeader(line);
        } catch {
          note(label + ' has an unsupported or invalid encoded header.');
          return '';
        }
      })
      .join('\n');
    if (headers) append(label + ' headers', headers);
    const body = source.slice(split).replace(/^\r?\n\r?\n/, '');
    if (/^multipart\//i.test(type)) {
      const boundary = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
      const key = boundary?.[1] || boundary?.[2];
      if (!key || key.length > 70) {
        note('Unreadable multipart email boundary.');
        return;
      }
      // Only a complete delimiter line ends a part. A prefix within plain
      // text, e.g. "--notes-follow" for boundary "notes", is evidence.
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const delimiter = new RegExp('^--' + escaped + '(--)?[ \\t]*\\r?$', 'gm');
      let from: number | undefined;
      let closed = false;
      for (const match of body.matchAll(delimiter)) {
        if (from !== undefined) {
          const chunk = body.slice(from, match.index).replace(/\r?\n$/, '');
          message(Buffer.from(chunk, 'latin1'), depth + 1);
        }
        if (match[1]) {
          closed = true;
          break;
        }
        if (units >= partLimit) {
          note('Message part limit reached.');
          break;
        }
        from = match.index + match[0].length + 1;
      }
      if (!closed || from === undefined)
        note('Email parts were truncated or malformed.');
      return;
    }
    if (
      !/^text\/(?:plain|csv|tab-separated-values)(?:;|$)/i.test(type) ||
      (attachment && !plain.test(attachment))
    ) {
      note(
        label +
          ' needs separate review. Binary and HTML content was not indexed.'
      );
      return;
    }
    const encoding = field('content-transfer-encoding').toLowerCase();
    try {
      let data: Buffer;
      if (encoding === 'base64') data = decodeBase64(body);
      else if (encoding === 'quoted-printable') {
        data = decodeQuoted(body.replace(/=\r?\n/g, ''));
      } else if (['', '7bit', '8bit'].includes(encoding))
        data = Buffer.from(body, 'latin1');
      else throw new Error('Unsupported transfer');
      const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1] ?? 'utf-8';
      if (!/^(?:utf-8|us-ascii)$/i.test(charset))
        throw new Error('Unsupported charset');
      append(label, utf8(data));
    } catch {
      note(label + ' could not be decoded safely.');
    }
  }
  async function archive(data: Buffer, depth: number): Promise<void> {
    if (depth > 2) {
      note('Nested archive depth exceeded the limit.');
      return;
    }
    const zip = await new Promise<ZipFile>((resolve, reject) =>
      fromBuffer(
        data,
        { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
        (err, zip) =>
          err || !zip ? reject(new Error('Invalid archive')) : resolve(zip)
      )
    );
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        zip.close();
        reject(new Error('Invalid archive'));
      };
      zip.once('error', stop);
      zip.once('end', () => {
        zip.close();
        resolve();
      });
      zip.on('entry', (entry: Entry) => {
        const slot = ++units;
        const name = safeName(entry.fileName);
        const label = 'Archive ' + slot + ' · ' + name;
        if (units > partLimit) {
          note('Archive part limit reached.');
          zip.close();
          resolve();
          return;
        }
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        if (entry.isEncrypted()) {
          note(label + ' is encrypted.');
          return zip.readEntry();
        }
        if (
          !plain.test(entry.fileName) &&
          !/[.](?:zip|eml)$/i.test(entry.fileName)
        ) {
          note(
            label +
              ' needs separate review. This format was not read inside the archive.'
          );
          return zip.readEntry();
        }
        if (
          entry.uncompressedSize > expandedLimit - expanded ||
          entry.uncompressedSize > Math.max(65536, entry.compressedSize * 100)
        ) {
          note(label + ' exceeds the safe expansion limit.');
          return zip.readEntry();
        }
        expanded += entry.uncompressedSize;
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) return stop();
          const chunks: Buffer[] = [];
          let length = 0;
          stream.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > entry.uncompressedSize) {
              stream.destroy();
              stop();
            } else chunks.push(chunk);
          });
          stream.once('error', stop);
          stream.once('end', () => {
            const consume = async () => {
              if (length !== entry.uncompressedSize)
                throw new Error('Truncated');
              const content = Buffer.concat(chunks);
              if (crc32(content) !== entry.crc32)
                throw new Error('CRC mismatch');
              if (/\.zip$/i.test(entry.fileName))
                await archive(content, depth + 1);
              else if (/\.eml$/i.test(entry.fileName)) message(content, 0);
              else append(label, utf8(content));
            };
            consume()
              .catch(() => note(label + ' was unreadable.'))
              .then(() => zip.readEntry())
              .catch(stop);
          });
        });
      });
      zip.readEntry();
    });
  }
  try {
    if (/\.eml$/i.test(name)) {
      if (bytes.length > expandedLimit)
        note('The message exceeds the safe email size limit.');
      else message(bytes, 0);
    } else await archive(bytes, 0);
  } catch {
    note(
      'The container is damaged, encrypted or unsafe to expand. Verify the original.'
    );
  }
  return {
    passages,
    sourceStatus: notes.size
      ? passages.length
        ? 'partial'
        : 'failed'
      : passages.length
        ? 'ready'
        : 'no-text',
    ...(notes.size ? { coverageNotes: [...notes] } : {}),
  };
}
