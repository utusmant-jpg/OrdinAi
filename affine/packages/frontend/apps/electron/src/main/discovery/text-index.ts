import type { FileHandle } from 'node:fs/promises';
import { open } from 'node:fs/promises';

import {
  advanceTextLocation,
  caseExactPatterns,
  type DiscoveryPassage,
  type TextFindResult,
  textLocationLabel as locator,
  type TextMatch,
  type TextPage,
} from '../../shared/ordin-discovery';

const blockBytes = 12 * 1024;
const pageContext = 256;
const rowBytes = 24;
const encodings = ['utf-8', 'utf-16le', 'utf-16be'] as const;
type Encoding = (typeof encodings)[number];
type Point = { byte: number; line: number; column: number };
type Block = { point: Point; next: Point; text: string };
type DigestUpdate = { update: (bytes: Buffer) => unknown };
const newline = /\r\n|\r|\n/g;
const surrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

function advance(point: Point, text: string): Point {
  return {
    byte: point.byte,
    ...advanceTextLocation(point, text),
  };
}

async function read(
  handle: FileHandle,
  bytes: Buffer,
  length: number,
  at: number
) {
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(
      bytes,
      total,
      length - total,
      at + total
    );
    if (!bytesRead) throw new Error('Incomplete local text read');
    total += bytesRead;
  }
}

async function sourceEncoding(handle: FileHandle, size: number) {
  const bytes = Buffer.alloc(3);
  await read(handle, bytes, Math.min(size, 3), 0);
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return { encoding: encodings[1], byte: 2, prefix: bytes.subarray(0, 2) };
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return { encoding: encodings[2], byte: 2, prefix: bytes.subarray(0, 2) };
  const byte =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return { encoding: encodings[0], byte, prefix: bytes.subarray(0, byte) };
}

function decoder(encoding: Encoding) {
  return new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
}

async function* blocks(
  handle: FileHandle,
  size: number,
  encoding: Encoding,
  byte: number,
  digest?: DigestUpdate
): AsyncGenerator<Block> {
  const decode = decoder(encoding);
  const bytes = Buffer.allocUnsafe(blockBytes + 1);
  let point = { byte, line: 1, column: 1 };
  while (point.byte < size) {
    const remaining = size - point.byte;
    let count = Math.min(blockBytes, remaining);
    await read(handle, bytes, Math.min(bytes.length, remaining), point.byte);
    if (count < remaining) {
      if (encoding === 'utf-8') {
        while (count > blockBytes - 4 && (bytes[count] & 0xc0) === 0x80)
          count--;
      } else {
        const unit =
          encoding === 'utf-16le'
            ? bytes.readUInt16LE(count - 2)
            : bytes.readUInt16BE(count - 2);
        if (unit >= 0xd800 && unit <= 0xdbff) count -= 2;
      }
    }
    let text = decode.decode(bytes.subarray(0, count));
    if (text.includes('\0')) throw new Error('Unrecognized text encoding');
    if (count < remaining) {
      // Prefer complete lines without letting one unusually long line grow the buffer.
      const lf = text.lastIndexOf('\n');
      const cr = text.lastIndexOf('\r', text.length - 2);
      const end = Math.max(lf, cr) + 1;
      if (end > text.length / 2) {
        text = text.slice(0, end);
        count = Buffer.byteLength(
          text,
          encoding === 'utf-8' ? 'utf8' : 'utf16le'
        );
      } else if (text.endsWith('\r')) {
        text = text.slice(0, -1);
        count -= encoding === 'utf-8' ? 1 : 2;
      }
    }
    const next = { ...advance(point, text), byte: point.byte + count };
    digest?.update(bytes.subarray(0, count));
    yield { point, next, text };
    point = next;
  }
}

// Streams a delimited text file once and records the physical line on which
// every logical record starts. Quote state carries across block boundaries so
// a record spanning blocks — or one carrying embedded newlines inside quotes —
// still counts as exactly one record. Memory stays bounded: only the pending
// output buffer is held. Entry i of the output is the 1-based physical line
// where record i+1 starts; records end at newlines outside quotes, including
// empty records, while a trailing line terminator does not invent a record.
export async function writeTextRowIndex(
  handle: FileHandle,
  size: number,
  destination: string,
  delimiter: string,
  digest?: DigestUpdate
) {
  const { encoding, byte, prefix } = await sourceEncoding(handle, size);
  if (prefix.length) digest?.update(prefix);
  const output = await open(destination, 'wx', 0o600);
  const rows = Buffer.allocUnsafe(8 * 512);
  let used = 0;
  async function flush() {
    let written = 0;
    while (written < used) {
      const result = await output.write(rows, written, used - written);
      if (!result.bytesWritten)
        throw new Error('Could not save record locations');
      written += result.bytesWritten;
    }
    used = 0;
  }
  async function append(line: number) {
    rows.writeDoubleLE(line, used);
    used += 8;
    if (used === rows.length) await flush();
  }
  let inQuotes = false;
  let closeQuote = false;
  let fieldStart = true;
  let fieldStarted = false;
  let lastWasCR = false;
  let anyContent = false;
  let recordChars = false;
  let line = 1;
  let recordStartLine = 1;
  let records = 0;
  async function endRecord() {
    records++;
    await append(recordStartLine);
    // the newline that ended the record already advanced the physical line
    recordStartLine = line;
    fieldStart = true;
    fieldStarted = false;
    recordChars = false;
  }
  const delimiterCode = delimiter.charCodeAt(0);
  try {
    // Row parsing does not need block coordinates. Large encoded chunks avoid
    // per-12KB decode/location bookkeeping, while numeric code-unit scanning
    // avoids allocating one string per character. The parser state carries
    // across chunk boundaries exactly as it did for smaller decoded blocks.
    for await (const chunk of encodedChunks(
      handle,
      size,
      encoding,
      byte,
      digest
    )) {
      const text = chunk.text;
      for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        const newline = code === 13 || (code === 10 && !lastWasCR);
        if (code === 10 && lastWasCR && !inQuotes) {
          // the LF half of a CRLF pair is part of the terminator, never
          // content: it must not clear the field boundary state
          lastWasCR = false;
          continue;
        }
        if (inQuotes) {
          if (code === 34) {
            if (closeQuote) {
              // doubled quote inside a quoted field: an escaped quote,
              // the field stays quoted
              closeQuote = false;
            } else closeQuote = true;
            lastWasCR = false;
            continue;
          }
          if (!closeQuote) {
            if (newline) line++;
            if (!newline) recordChars = true;
            lastWasCR = code === 13;
            continue;
          }
          // the character that ends a quoted field belongs to the plain
          // context again: a newline there ends the record and counts the
          // line itself, exactly once
          inQuotes = false;
          closeQuote = false;
        }
        if (newline) {
          line++;
          await endRecord();
        } else if (code === 34 && fieldStart) {
          inQuotes = true;
          fieldStarted = true;
          anyContent = true;
          recordChars = true;
        } else if (code === delimiterCode) {
          fieldStart = true;
          recordChars = true;
        } else {
          const whitespace = trimWhitespaceCode(code);
          if (!whitespace) {
            anyContent = true;
            recordChars = true;
          }
          if (code !== 32 && code !== 9) {
            fieldStart = false;
            fieldStarted ||= !whitespace;
          }
        }
        lastWasCR = code === 13;
      }
    }
    // an unterminated final record counts when anything was written into
    // it — delimiters and quotes included; a trailing terminator has
    // already ended its record above and invents no phantom row
    if (recordChars || (anyContent && records === 0)) {
      records++;
      await append(recordStartLine);
    }
    await flush();
    return records;
  } finally {
    await output.close();
  }
}

function trimWhitespaceCode(code: number) {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

// Reads the row table produced by writeTextRowIndex. Returns the 1-based
// physical line where the record starts, or undefined when out of range.
export async function readTextRowLine(filename: string, row: number) {
  const index = await open(filename, 'r');
  try {
    const { size } = await index.stat();
    if (!Number.isSafeInteger(row) || row < 1 || (row - 1) * 8 + 8 > size)
      return undefined;
    const bytes = Buffer.allocUnsafe(8);
    await read(index, bytes, 8, (row - 1) * 8);
    const line = bytes.readDoubleLE(0);
    if (!Number.isSafeInteger(line) || line < 1)
      throw new Error('Invalid local record location');
    return line;
  } finally {
    await index.close();
  }
}

// Finds the logical record containing a physical line: the greatest record
// whose start line does not exceed it. Binary search over the row table.
export async function textRowAtLine(filename: string, line: number) {
  const index = await open(filename, 'r');
  const bytes = Buffer.allocUnsafe(8);
  async function startLine(row: number) {
    await read(index, bytes, 8, (row - 1) * 8);
    return bytes.readDoubleLE(0);
  }
  try {
    const { size } = await index.stat();
    const count = Math.floor(size / 8);
    if (!count || !Number.isSafeInteger(line) || line < 1) return undefined;
    let lo = 1;
    let hi = count;
    let best = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await startLine(mid)) <= line) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best || undefined;
  } finally {
    await index.close();
  }
}

export async function writeTextIndex(
  handle: FileHandle,
  size: number,
  destination: string,
  digest?: DigestUpdate
) {
  const { encoding, byte, prefix } = await sourceEncoding(handle, size);
  if (prefix.length) digest?.update(prefix);
  const output = await open(destination, 'wx', 0o600);
  const rows = Buffer.allocUnsafe(rowBytes * 256);
  let count = 0;
  let used = 0;
  let hasText = false;
  let end = { byte, line: 1, column: 1 };
  async function flush() {
    let written = 0;
    while (written < used) {
      const result = await output.write(rows, written, used - written);
      if (!result.bytesWritten)
        throw new Error('Could not save text locations');
      written += result.bytesWritten;
    }
    used = 0;
  }
  function append(point: Point) {
    rows.writeDoubleLE(point.byte, used);
    rows.writeDoubleLE(point.line, used + 8);
    rows.writeDoubleLE(point.column, used + 16);
    used += rowBytes;
  }
  try {
    await output.writeFile(Buffer.from([encodings.indexOf(encoding)]));
    for await (const block of blocks(handle, size, encoding, byte, digest)) {
      append(block.point);
      if (used === rows.length) await flush();
      end = block.next;
      hasText ||= !!block.text.trim();
      count++;
    }
    append(end);
    await flush();
    return hasText ? count : 0;
  } finally {
    await output.close();
  }
}

function pointAt(bytes: Buffer, offset: number): Point {
  const point = {
    byte: bytes.readDoubleLE(offset),
    line: bytes.readDoubleLE(offset + 8),
    column: bytes.readDoubleLE(offset + 16),
  };
  if (
    !Object.values(point).every(Number.isSafeInteger) ||
    point.byte < 0 ||
    point.line < 1 ||
    point.column < 1
  )
    throw new Error('Invalid local text location');
  return point;
}

function compare(
  a: Pick<Point, 'line' | 'column'>,
  b: Pick<Point, 'line' | 'column'>
) {
  return a.line - b.line || a.column - b.column;
}

export async function readTextPage(
  source: FileHandle,
  sourceBytes: number,
  filename: string,
  count: number,
  target: number | string,
  rowIndex?: string
): Promise<TextPage> {
  const index = await open(filename, 'r');
  try {
    const { size } = await index.stat();
    if (count < 1 || size !== 1 + (count + 1) * rowBytes)
      throw new Error('Invalid local text index');
    const rows = Buffer.alloc(rowBytes * 2);
    await read(index, rows, 1, 0);
    const encoding = encodings[rows[0]];
    if (!encoding) throw new Error('Invalid local text encoding');
    let page = typeof target === 'number' ? target : 0;
    let selected: { line: number; column: number } | undefined;
    let rowCitation: string | undefined;
    if (typeof target === 'string') {
      const rowMatch = /^Row (\d+)$/i.exec(target);
      const match = /^Lines? (\d+)(?:, column (\d+))?$/i.exec(target);
      if (rowMatch) {
        if (!rowIndex) throw new Error('Invalid text location');
        const row = Number(rowMatch[1]);
        if (!Number.isSafeInteger(row) || row < 1)
          throw new Error('Invalid text location');
        const startLine = await readTextRowLine(rowIndex, row);
        if (startLine === undefined) throw new Error('Unknown text row');
        selected = { line: startLine, column: 1 };
        rowCitation = 'Row ' + row;
      } else if (match) {
        selected = { line: Number(match[1]), column: Number(match[2] ?? 1) };
      } else throw new Error('Invalid text location');
      if (!Object.values(selected).every(n => Number.isSafeInteger(n) && n > 0))
        throw new Error('Invalid text location');
      let hi = count - 1;
      while (page < hi) {
        const mid = Math.ceil((page + hi) / 2);
        await read(index, rows, rowBytes, 1 + mid * rowBytes);
        if (compare(pointAt(rows, 0), selected) <= 0) page = mid;
        else hi = mid - 1;
      }
    }
    if (!Number.isSafeInteger(page) || page < 0 || page >= count)
      throw new Error('Unknown text page');
    await read(index, rows, rows.length, 1 + page * rowBytes);
    const start = pointAt(rows, 0);
    const end = pointAt(rows, rowBytes);
    const decode = decoder(encoding);
    const readBlock = async (from: number, to: number) => {
      const length = to - from;
      if (from < 0 || to > sourceBytes || length < 1 || length > blockBytes)
        throw new Error('Invalid local text range');
      const bytes = Buffer.allocUnsafe(length);
      await read(source, bytes, length, from);
      return decode.decode(bytes);
    };
    let text = await readBlock(start.byte, end.byte);
    let offset = 0;
    if (selected) {
      if (compare(selected, start) < 0 || compare(selected, end) >= 0)
        throw new Error('Unknown text location');
      let line = start.line;
      for (const delim of text.matchAll(newline)) {
        if (line === selected.line) break;
        line++;
        offset = delim.index + delim[0].length;
      }
      const lineStart = offset;
      offset += selected.column - (line === start.line ? start.column : 1);
      for (const pair of text.slice(lineStart).matchAll(surrogatePair)) {
        if (lineStart + pair.index >= offset) break;
        offset++;
      }
      if (
        offset >= text.length ||
        compare(advance(start, text.slice(0, offset)), selected)
      )
        throw new Error('Unknown text location');
      if (text.length - offset < pageContext && page + 1 < count) {
        await read(index, rows, rowBytes, 1 + (page + 2) * rowBytes);
        const continuation = await readBlock(end.byte, pointAt(rows, 0).byte);
        const cut = /[\uD800-\uDBFF]/.test(continuation[pageContext - 1])
          ? pageContext + 1
          : pageContext;
        text += continuation.slice(0, cut);
      }
      if (offset < pageContext && page > 0) {
        await read(index, rows, rowBytes, 1 + (page - 1) * rowBytes);
        const previous = await readBlock(pointAt(rows, 0).byte, start.byte);
        let cut = Math.max(0, previous.length - pageContext);
        if (
          /[\uDC00-\uDFFF]/.test(previous[cut]) ||
          previous.slice(cut - 1, cut + 1) === '\r\n'
        )
          cut = Math.max(0, cut - 1);
        const context = previous.slice(cut);
        offset += context.length;
        text = context + text;
      }
    }
    return {
      page,
      pages: count,
      locator: locator(start),
      ...(selected ? { citation: rowCitation ?? locator(selected) } : {}),
      offset,
      text,
    };
  } finally {
    await index.close();
  }
}

// Search scans stream the file in large chunks rather than the 12KB
// indexing blocks: the indexing granularity exists for random-access pages,
// but a sequential scan pays per-iteration cost, so multi-gigabyte logs were
// reading far slower than the disk. Chunk boundaries keep the same
// encoding-safety and CRLF rules as blocks() so locators and digests match
// the indexing pass exactly.
const scanChunkBytes = 1024 * 1024;
async function* encodedChunks(
  handle: FileHandle,
  size: number,
  encoding: Encoding,
  byte: number,
  digest?: DigestUpdate
): AsyncGenerator<{ text: string; bytes: number }> {
  const decode = decoder(encoding);
  const unit = encoding === 'utf-8' ? 1 : 2;
  const bytes = Buffer.allocUnsafe(scanChunkBytes + 2);
  while (byte < size) {
    const remaining = size - byte;
    let count = Math.min(scanChunkBytes - (scanChunkBytes % unit), remaining);
    await read(handle, bytes, Math.min(bytes.length, remaining), byte);
    if (count < remaining) {
      if (encoding === 'utf-8') {
        while (count > scanChunkBytes - 4 && (bytes[count] & 0xc0) === 0x80)
          count--;
      } else {
        const unit2 =
          encoding === 'utf-16le'
            ? bytes.readUInt16LE(count - 2)
            : bytes.readUInt16BE(count - 2);
        if (unit2 >= 0xd800 && unit2 <= 0xdbff) count -= 2;
      }
    }
    let text = decode.decode(bytes.subarray(0, count));
    if (text.includes('\0')) throw new Error('Unrecognized text encoding');
    if (count < remaining && text.endsWith('\r')) {
      text = text.slice(0, -1);
      count -= encoding === 'utf-8' ? 1 : 2;
    }
    digest?.update(bytes.subarray(0, count));
    yield { text, bytes: count };
    byte += count;
  }
}
async function* scanChunks(
  handle: FileHandle,
  size: number,
  encoding: Encoding,
  byte: number,
  digest?: DigestUpdate
): AsyncGenerator<Block> {
  let point = { byte, line: 1, column: 1 };
  for await (const chunk of encodedChunks(
    handle,
    size,
    encoding,
    byte,
    digest
  )) {
    const next = {
      ...advance(point, chunk.text),
      byte: point.byte + chunk.bytes,
    };
    yield { point, next, text: chunk.text };
    point = next;
  }
}

const escape = (term: string) => term.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

// The scan core is shared by the in-process fallback and the pipelined
// streaming worker: identical regex semantics, identifier token boundaries,
// cross-chunk overlap handling, match cap and locator computation.
export type TextScanner = {
  scan(block: Block, after: string): boolean;
  result(): TextFindResult;
  readonly limited: boolean;
  readonly tail: number;
  readonly term: string;
};
export function createTextScanner(
  search: string,
  mode?: 'identifier'
): TextScanner | undefined {
  const term = search.trim();
  if (!term) return undefined;
  const tokenChar = '[\\p{L}\\p{M}\\p{N}]';
  const pattern = new RegExp(
    mode === 'identifier'
      ? `(?<!${tokenChar}[-._/]?)${escape(term)}(?!(?:[-._/])?${tokenChar})`
      : escape(term),
    'giu'
  );
  const matches: TextMatch[] = [];
  let limited = false;
  let consumed = 0;
  let left = '';
  return {
    tail: term.length + 85,
    term,
    get limited() {
      return limited;
    },
    scan(block: Block, after: string) {
      const text = left + block.text + after;
      const limit = left.length + block.text.length;
      pattern.lastIndex = left.length + consumed;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text))) {
        if (match.index >= limit) break;
        if (matches.length === 200) {
          limited = true;
          break;
        }
        const end = match.index + match[0].length;
        matches.push({
          locator: locator(
            advance(block.point, text.slice(left.length, match.index))
          ),
          before: text.slice(Math.max(0, match.index - 55), match.index),
          text: match[0],
          after: text.slice(end, end + 85),
        });
        consumed = end;
      }
      consumed = Math.max(0, consumed - limit);
      if (mode === 'identifier') left = block.text.slice(-4);
      return false;
    },
    result() {
      return { matches, limited };
    },
  };
}
export type { Block, Encoding, Point };
export { advance as advancePointInternal };

export async function findText(
  handle: FileHandle,
  size: number,
  search: string,
  signal?: AbortSignal,
  mode?: 'identifier',
  digest?: DigestUpdate
): Promise<TextFindResult> {
  const term = search.trim();
  if (!term) return { matches: [], limited: false };
  const tokenChar = '[\\p{L}\\p{M}\\p{N}]';
  const pattern = new RegExp(
    mode === 'identifier'
      ? `(?<!${tokenChar}[-._/]?)${escape(term)}(?!(?:[-._/])?${tokenChar})`
      : escape(term),
    'giu'
  );
  const tail = term.length + 85;
  const { encoding, byte, prefix } = await sourceEncoding(handle, size);
  if (prefix.length) digest?.update(prefix);
  const matches: TextMatch[] = [];
  let limited = false;
  let prior: Block | undefined;
  let consumed = 0;
  let left = '';
  function scan(block: Block, after: string) {
    const text = left + block.text + after;
    const limit = left.length + block.text.length;
    pattern.lastIndex = left.length + consumed;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      if (match.index >= limit) break;
      if (matches.length === 200) {
        limited = true;
        break;
      }
      const end = match.index + match[0].length;
      matches.push({
        locator: locator(
          advance(block.point, text.slice(left.length, match.index))
        ),
        before: text.slice(Math.max(0, match.index - 55), match.index),
        text: match[0],
        after: text.slice(end, end + 85),
      });
      consumed = end;
    }
    consumed = Math.max(0, consumed - limit);
    if (mode === 'identifier') left = block.text.slice(-4);
    return false;
  }
  for await (const block of scanChunks(handle, size, encoding, byte, digest)) {
    signal?.throwIfAborted();
    if (!limited && prior) scan(prior, block.text.slice(0, tail));
    prior = block;
  }
  if (!limited && prior) scan(prior, '');
  return { matches, limited };
}

export async function textCandidates(
  handle: FileHandle,
  size: number,
  terms: string[],
  exactTerms: string[] = [],
  digest?: DigestUpdate
): Promise<DiscoveryPassage[]> {
  const { encoding, byte, prefix } = await sourceEncoding(handle, size);
  if (prefix.length) digest?.update(prefix);
  type Candidate = { score: number; passage: DiscoveryPassage };
  const best: Candidate[] = [];
  const bestByPattern = new Map<RegExp, Candidate>();
  const samples =
    !terms.length && !exactTerms.length
      ? new Map<number, DiscoveryPassage>()
      : undefined;
  const width = 1100;
  const exact = caseExactPatterns(exactTerms);
  const overlap = exact.length
    ? 288
    : Math.max(1, ...terms.map(term => term.length)) - 1;
  const beforeToken = exact.length ? /[\p{L}\p{N}_/-]\.?$/u : /[\p{L}\p{N}]$/u;
  const afterToken = exact.length
    ? /^\.?(?:[\p{L}\p{N}_/-])/u
    : /^[\p{L}\p{N}]/u;
  const headToken = exact.length ? /^[\p{L}\p{N}_/.-]+/u : /^[\p{L}\p{N}]+/u;
  const tailToken = exact.length ? /[\p{L}\p{N}_/.-]+$/u : /[\p{L}\p{N}]+$/u;
  let prior: Block | undefined;
  let preceding = '';
  function scan(block: Block, after: string) {
    const full = block.text + after;
    let point = block.point;
    for (let start = 0; start < block.text.length;) {
      let next = Math.min(start + width, block.text.length);
      if (/[\uD800-\uDBFF]/.test(full[next - 1])) next--;
      if (full[next - 1] === '\r' && full[next] === '\n') next--;
      let end = Math.min(next + overlap, full.length);
      if (/[\uD800-\uDBFF]/.test(full[end - 1])) end++;
      const before = start
        ? full.slice(Math.max(0, start - 2), start)
        : preceding;
      const suffix = full.slice(end, end + 2);
      const window = full.slice(start, end);
      const head = beforeToken.test(before)
        ? (window.match(headToken)?.[0] ?? '')
        : '';
      const excerpt = afterToken.test(suffix)
        ? window.slice(head.length).replace(tailToken, '')
        : window.slice(head.length);
      const hits = exact.filter(pattern => {
        const match = pattern.exec(excerpt);
        return match && start + head.length + match.index < next;
      });
      if (samples && excerpt.trim()) {
        const position =
          block.point.byte +
          (block.next.byte - block.point.byte) * (start / block.text.length);
        const bucket = Math.min(11, Math.floor(12 * (position / size)));
        if (!samples.has(bucket) || bucket === 11)
          samples.set(bucket, {
            locator: locator(advance(point, head)),
            text: excerpt,
          });
      } else if (!samples && (!exact.length || hits.length) && excerpt.trim()) {
        const tokens = new Set(
          excerpt.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)
        );
        const score =
          hits.length * 40 + terms.filter(term => tokens.has(term)).length;
        const candidate = {
          score,
          passage: { locator: locator(advance(point, head)), text: excerpt },
        };
        for (const pattern of hits) {
          if (score > (bestByPattern.get(pattern)?.score ?? -1))
            bestByPattern.set(pattern, candidate);
        }
        if (best.length < 12 || score > best[best.length - 1].score) {
          best.push(candidate);
          best.sort((a, b) => b.score - a.score);
          if (best.length > 12) best.pop();
        }
      }
      point = advance(point, full.slice(start, next));
      start = next;
    }
    preceding = block.text.slice(-2);
  }
  for await (const block of blocks(handle, size, encoding, byte, digest)) {
    if (prior) scan(prior, block.text.slice(0, overlap + 3));
    prior = block;
  }
  if (prior) scan(prior, '');
  if (samples) return [...samples.values()];
  return [...new Set([...bestByPattern.values(), ...best])]
    .slice(0, 12)
    .map(hit => hit.passage);
}
