import { crc32 } from 'node:zlib';

import { load } from 'cheerio';
import { parser as createParser } from 'sax';
import { type Entry, fromBuffer, open, type ZipFile } from 'yauzl';

import type {
  DiscoveryPassage,
  PhoneMessage,
} from '../../shared/ordin-discovery';
import {
  type ExtractedSource,
  MAX_PASSAGE_TEXT,
  MAX_PASSAGES,
  MAX_TEXT,
} from './limits';
import { phoneColumns } from './phone-records';

// In the document worker only. Keep complete structured records together.
// Each includes a stable reference into the original, independent of paging.
class MessageIndex {
  passages: DiscoveryPassage[] = [];
  count = 0;
  size = 0;
  omitted = 0;
  start = 1;
  current = '';
  add(message: PhoneMessage) {
    const line = JSON.stringify(message);
    if (
      line.length > MAX_PASSAGE_TEXT ||
      this.size + line.length + 1 > MAX_TEXT
    ) {
      this.omitted++;
      return;
    }
    if (this.current.length + line.length + 1 > MAX_PASSAGE_TEXT) this.flush();
    if (this.passages.length >= MAX_PASSAGES) {
      this.omitted++;
      return;
    }
    if (this.current) this.current += '\n';
    this.current += line;
    this.count++;
    this.size += line.length + 1;
  }
  flush() {
    if (!this.current) return;
    this.passages.push({
      locator:
        this.start === this.count
          ? 'Message ' + this.count
          : 'Messages ' + this.start + '–' + this.count,
      text: this.current,
    });
    this.start = this.count + 1;
    this.current = '';
  }
  result(): ExtractedSource {
    this.flush();
    return {
      sourceStatus: !this.count
        ? 'unsupported'
        : this.omitted
          ? 'partial'
          : 'ready',
      passages: this.passages,
      coverageNotes: [
        this.count
          ? 'Message records only. Attachments are referenced by name.'
          : 'No supported message records found.',
        ...(this.omitted
          ? [this.omitted + ' message records could not be indexed.']
          : []),
      ],
    };
  }
}
const empty = (locator: string): PhoneMessage => ({
  locator,
  thread: '',
  id: '',
  sender: '',
  recipient: '',
  timestamp: '',
  body: '',
  reply: '',
  attachment: '',
  status: '',
});

export function readPhoneHtml(text: string): ExtractedSource {
  // Cheerio only parses markup. Never instantiate a browser or resolve links.
  const $ = load(text, { scriptingEnabled: false });
  $('script,style,iframe,object,template,noscript,svg').remove();
  $('br').replaceWith('\n');
  const out = new MessageIndex();
  $('table').each((tableIndex, table) => {
    const rows = $(table)
      .find('tr')
      .filter((_, r) => $(r).closest('table')[0] === table);
    const cells = (row: typeof table) =>
      $(row)
        .children('td,th')
        .toArray()
        .map(cell => $(cell).text().trim());
    const columns = rows.length ? phoneColumns(cells(rows[0])) : undefined;
    if (!columns) return;
    rows.slice(1).each((i, row) => {
      const record = columns(
        cells(row),
        'Table ' + (tableIndex + 1) + ', row ' + (i + 2)
      );
      if (record) out.add(record);
      else out.omitted++;
    });
  });
  if (!out.count) {
    const selector =
      '.message.default, [data-message-id], .message:has(> .sent), .message:has(> .received)';
    const nodes = $(selector);
    const ids = new Map(
      nodes.toArray().map((node, i) => [node, 'Message ' + (i + 1)])
    );
    const header = $('.page_header .text').first().text().trim();
    nodes.each((i, node) => {
      const item = $(node);
      // iMessage HTML can embed replies inside a parent message. Never
      // attribute text, media, or edit history to the enclosing sender.
      const own = (sel: string) =>
        item.find(sel).filter((_, el) => $(el).closest(selector)[0] === node);
      if (item.children('.sent,.received').length) {
        const m = empty('Message ' + (i + 1));
        m.id = item.attr('data-message-id') || item.attr('id') || '';
        m.timestamp = own('p .timestamp').first().text().trim();
        m.sender = own('p .sender').first().text().trim();
        m.reply = ids.get(item.parents('.message').first()[0]) ?? '';
        m.body = own('.subject,.message_part .bubble')
          .toArray()
          .map(el => $(el).text().trim())
          .filter(Boolean)
          .join('\n');
        m.status = own('.edited tr,.tapback')
          .toArray()
          .map(el =>
            $(el).is('tr')
              ? $(el)
                  .children('td,th')
                  .toArray()
                  .map(cell => $(cell).text().trim())
                  .filter(Boolean)
                  .join(' · ')
              : $(el).text().trim()
          )
          .filter(Boolean)
          .join(' · ');
        m.attachment = own(
          '.message_part img,.message_part video,.message_part audio,.message_part source'
        )
          .toArray()
          .map(el => {
            const src = $(el).attr('src') ?? '';
            return (
              $(el).attr('alt') ||
              (/^data:/i.test(src)
                ? 'Embedded media'
                : src.split(/[\\/]/).pop()) ||
              'Media'
            );
          })
          .join(' · ');
        if (m.timestamp && (m.body || m.status || m.attachment)) out.add(m);
        else out.omitted++;
        return;
      }
      const field = (sel: string) => own(sel).first().text().trim();
      const m = empty('Message ' + (i + 1));
      m.id = item.attr('data-message-id') || item.attr('id') || '';
      m.thread = item.attr('data-thread') || header;
      m.timestamp =
        item.attr('data-timestamp') ||
        own('.date').first().attr('title') ||
        field('.date,.timestamp');
      m.sender = item.attr('data-sender') || field('.from_name,.sender');
      m.body = field('.text,.body-text');
      m.reply = field('.reply_to,.reply');
      m.attachment =
        field('.media_wrap .title,.attachment') ||
        own('.media_wrap a').first().attr('href') ||
        '';
      m.status = field('.status,.edited');
      if (m.timestamp && (m.body || m.attachment || m.status)) out.add(m);
      else out.omitted++;
    });
  }
  return out.result();
}

function reportReader(out: MessageIndex) {
  const parser = createParser(true, {
    strictEntities: true,
  });
  const stack: { kind: string; name: string; id: string }[] = [];
  let current: PhoneMessage | undefined,
    depth = 0,
    ordinal = 0,
    size = 0;
  parser.onerror = error => {
    throw error;
  };
  parser.ondoctype = () => {
    throw new Error('Unsupported document type');
  };
  parser.onopentag = ({ name, attributes: a }) => {
    if (stack.length > 120) throw new Error('Report nesting limit');
    const kind = name.slice(name.lastIndexOf(':') + 1).toLowerCase();
    const type = (kind === 'model' ? a.type : a.name)?.toLowerCase() || '';
    stack.push({ kind, name: type, id: a.id || '' });
    if (
      kind === 'model' &&
      !current &&
      ['instantmessage', 'sms', 'mms', 'message'].includes(type)
    ) {
      depth = stack.length;
      current = empty('Record ' + ++ordinal);
      current.id = a.id || '';
      current.thread =
        stack.find(f => f.kind === 'model' && f.name === 'chat')?.id || '';
      if (a.deleted) current.status = 'Deleted: ' + a.deleted;
      size = 0;
    }
  };
  parser.ontext = parser.oncdata = value => {
    if (!current || stack.at(-1)?.kind !== 'value' || size > MAX_PASSAGE_TEXT)
      return;
    size += value.length;
    const fields = stack.slice(depth, -1).map(f => f.name);
    const field = fields.at(-1);
    if (!field) return;
    if (fields.length === 1) {
      if (['body', 'text', 'content', 'message'].includes(field))
        current.body += value;
      else if (['time', 'timestamp', 'date'].includes(field))
        current.timestamp += value;
      else if (['from', 'sender', 'address'].includes(field))
        current.sender += value;
      else if (['to', 'recipient'].includes(field)) current.recipient += value;
      else if (['replyto', 'replytomessageid', 'quotedmessage'].includes(field))
        current.reply += value;
      else if (['status', 'messagestatus', 'edited'].includes(field))
        current.status += (current.status ? ' · ' : '') + value;
      else if (['attachment', 'filename'].includes(field))
        current.attachment += value;
    } else if (
      fields.includes('attachment') ||
      fields.includes('attachments')
    ) {
      if (['filename', 'name', 'url', 'path'].includes(field))
        current.attachment += (current.attachment ? ' · ' : '') + value;
    } else if (
      ['identifier', 'name', 'address', 'phonenumber'].includes(field)
    ) {
      if (fields[0] === 'from' || fields[0] === 'sender')
        current.sender += (current.sender ? ' · ' : '') + value;
      if (fields[0] === 'to' || fields[0] === 'recipient')
        current.recipient += (current.recipient ? ' · ' : '') + value;
    }
  };
  parser.onclosetag = () => {
    if (current && stack.length === depth) {
      if (size <= MAX_PASSAGE_TEXT && (current.body || current.attachment))
        out.add(current);
      else out.omitted++;
      current = undefined;
    }
    stack.pop();
  };
  return parser;
}

// Scan just the central directory and one report. Never extract ZIP members,
// follow archive paths, or materialize a phone image in the JS heap.
export function readUfdr(input: Buffer | string): Promise<ExtractedSource> {
  return new Promise((resolve, reject) => {
    const ready = (error: Error | null, zip?: ZipFile) => {
      if (error || !zip) {
        reject(error ?? new Error('Unreadable archive'));
        return;
      }
      let report: Entry | undefined,
        count = 0;
      const fail = () => {
        zip.close();
        reject(new Error('Invalid UFDR report'));
      };
      zip.once('error', fail);
      zip.on('entry', (e: Entry) => {
        if (++count > 500000) return fail();
        if (/^(?:[^/]+\/)?report\.xml$/i.test(e.fileName)) {
          if (
            report ||
            e.isEncrypted() ||
            e.uncompressedSize > 512 * 1024 * 1024
          )
            return fail();
          report = e;
        }
        zip.readEntry();
      });
      zip.once('end', () => {
        const entry = report;
        if (!entry) return fail();
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail();
          void (async () => {
            let crc = 0,
              total = 0;
            const out = new MessageIndex(),
              parser = reportReader(out);
            let decoder: TextDecoder | undefined;
            for await (const chunk of stream) {
              total += chunk.length;
              if (total > entry.uncompressedSize)
                throw new Error('Unexpected report size');
              crc = crc32(chunk, crc);
              decoder ??= new TextDecoder(
                chunk[0] === 255 && chunk[1] === 254
                  ? 'utf-16le'
                  : chunk[0] === 254 && chunk[1] === 255
                    ? 'utf-16be'
                    : 'utf-8',
                { fatal: true }
              );
              parser.write(decoder.decode(chunk, { stream: true }));
            }
            parser.write(decoder?.decode() ?? '');
            parser.close();
            if (total !== entry.uncompressedSize || crc !== entry.crc32)
              throw new Error('Report checksum failed');
            zip.close();
            resolve(out.result());
          })().catch(fail);
        });
      });
      zip.readEntry();
    };
    const options = {
      lazyEntries: true,
      autoClose: false,
      validateEntrySizes: true,
    };
    if (typeof input === 'string') open(input, options, ready);
    else fromBuffer(input, options, ready);
  });
}
