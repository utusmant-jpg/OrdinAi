import { crc32 } from 'node:zlib';

import createPdfium from '@toeverything/pdfium';
import { DOMParser } from '@xmldom/xmldom';
import { type Entry, fromBuffer, open, type ZipFile } from 'yauzl';

import type {
  DiscoveryPassage,
  SourceFormat,
} from '../../shared/ordin-discovery';
import { readContainer } from './containers';
import {
  type ExtractedSource,
  MAX_PASSAGE_TEXT,
  MAX_PASSAGES,
  MAX_TEXT,
} from './limits';
import { readPhoneHtml, readUfdr } from './phone-export';

const MAX_COVERAGE_NOTE_LENGTH = 1024;

class Passages {
  constructor(
    readonly maxText = MAX_TEXT,
    readonly maxPassages = MAX_PASSAGES
  ) {}

  passages: DiscoveryPassage[] = [];
  characters = 0;
  clipped = false;
  private readonly notes: string[] = [];
  note(text: string) {
    const suffix = '… (additional details omitted)';
    const note =
      text.length > MAX_COVERAGE_NOTE_LENGTH
        ? text.slice(0, MAX_COVERAGE_NOTE_LENGTH - suffix.length) + suffix
        : text;
    if (!this.notes.includes(note) && this.notes.length < 8)
      this.notes.push(note);
  }
  add(raw: string, page?: number, rowLocator?: string) {
    const preserveEdges = !!rowLocator;
    let remaining = raw.replace(/\r\n?/g, '\n').replace(/\0/g, '');
    if (!preserveEdges) remaining = remaining.trim();
    let part = 1;
    let added = false;
    const multipart = remaining.length > MAX_PASSAGE_TEXT;
    while (remaining.length) {
      const room = Math.min(MAX_PASSAGE_TEXT, this.maxText - this.characters);
      if (room < 2 || this.passages.length >= this.maxPassages) {
        this.clipped = true;
        return added ? 'partial' : 'empty';
      }
      let end = Math.min(remaining.length, room);
      if (end < remaining.length) {
        const split = remaining.lastIndexOf('\n', end - 1);
        if (split > end / 2) end = split;
        else if (
          remaining.charCodeAt(end - 1) >= 0xd800 &&
          remaining.charCodeAt(end - 1) <= 0xdbff
        )
          end--;
      }
      if (!end) end = 1;
      const slice = remaining.slice(0, end);
      const text = preserveEdges ? slice : slice.trim();
      if (text.trim()) {
        const locator = rowLocator
          ? rowLocator + (multipart ? ', part ' + part : '')
          : page
            ? `Page ${page}${multipart ? ', part ' + part : ''}`
            : `Section ${this.passages.length + 1}`;
        this.passages.push({ locator, text });
        this.characters += text.length;
        added = true;
        part++;
      }
      remaining = remaining.slice(end);
      if (!preserveEdges) remaining = remaining.trimStart();
    }
    return 'complete';
  }
  result(): ExtractedSource {
    return {
      sourceStatus: this.passages.length
        ? this.clipped
          ? 'partial'
          : 'ready'
        : 'no-text',
      passages: this.passages,
      ...(this.notes.length ? { coverageNotes: this.notes } : {}),
    };
  }
}

function decode(bytes: Buffer) {
  if (bytes[0] === 255 && bytes[1] === 254)
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255)
    return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('Unrecognized text encoding');
  return text;
}

// Private chat originals are local staged paths. Read only the named XML
// members by offset so embedded images and recordings never enter RAM here.
// Existing case importers can continue to pass their in-memory archives.
function openOffice(
  source: string | Buffer,
  options: { lazyEntries: true; validateEntrySizes: true },
  callback: (error: Error | null, archive: ZipFile) => void
) {
  if (typeof source === 'string')
    open(source, { ...options, autoClose: false }, callback);
  else fromBuffer(source, options, callback);
}

function readDocumentXml(bytes: Buffer | string) {
  return new Promise<Buffer>((resolve, reject) => {
    openOffice(
      bytes,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip?: ZipFile) => {
        if (error || !zip) {
          reject(new Error('Unreadable Word document'));
          return;
        }
        let entries = 0;
        const fail = () => {
          zip.close();
          reject(new Error('Unreadable Word document'));
        };
        zip.on('error', fail);
        zip.on('end', fail);
        zip.on('entry', (entry: Entry) => {
          if (++entries > 12000) return fail();
          if (entry.fileName !== 'word/document.xml') {
            zip.readEntry();
            return;
          }
          const limit = 12 * 1024 * 1024;
          if (entry.uncompressedSize > limit) return fail();
          zip.openReadStream(entry, (e, stream) => {
            if (e || !stream) return fail();
            const chunks: Buffer[] = [];
            let total = 0;
            stream.on('error', fail);
            stream.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > limit) {
                stream.destroy();
                fail();
              } else chunks.push(chunk);
            });
            stream.on('end', () => {
              zip.close();
              const data = Buffer.concat(chunks);
              if (crc32(data) !== entry.crc32) return fail();
              resolve(data);
            });
          });
        });
        zip.readEntry();
      }
    );
  });
}

async function readZipEntries(
  bytes: Buffer | string,
  include: (name: string) => boolean
) {
  return new Promise<Map<string, Buffer>>((resolve, reject) => {
    openOffice(
      bytes,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip?: ZipFile) => {
        if (error || !zip) {
          reject(new Error('Unreadable spreadsheet'));
          return;
        }
        const entries = new Map<string, Buffer>();
        const entryLimit = 32 * 1024 * 1024;
        const totalLimit = 96 * 1024 * 1024;
        let count = 0,
          total = 0,
          settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          zip.close();
          reject(new Error('Unreadable spreadsheet'));
        };
        const done = () => {
          if (settled) return;
          settled = true;
          zip.close();
          resolve(entries);
        };
        zip.on('error', fail);
        zip.on('end', done);
        zip.on('entry', (entry: Entry) => {
          if (settled) return;
          if (++count > 12000) return fail();
          const name = entry.fileName.replace(/\\/g, '/');
          if (entries.has(name.toLowerCase())) return fail();
          if (!include(name)) {
            zip.readEntry();
            return;
          }
          if (
            entry.uncompressedSize > entryLimit ||
            total + entry.uncompressedSize > totalLimit
          )
            return fail();
          total += entry.uncompressedSize;
          zip.openReadStream(entry, (e, stream) => {
            if (e || !stream) return fail();
            const chunks: Buffer[] = [];
            let size = 0;
            stream.on('error', fail);
            stream.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > entryLimit) {
                stream.destroy();
                fail();
              } else chunks.push(chunk);
            });
            stream.on('end', () => {
              if (settled) return;
              const data = Buffer.concat(chunks);
              if (crc32(data) !== entry.crc32) return fail();
              entries.set(name.toLowerCase(), data);
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      }
    );
  });
}

function parseXml(bytes: Buffer, message: string) {
  const xml = decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml))
    throw new Error('Unsupported XML declaration');
  const invalid = () => {
    throw new Error(message);
  };
  return new DOMParser({
    errorHandler: { warning: invalid, error: invalid, fatalError: invalid },
  }).parseFromString(xml, 'application/xml');
}

function childElements(element: Element, name?: string) {
  const out: Element[] = [];
  for (let node = element.firstChild; node; node = node.nextSibling)
    if (node.nodeType === 1 && (!name || (node as Element).localName === name))
      out.push(node as Element);
  return out;
}

function descendant(element: Element, name: string): Element | undefined {
  if (element.localName === name) return element;
  for (const child of childElements(element)) {
    const found = descendant(child, name);
    if (found) return found;
  }
  return undefined;
}

function textElements(element: Element, name: string): string {
  // Ruby annotations describe pronunciation, not additional cell values.
  if (element.localName === 'rPh') return '';
  if (element.localName === name) return element.textContent ?? '';
  return childElements(element)
    .map(child => textElements(child, name))
    .join('');
}

function zipTarget(target: string) {
  const relative = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
  const parts: string[] = [];
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.pop()) return '';
    } else parts.push(part);
  }
  return parts.join('/');
}

function sharedStrings(bytes?: Buffer) {
  if (!bytes) return [];
  const doc = parseXml(bytes, 'Unreadable spreadsheet strings');
  if (doc.documentElement.localName !== 'sst')
    throw new Error('Unreadable spreadsheet strings');
  return childElements(doc.documentElement, 'si').map(item =>
    textElements(item, 't')
  );
}

function workbookSheets(workbook: Buffer, relationships: Buffer) {
  const book = parseXml(workbook, 'Unreadable workbook');
  if (book.documentElement.localName !== 'workbook')
    throw new Error('Unreadable workbook');
  const relDoc = parseXml(relationships, 'Unreadable workbook relationships');
  if (relDoc.documentElement.localName !== 'Relationships')
    throw new Error('Unreadable workbook relationships');
  const rels = new Map<string, { target: string; type: string }>();
  for (const rel of childElements(relDoc.documentElement, 'Relationship')) {
    const id = rel.getAttribute('Id'),
      target = rel.getAttribute('Target'),
      type = rel.getAttribute('Type');
    if (id && target && type) rels.set(id, { target: zipTarget(target), type });
  }
  const container = descendant(book.documentElement, 'sheets');
  if (!container) throw new Error('Unreadable workbook');
  const sheets: {
    name: string;
    filename?: string;
    sheetType: 'worksheet' | string;
  }[] = [];
  const workbookPr = childElements(book.documentElement, 'workbookPr')[0];
  const date1904 = /^(?:1|true)$/i.test(
    workbookPr?.getAttribute('date1904') ?? ''
  );
  for (const sheet of childElements(container, 'sheet')) {
    const id =
      sheet.getAttribute('r:id') ??
      sheet.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id'
      );
    const rel = id ? rels.get(id) : undefined;
    if (!rel?.target) throw new Error('Unreadable workbook sheet');
    const sheetType = rel.type.endsWith('/worksheet')
      ? 'worksheet'
      : rel.type.split('/').pop() || 'non-worksheet';
    sheets.push({
      name: sheet.getAttribute('name') || 'Sheet ' + (sheets.length + 1),
      filename: sheetType === 'worksheet' ? rel.target : undefined,
      sheetType,
    });
  }
  return { sheets, date1904 };
}

function columnNumber(reference: string) {
  const letters = /^[A-Z]+/i.exec(reference)?.[0];
  if (!letters) return 0;
  let column = 0;
  for (const letter of letters.toUpperCase())
    column = column * 26 + letter.charCodeAt(0) - 64;
  return column;
}

type SpreadsheetStyle = {
  date: boolean;
  time: boolean;
  seconds: boolean;
  elapsed?: boolean;
  minutesOnly?: boolean;
  unsupported?: boolean;
  identifierMask?: string;
};
const builtinDateFormats = new Set([14, 15, 16, 17, 22]);
const builtinTimeFormats = new Set([18, 19, 20, 21, 22, 45, 46, 47]);
const builtinSecondsFormats = new Set([19, 21, 45, 46, 47]);
const unresolvedSpreadsheetStyle: SpreadsheetStyle = {
  date: false,
  time: false,
  seconds: false,
  unsupported: true,
};
function customFormatStyle(code: string): SpreadsheetStyle | undefined {
  // Only unambiguous integer masks. Decimal, conditional, accounting and
  // scientific data must not be reformatted as exhibit IDs.
  const mask = code.replace(/\\-|"-"/g, '-');
  if (mask.length <= 64 && /^0+(?:-0+)*$/.test(mask))
    return { date: false, time: false, seconds: false, identifierMask: mask };
  const tokens: string[] = [];
  let elapsed = false;
  let otherElapsed = false;
  let ambiguous = false;
  const lower = code.replace(/[A-Z]/g, char => char.toLowerCase());
  for (let index = 0; index < code.length;) {
    const char = code[index] ?? '';
    if (char === '"') {
      index++;
      while (index < code.length) {
        if (code[index] === '"') {
          if (code[index + 1] !== '"') break;
          index++;
        }
        index++;
      }
      index++;
      continue;
    }
    if (char === '\\' || char === '_' || char === '*') {
      index += 2;
      continue;
    }
    if (char === '[') {
      const end = lower.indexOf(']', index + 1);
      if (end === -1) break;
      const modifier = lower.slice(index + 1, end);
      elapsed ||= /^h+$/.test(modifier);
      otherElapsed ||= /^(?:m+|s+)$/.test(modifier);
      ambiguous ||= /^[<=>]/.test(modifier);
      index = end + 1;
      continue;
    }
    if (lower.startsWith('am/pm', index) || lower.startsWith('a/p', index)) {
      index += lower.startsWith('am/pm', index) ? 5 : 3;
      continue;
    }
    if (char === ';') ambiguous = true;
    if (/[ymdhs]/i.test(char)) {
      const kind = char.toLowerCase();
      while (lower[index] === kind) index++;
      tokens.push(kind);
      continue;
    }
    index++;
  }
  if (!tokens.length && !elapsed && !otherElapsed) return undefined;
  if (ambiguous || otherElapsed || /s\.0+/i.test(code))
    return unresolvedSpreadsheetStyle;
  const minutes = new Set<number>();
  tokens.forEach((token, index) => {
    if (token !== 'm') return;
    if (elapsed || tokens[index - 1] === 'h' || tokens[index + 1] === 's')
      minutes.add(index);
  });
  const month = tokens.some(
    (token, index) => token === 'm' && !minutes.has(index)
  );
  const time =
    elapsed || tokens.includes('h') || tokens.includes('s') || minutes.size > 0;
  const date = month || tokens.includes('y') || tokens.includes('d');
  return {
    date,
    time,
    seconds: tokens.includes('s'),
    elapsed,
    minutesOnly: !elapsed && !tokens.includes('h') && minutes.size > 0,
    unsupported: elapsed && date,
  };
}
function spreadsheetStyles(bytes?: Buffer) {
  if (!bytes) return [];
  const doc = parseXml(bytes, 'Unreadable spreadsheet styles');
  if (doc.documentElement.localName !== 'styleSheet')
    throw new Error('Unreadable spreadsheet styles');
  const custom = new Map<number, SpreadsheetStyle>();
  const formats = descendant(doc.documentElement, 'numFmts');
  if (formats)
    for (const format of childElements(formats, 'numFmt')) {
      const id = Number(format.getAttribute('numFmtId'));
      const code = format.getAttribute('formatCode') ?? '';
      const style = customFormatStyle(code);
      if (Number.isSafeInteger(id) && style) custom.set(id, style);
    }
  const cellFormats = descendant(doc.documentElement, 'cellXfs');
  if (!cellFormats) return [];
  return childElements(cellFormats, 'xf').map(format => {
    const id = Number(format.getAttribute('numFmtId') ?? 0);
    const localized = (id >= 27 && id <= 36) || (id >= 50 && id <= 58);
    const explicit = custom.get(id);
    if (explicit) return explicit;
    if (localized || id === 47) return unresolvedSpreadsheetStyle;
    const date = builtinDateFormats.has(id);
    const time = builtinTimeFormats.has(id);
    if (!date && !time) return undefined;
    return {
      date,
      time,
      seconds: builtinSecondsFormats.has(id),
      elapsed: id === 46,
      minutesOnly: id === 45,
    };
  });
}
function spreadsheetDate(
  value: number,
  style: SpreadsheetStyle,
  date1904: boolean
) {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (style.unsupported || !Number.isFinite(value) || value < 0)
    return undefined;
  if (style.elapsed) {
    if (value > 2958465.999999) return undefined;
    const totalSeconds = Math.round(value * 86400);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return (
      hours + ':' + pad(minutes) + (style.seconds ? ':' + pad(seconds) : '')
    );
  }
  const day = Math.floor(value);
  if (day > (date1904 ? 2957003 : 2958465) || (!date1904 && day === 60))
    return undefined;
  // Excel's 1900 system has a fictitious leap day at serial 60. Real dates
  // before it need one day added; modern dates align with the Unix epoch at 25569.
  // The 1904 system starts cleanly at 1904-01-01, 24107 days before Unix time.
  const adjustment = date1904 ? 0 : value < 60 ? 1 : 0;
  const epoch = date1904 ? 24107 : 25569;
  const serial = style.date && !style.time ? day : value;
  const seconds = Math.round((serial + adjustment - epoch) * 86400);
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return undefined;
  const datePart =
    date.getUTCFullYear() +
    '-' +
    pad(date.getUTCMonth() + 1) +
    '-' +
    pad(date.getUTCDate());
  const clockSeconds = style.seconds || date.getUTCSeconds();
  const timePart = style.minutesOnly
    ? pad(date.getUTCMinutes()) +
      (clockSeconds ? ':' + pad(date.getUTCSeconds()) : '')
    : pad(date.getUTCHours()) +
      ':' +
      pad(date.getUTCMinutes()) +
      (clockSeconds ? ':' + pad(date.getUTCSeconds()) : '');
  if (style.date && style.time) return datePart + ' ' + timePart;
  if (style.date) return datePart;
  return timePart;
}
function columnName(number: number) {
  let name = '';
  for (let rest = number; rest; rest = Math.floor((rest - 1) / 26))
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}
const formulaUnavailable = '[formula result unavailable: no cached value]';
type CellContent = {
  text: string;
  missingFormula?: boolean;
  unresolvedDateTime?: boolean;
};
const unresolvedDateTime =
  ' [date/time value unresolved: raw serial preserved]';
function cellText(
  cell: Element,
  strings: string[],
  styles: (SpreadsheetStyle | undefined)[],
  date1904: boolean
): CellContent {
  const type = cell.getAttribute('t') ?? '';
  if (type === 'inlineStr') return { text: textElements(cell, 't') };
  const cached = childElements(cell, 'v')[0];
  const value = cached?.textContent ?? '';
  if (childElements(cell, 'f').length && !value && !(type === 'str' && cached))
    return { text: formulaUnavailable, missingFormula: true };
  if (type === 's') {
    if (!/^\d+$/.test(value)) throw new Error('Unreadable spreadsheet cell');
    const index = Number(value);
    if (!Number.isSafeInteger(index) || index >= strings.length)
      throw new Error('Unreadable spreadsheet cell');
    return { text: strings[index] };
  }
  if (type === 'b')
    return {
      text: value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value,
    };
  if ((!type || type === 'n') && value) {
    const styleIndex = Number(cell.getAttribute('s') ?? -1);
    const style = styles[styleIndex];
    if (style?.identifierMask) {
      if (!/^\d+$/.test(value)) return { text: value };
      const mask = style.identifierMask;
      const digits = value.padStart(mask.replaceAll('-', '').length, '0');
      let index = digits.length;
      let text = '';
      for (let i = mask.length - 1; i >= 0; i--)
        text = (mask[i] === '0' ? digits[--index] : mask[i]) + text;
      return { text: digits.slice(0, index) + text };
    }
    const number = Number(value);
    const formatted = style
      ? spreadsheetDate(number, style, date1904)
      : undefined;
    if (formatted !== undefined) return { text: formatted };
    if (style)
      return { text: value + unresolvedDateTime, unresolvedDateTime: true };
  }
  return { text: value };
}

const MAX_EXPANDED_ROW_COLUMNS = 256;
function sheetRows(
  bytes: Buffer,
  strings: string[],
  styles: (SpreadsheetStyle | undefined)[],
  date1904: boolean,
  onRow: (number: number, cells: Map<number, string>) => void
) {
  const doc = parseXml(bytes, 'Unreadable spreadsheet rows');
  if (doc.documentElement.localName !== 'worksheet')
    throw new Error('Unreadable spreadsheet rows');
  const data = descendant(doc.documentElement, 'sheetData');
  const missingFormulas = { count: 0, references: [] as string[] };
  const unresolvedDateTimes = { count: 0, references: [] as string[] };
  const notices = { missingFormulas, unresolvedDateTimes };
  if (!data) return notices;
  let rowNumber = 0;
  const seenRows = new Set<number>();
  const address = /^[A-Z]{1,3}([1-9]\d{0,6})$/i;
  for (const row of childElements(data, 'row')) {
    const entries = childElements(row, 'c');
    const number = row.getAttribute('r');
    const explicit = entries.find(c => c.getAttribute('r'))?.getAttribute('r');
    if (number && !/^[1-9]\d{0,6}$/.test(number))
      throw new Error('Unreadable spreadsheet row');
    rowNumber = number
      ? Number(number)
      : explicit
        ? Number(address.exec(explicit)?.[1])
        : rowNumber + 1;
    if (
      !Number.isSafeInteger(rowNumber) ||
      rowNumber > 1048576 ||
      seenRows.has(rowNumber)
    )
      throw new Error('Ambiguous spreadsheet row');
    seenRows.add(rowNumber);
    const seenColumns = new Set<number>();
    const cells = new Map<number, string>();
    let column = 0;
    for (const cell of entries) {
      const reference = cell.getAttribute('r') ?? '';
      if (reference && Number(address.exec(reference)?.[1]) !== rowNumber)
        throw new Error('Inconsistent spreadsheet cell address');
      column = columnNumber(reference) || column + 1;
      if (seenColumns.has(column))
        throw new Error('Duplicate spreadsheet cell');
      seenColumns.add(column);
      if (!Number.isSafeInteger(column) || column > 16384)
        throw new Error('Unreadable spreadsheet cell');
      const value = cellText(cell, strings, styles, date1904);
      const notice = value.missingFormula
        ? missingFormulas
        : value.unresolvedDateTime
          ? unresolvedDateTimes
          : undefined;
      if (notice) {
        notice.count++;
        if (notice.references.length < 4)
          notice.references.push(reference || columnName(column) + rowNumber);
      }
      if (value.text) cells.set(column, value.text);
    }
    if (![...cells.values()].some(value => value.trim())) continue;
    onRow(rowNumber, cells);
  }
  return notices;
}
function rowText(number: number, cells: Map<number, string>, room: number) {
  const parts: string[] = [];
  // Keep one extra character so Passages can detect a truncated row.
  let left = room + 1;
  function append(raw: string) {
    if (!left || !raw) return;
    const value = raw.replace(/\r\n?/g, '\n').replace(/\0/g, '');
    const part = value.slice(0, left);
    parts.push(part);
    left -= part.length;
  }
  const width = Math.max(...cells.keys());
  if (width > MAX_EXPANDED_ROW_COLUMNS) {
    for (const [column, value] of [...cells].sort(([a], [b]) => a - b)) {
      if (parts.length) append('\t');
      append(columnName(column) + number + '=');
      append(value);
      if (!left) break;
    }
  } else {
    for (let n = 1; n <= width && left; n++) {
      if (n > 1) append('\t');
      append(cells.get(n) ?? '');
    }
  }
  return { text: parts.join(''), cut: !left };
}

function sheetLabel(name: string) {
  return 'Sheet ' + JSON.stringify(name);
}
function formulaNote(sheet: string, count: number, references: string[]) {
  const shown = references.join(', ');
  return (
    sheetLabel(sheet) +
    ' has ' +
    count +
    ' formula cell' +
    (count === 1 ? '' : 's') +
    ' without a cached result (' +
    shown +
    (count > references.length
      ? ', and ' + (count - references.length) + ' more'
      : '') +
    '); formulas were not executed.'
  );
}
function unresolvedDateTimeNote(
  sheet: string,
  count: number,
  references: string[]
) {
  const shown = references.join(', ');
  return (
    sheetLabel(sheet) +
    ' has ' +
    count +
    ' date/time cell' +
    (count === 1 ? '' : 's') +
    ' with an unsupported value (' +
    shown +
    (count > references.length
      ? ', and ' + (count - references.length) + ' more'
      : '') +
    '); raw serial values were preserved.'
  );
}
function rowRanges(rows: number[]) {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let index = 0; index < sorted.length;) {
    const first = sorted[index];
    let last = first;
    while (index + 1 < sorted.length && sorted[index + 1] === last + 1) {
      index++;
      last = sorted[index];
    }
    ranges.push(first === last ? String(first) : first + '–' + last);
    index++;
  }
  return ranges;
}
type OmittedSheet = { name: string; rows: number[] };
function rowLimitNote(
  omitted: OmittedSheet[],
  truncated?: { sheet: string; row: number }
) {
  const total = omitted.reduce((sum, sheet) => sum + sheet.rows.length, 0);
  const parts = omitted.slice(0, 4).map(({ name, rows }) => {
    const ranges = rowRanges(rows);
    return (
      sheetLabel(name) +
      ' row' +
      (rows.length === 1 ? ' ' : 's ') +
      ranges.slice(0, 8).join(', ') +
      (ranges.length > 8 ? ', and further rows' : '')
    );
  });
  const detail = total
    ? ' ' +
      total +
      ' row' +
      (total === 1 ? '' : 's') +
      ' not indexed: ' +
      parts.join('; ') +
      (omitted.length > 4 ? '; additional sheets' : '') +
      '.'
    : '';
  if (truncated)
    return (
      sheetLabel(truncated.sheet) +
      ', row ' +
      truncated.row +
      ' is truncated at the extraction limit.' +
      detail
    );
  return 'Spreadsheet extraction stopped at the extraction limit.' + detail;
}

async function spreadsheetText(bytes: Buffer | string, out: Passages) {
  const entries = await readZipEntries(bytes, name => {
    const lower = name.toLowerCase();
    return (
      lower === 'xl/workbook.xml' ||
      lower === 'xl/_rels/workbook.xml.rels' ||
      lower === 'xl/sharedstrings.xml' ||
      lower === 'xl/styles.xml' ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(lower)
    );
  });
  const byName = new Map(
    [...entries].map(([name, value]) => [name.toLowerCase(), value])
  );
  const workbook = byName.get('xl/workbook.xml'),
    relationships = byName.get('xl/_rels/workbook.xml.rels');
  if (!workbook || !relationships) throw new Error('Unreadable spreadsheet');
  const strings = sharedStrings(byName.get('xl/sharedstrings.xml'));
  const styles = spreadsheetStyles(byName.get('xl/styles.xml'));
  const omitted: OmittedSheet[] = [];
  let truncated: { sheet: string; row: number } | undefined;
  let stopped = false;
  const book = workbookSheets(workbook, relationships);
  for (const sheet of book.sheets) {
    if (sheet.sheetType !== 'worksheet' || !sheet.filename) {
      out.clipped = true;
      out.note(
        sheetLabel(sheet.name) +
          ' is a ' +
          sheet.sheetType +
          ' tab; its contents are not indexed as worksheet rows.'
      );
      continue;
    }
    const xml = byName.get(sheet.filename.toLowerCase());
    if (!xml) {
      out.clipped = true;
      out.note(
        sheetLabel(sheet.name) + ' could not be read; its rows are not indexed.'
      );
      continue;
    }
    const omittedRows: number[] = [];
    const { missingFormulas, unresolvedDateTimes } = sheetRows(
      xml,
      strings,
      styles,
      book.date1904,
      (number, cells) => {
        if (!stopped) {
          const room = Math.min(
            out.maxText - out.characters,
            (out.maxPassages - out.passages.length) * MAX_PASSAGE_TEXT
          );
          stopped = room < 2;
          if (!stopped) {
            const row = rowText(number, cells, room);
            const before = out.passages.length;
            const state = out.add(
              row.text,
              undefined,
              sheetLabel(sheet.name) + ', row ' + number
            );
            if (state === 'complete' && !row.cut) return;
            stopped = true;
            out.clipped = true;
            if (out.passages.length > before) {
              truncated = { sheet: sheet.name, row: number };
              return;
            }
          }
        }
        out.clipped = true;
        omittedRows.push(number);
      }
    );
    if (missingFormulas.count) {
      out.clipped = true;
      out.note(
        formulaNote(
          sheet.name,
          missingFormulas.count,
          missingFormulas.references
        )
      );
    }
    if (unresolvedDateTimes.count) {
      out.clipped = true;
      out.note(
        unresolvedDateTimeNote(
          sheet.name,
          unresolvedDateTimes.count,
          unresolvedDateTimes.references
        )
      );
    }
    if (omittedRows.length)
      omitted.push({ name: sheet.name, rows: omittedRows });
  }
  if (stopped) out.note(rowLimitNote(omitted, truncated));
}

async function wordText(bytes: Buffer | string) {
  const xml = decode(await readDocumentXml(bytes));
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml))
    throw new Error('Unsupported XML declaration');
  const invalid = () => {
    throw new Error('Unreadable Word XML');
  };
  const doc = new DOMParser({
    errorHandler: { warning: invalid, error: invalid, fatalError: invalid },
  }).parseFromString(xml, 'application/xml');
  const ns = doc.documentElement.namespaceURI;
  if (
    !ns ||
    ![
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'http://purl.oclc.org/ooxml/wordprocessingml/main',
    ].includes(ns) ||
    doc.documentElement.localName !== 'document'
  )
    invalid();
  const out: string[] = [];
  const visit = (el: Element) => {
    if (el.namespaceURI === ns) {
      if (el.localName === 'del' || el.localName === 'moveFrom') return;
      if (el.localName === 't') {
        out.push(el.textContent ?? '');
        return;
      }
      if (el.localName === 'tab') {
        out.push('\t');
        return;
      }
      if (el.localName === 'br' || el.localName === 'cr') {
        out.push('\n');
        return;
      }
    }
    for (let n = el.firstChild; n; n = n.nextSibling)
      if (n.nodeType === 1) visit(n as Element);
    if (el.namespaceURI === ns && el.localName === 'p') out.push('\n');
  };
  visit(doc.documentElement);
  return out.join('');
}

type PdfExports = { [method: string]: (...args: number[]) => number };
type PdfModule = { HEAPU8: Uint8Array; wasmExports: PdfExports };
async function withPdf<T>(
  bytes: Buffer,
  wasm: Uint8Array,
  run: (module: PdfModule, doc: number) => T
): Promise<T> {
  // The vendored PDFium build targets web workers. Provide its worker location;
  // all binary data is supplied locally and additional scripts are disabled.
  const worker = globalThis as typeof globalThis & {
    self: unknown;
    importScripts: unknown;
  };
  Object.assign(worker, {
    self: { location: { href: 'file:///discovery-worker.js' } },
    importScripts: () => {
      throw new Error('External script unavailable');
    },
  });
  // The vendor's declaration omits the runtime members available in this build.

  const initialize = createPdfium as unknown as (options: {
    wasmBinary: Uint8Array;
    locateFile: () => string;
    print: () => void;
    printErr: () => void;
  }) => Promise<PdfModule>;
  const module = await initialize({
    wasmBinary: wasm,
    locateFile: () => 'pdfium.wasm',
    print: () => {},
    printErr: () => {},
  });
  const pdf = module.wasmExports;
  pdf.FPDF_InitLibrary();
  const input = pdf.malloc(bytes.length);
  if (!input) throw new Error('Cannot allocate PDF');
  let doc = 0;
  try {
    module.HEAPU8.set(bytes, input);
    doc = pdf.FPDF_LoadMemDocument(input, bytes.length, 0);
    if (!doc) throw new Error('Unreadable PDF');
    return run(module, doc);
  } finally {
    if (doc) pdf.FPDF_CloseDocument(doc);
    pdf.free(input);
    pdf.FPDF_DestroyLibrary();
  }
}

// RFC-4180-style delimited rows so each spreadsheet-style line in a CSV or
// TSV production exhibit is indexed under its own row number, the same way
// workbook rows are. Quoted fields may carry separators and line breaks.
export function delimitedRows(text: string, delimiter: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && !started) {
      quoted = true;
      started = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = '';
      started = false;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      started = false;
      // Every terminated line is a record in the printed sheet, even an
      // empty one: keeping it here preserves the original row numbering.
      rows.push(row);
      row = [];
      continue;
    }
    field += ch;
    started = true;
  }
  // A trailing line terminator closes the final record rather than starting
  // a new one, so an unterminated tail is the only remaining row.
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function delimitedText(bytes: Buffer, out: Passages, delimiter: string) {
  const rows = delimitedRows(decode(bytes), delimiter);
  rows.forEach((cells, index) => {
    if (out.clipped) return;
    const numbered = new Map<number, string>();
    cells.forEach((value, cell) => {
      if (value !== '') numbered.set(cell + 1, value);
    });
    if (!numbered.size) return;
    const room = Math.min(
      out.maxText - out.characters,
      (out.maxPassages - out.passages.length) * MAX_PASSAGE_TEXT
    );
    if (room < 2) {
      out.clipped = true;
      return;
    }
    const row = rowText(index + 1, numbered, room);
    const state = out.add(row.text, undefined, 'Row ' + (index + 1));
    if (state !== 'complete' || row.cut) out.clipped = true;
  });
}

export function renderPdfPage(
  bytes: Buffer,
  wasm: Uint8Array,
  pageNumber: number,
  edge = 1600
) {
  return withPdf(bytes, wasm, (module, doc) => {
    const pdf = module.wasmExports;
    const pages = pdf.FPDF_GetPageCount(doc);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pages)
      throw new Error('Page unavailable');
    const page = pdf.FPDF_LoadPage(doc, pageNumber - 1);
    if (!page) throw new Error('Unreadable page');
    let bitmap = 0;
    try {
      const w = pdf.FPDF_GetPageWidthF(page),
        h = pdf.FPDF_GetPageHeightF(page);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0)
        throw new Error('Invalid page dimensions');
      const scale = Math.min(4, Math.min(edge, 2400) / Math.max(w, h));
      const width = Math.max(1, Math.floor(w * scale)),
        height = Math.max(1, Math.floor(h * scale));
      bitmap = pdf.FPDFBitmap_Create(width, height, 1);
      if (!bitmap) throw new Error('Cannot allocate preview');
      pdf.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      // FPDF_REVERSE_BYTE_ORDER produces RGBA for the canvas ImageData.
      pdf.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0x11);
      const ptr = pdf.FPDFBitmap_GetBuffer(bitmap),
        stride = pdf.FPDFBitmap_GetStride(bitmap);
      if (!ptr || stride < width * 4) throw new Error('Unreadable preview');
      const rgba = new Uint8Array(width * height * 4);
      for (let row = 0; row < height; row++)
        rgba.set(
          module.HEAPU8.subarray(
            ptr + row * stride,
            ptr + row * stride + width * 4
          ),
          row * width * 4
        );
      return { width, height, page: pageNumber, pages, rgba };
    } finally {
      if (bitmap) pdf.FPDFBitmap_Destroy(bitmap);
      pdf.FPDF_ClosePage(page);
    }
  });
}

// No project IPC limit applies to this worker result. Still bound expansion
// of repeated shared strings and huge sparse rows within the worker heap.
// Preserve the existing ZIP member, CRC, XML and decompression checks.
export async function extractStagedOffice(
  format: 'docx' | 'spreadsheet',
  filename: string
): Promise<ExtractedSource> {
  const out = new Passages(32 * 1024 * 1024, 1_048_576);
  if (format === 'spreadsheet') await spreadsheetText(filename, out);
  else if (format === 'docx') out.add(await wordText(filename));
  else throw new Error('Unsupported document type');
  return out.result();
}

export async function extractSource(
  format: SourceFormat,
  bytes: Buffer,
  _wasm?: Uint8Array,
  name?: string
): Promise<ExtractedSource> {
  if (format === 'container' && name && /\.html?$/i.test(name))
    return readPhoneHtml(decode(bytes));
  if (format === 'container' && name && /\.ufdr$/i.test(name))
    return readUfdr(bytes);
  if (format === 'container') return readContainer(bytes, name ?? '');
  if (format === 'other') return { sourceStatus: 'unsupported', passages: [] };
  if (format === 'pdf' || format === 'image')
    return { sourceStatus: 'no-text', passages: [] };
  const out = new Passages();
  if (format === 'spreadsheet') await spreadsheetText(bytes, out);
  else {
    const ext = name?.toLowerCase().split('.').pop();
    if (ext === 'csv') delimitedText(bytes, out, ',');
    else if (ext === 'tsv') delimitedText(bytes, out, '\t');
    else out.add(format === 'docx' ? await wordText(bytes) : decode(bytes));
  }
  return out.result();
}
