import type { FileHandle } from 'node:fs/promises';

import type {
  PhoneMessage,
  PhonePage,
  PhoneQuery,
} from '../../shared/ordin-discovery';

const aliases = {
  sender: [
    'sender',
    'sendername',
    'from',
    'fromname',
    'author',
    'participant',
    'contactname',
    'handle',
    'senderid',
    'fromnumber',
  ],
  recipient: [
    'recipient',
    'to',
    'tonumber',
    'receiver',
    'recipients',
    'toaddress',
  ],
  date: [
    'timestamp',
    'datetime',
    'dateandtime',
    'sentat',
    'datelocal',
    'messagedate',
    'date',
    'sentdate',
    'receivedat',
    'datecreated',
    'creationtime',
    'timestamputc',
  ],
  time: ['time', 'senttime', 'messagetime'],
  zone: ['timezone', 'tz', 'offset', 'utcoffset'],
  body: [
    'message',
    'messagetext',
    'messagebody',
    'text',
    'body',
    'content',
    'smsbody',
    'snippet',
  ],
  attachment: [
    'attachment',
    'attachments',
    'attachmentname',
    'attachmentfilename',
    'attachmentpath',
    'media',
    'filename',
    'mediafile',
    'voicefile',
  ],
  thread: [
    'conversation',
    'thread',
    'chat',
    'chatname',
    'threadid',
    'group',
    'groupname',
    'conversationid',
    'chatid',
  ],
  id: ['messageid', 'id', 'guid', 'msgid', 'recordid', 'rowid'],
  status: ['status', 'state', 'messagestatus', 'deleted', 'edited'],
  reply: [
    'replyto',
    'replytoid',
    'inreplyto',
    'repliedto',
    'quotedmessage',
    'quote',
    'replytomessageid',
    'reply',
  ],
};
type Column = keyof typeof aliases;
export function phoneColumns(row: string[]) {
  const headers = row.map(cell => cell.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const keys = Object.keys(aliases) as Column[];
  const fields = keys.map(
    key =>
      aliases[key].map(label => headers.indexOf(label)).find(i => i >= 0) ?? -1
  );
  const index = Object.fromEntries(
    keys.map((key, i) => [key, fields[i]])
  ) as Record<Column, number>;
  if (
    index.sender < 0 ||
    (index.date < 0 && index.time < 0) ||
    (index.body < 0 && index.attachment < 0)
  )
    return;
  if (fields.some(i => i >= 0 && headers.lastIndexOf(headers[i]) !== i)) return;
  return (cells: string[], locator: string): PhoneMessage | undefined => {
    if (cells.length !== row.length) return;
    const cell = (key: Column) => cells[index[key]] ?? '';
    const labeled = (key: Column) =>
      cell(key) ? row[index[key]] + ': ' + cell(key) : '';
    const sender = cell('sender'),
      recipient = cell('recipient'),
      body = cell('body'),
      attachment = cell('attachment'),
      reply = cell('reply'),
      status = labeled('status'),
      id = cell('id');
    const timestamp = [
      cell('date'),
      cell('time'),
      cell('zone') ||
        ((headers[index.date] ?? '').endsWith('utc') ? 'UTC' : ''),
    ]
      .filter(Boolean)
      .join(' ');
    if (!(body || attachment || status || reply)) return;
    return {
      sender,
      recipient,
      timestamp,
      body,
      attachment,
      thread: cell('thread'),
      reply,
      status,
      id,
      locator,
    };
  };
}

// Read the linked original through its verified handle. Match logical row
// numbering used by the regular text index, including quoted line breaks.
async function* records(
  handle: FileHandle,
  delimiter: string,
  signal: AbortSignal
) {
  const bytes = Buffer.alloc(65536);
  let decoder: TextDecoder | undefined,
    position = 0,
    quoted = false,
    closed = false,
    skipLF = false,
    cells: string[] = [],
    field = '',
    size = 0;
  while (true) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, position);
    if (!decoder)
      decoder = new TextDecoder(
        bytes[0] === 255 && bytes[1] === 254
          ? 'utf-16le'
          : bytes[0] === 254 && bytes[1] === 255
            ? 'utf-16be'
            : 'utf-8',
        { fatal: true }
      );
    const text = decoder.decode(bytes.subarray(0, bytesRead), {
      stream: !!bytesRead,
    });
    position += bytesRead;
    for (const ch of text) {
      if (skipLF) {
        skipLF = false;
        if (ch === '\n') continue;
      }
      size += ch.length;
      if (size > 2_000_000 || cells.length > 8192)
        throw new Error('Unsupported record');
      if (quoted) {
        if (ch === '"') {
          closed = true;
          quoted = false;
        } else field += ch;
      } else if (ch === '"' && (closed || !field)) {
        if (closed) field += ch;
        closed = false;
        quoted = true;
      } else if (ch === delimiter || ch === '\n' || ch === '\r') {
        cells.push(field);
        field = '';
        closed = false;
        if (ch !== delimiter) {
          yield cells;
          cells = [];
          size = 0;
          skipLF = ch === '\r';
        }
      } else if (closed || ch === '"') throw new Error('Invalid quoted field');
      else field += ch;
    }
    if (!bytesRead) break;
  }
  if (quoted) throw new Error('Missing closing quote');
  if (size) yield [...cells, field];
}

export function validatePhoneQuery(q: unknown): PhoneQuery {
  if (!q || typeof q !== 'object') throw new Error('Invalid request');
  const { start, search, thread } = q as PhoneQuery;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    typeof search !== 'string' ||
    search.length > 256 ||
    typeof thread !== 'string' ||
    thread.length > 512
  )
    throw new Error('Invalid phone query');
  return { start, search, thread };
}

export async function phoneRows(
  handle: FileHandle,
  delimiter: string,
  q: PhoneQuery,
  signal: AbortSignal
): Promise<PhonePage | null> {
  const result: PhonePage = { messages: [], threads: [], total: 0, omitted: 0 };
  const threads = new Set<string>();
  let index = 0,
    reader: ReturnType<typeof phoneColumns>,
    payload = 0;
  const needle = q.search.trim().toLowerCase();
  for await (const cells of records(handle, delimiter, signal)) {
    if (++index === 1) {
      reader = phoneColumns(cells);
      if (!reader) return null;
      continue;
    }
    if (cells.every(cell => !cell)) continue;
    const message = reader?.(cells, 'Row ' + index);
    if (!message) {
      result.omitted++;
      continue;
    }
    if (message.thread && message.thread.length <= 512 && threads.size < 250)
      threads.add(message.thread);
    if (q.thread && message.thread !== q.thread) continue;
    if (
      needle &&
      !Object.values(message).some(s => s.toLowerCase().includes(needle))
    )
      continue;
    if (
      result.total++ < q.start ||
      result.messages.length >= 50 ||
      payload > 1_000_000
    )
      continue;
    payload += cells.reduce((n, c) => n + c.length, 0);
    result.messages.push(message);
  }
  result.threads = [...threads];
  return result;
}
