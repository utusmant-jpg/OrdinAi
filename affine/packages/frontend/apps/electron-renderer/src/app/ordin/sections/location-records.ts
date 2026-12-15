import type { DiscoveryPassage } from '@affine/electron/ordin-discovery';

import type { CaseCitation, LibraryFile } from '../workspace-state';

export type Place = {
  lat: number;
  lon: number;
  coordinates: string;
  label: string;
  kind: 'Mention' | 'Device' | 'Site' | 'Area' | 'Record';
  when: string;
  instant?: number;
  radius?: number;
  source: CaseCitation;
};

const numeric = /^[+-]?\d{1,3}(?:\.\d{1,20})?$/;
const header = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
type Fields = Record<string, string>;
function pick(row: Fields, keys: string[]) {
  for (const k of keys) if (row[k]?.trim()) return row[k].trim();
  return '';
}
const latitude = [
  'latitude',
  'lat',
  'gpslat',
  'gpslatitude',
  'latitudedegrees',
  'sitelatitude',
];
const longitude = [
  'longitude',
  'lon',
  'lng',
  'long',
  'gpslon',
  'gpslongitude',
  'longitudedegrees',
  'sitelongitude',
];

// Preserve the original spelling and offset. Do not silently compare local times
// from different devices using the viewer's own timezone.
function instant(value: string) {
  const m =
    /^(\d{4}-\d\d-\d\d)[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/i.exec(
      value
    );
  if (!m) return;
  const clock = Date.parse(value.replace(' ', 'T'));
  const date = Date.parse(m[1]);
  return Number.isFinite(clock) &&
    Number.isFinite(date) &&
    new Date(date).toISOString().startsWith(m[1])
    ? clock
    : undefined;
}
function point(
  row: Fields,
  source: CaseCitation,
  mention = false
): Place | undefined {
  const lat = pick(row, latitude),
    lon = pick(row, longitude);
  if (
    !numeric.test(lat) ||
    !numeric.test(lon) ||
    Math.abs(+lat) > 90 ||
    Math.abs(+lon) > 180
  )
    return;
  const title = pick(row, [
    'label',
    'name',
    'description',
    'location',
    'site',
    'address',
    'device',
    'id',
  ]);
  const category = pick(row, [
    'kind',
    'category',
    'source',
    'type',
    'provider',
  ]);
  const when =
    pick(row, [
      'timestamp',
      'datetime',
      'timeutc',
      'timestamputc',
      'recordedat',
      'utc',
      'observedat',
    ]) || [row.date, row.time].filter(Boolean).join(' ').trim();
  const unit = pick(row, [
    'radiusm',
    'radiusmeters',
    'accuracym',
    'accuracyradiusm',
    'horizontalaccuracym',
    'accuracymeters',
  ]);
  const radius =
    /^\d+(?:\.\d+)?$/.test(unit) && +unit > 0 && Number.isFinite(+unit)
      ? +unit
      : undefined;
  const context = [category, title, source.sourceName]
    .join(' ')
    .replace(/[_-]/g, ' ');
  const site =
    !!row.sitelatitude ||
    /\b(?:cell(?:ular)?|tower|sector|base station|antenna|site|mast|cdr|csli)\b/i.test(
      context
    );
  const kind = site
    ? 'Site'
    : mention || /\b(?:statement|witness|reported|mention)\b/i.test(context)
      ? 'Mention'
      : /\b(?:area|approximate|region|vicinity)\b/i.test(context)
        ? 'Area'
        : /\b(?:gps|device|location fix|gnss)\b/i.test(context)
          ? 'Device'
          : 'Record';
  return {
    lat: +lat,
    lon: +lon,
    coordinates: lat + ', ' + lon,
    label: (title || category || source.sourceName).slice(0, 140),
    when: when.slice(0, 75),
    instant: instant(when),
    radius,
    kind,
    source,
  };
}

function citation(file: LibraryFile, p: DiscoveryPassage): CaseCitation {
  if (!file.projectId) throw new Error('This location is missing a case.');
  return {
    projectId: file.projectId,
    sourceId: file.id,
    sourceName: file.name,
    sourceSha256: file.sha256,
    locator: p.locator,
    text: p.text,
    readingId: p.reading?.readingId,
    readingState: p.reading?.state,
  };
}

function structured(values: string[], headers: string[], source: CaseCitation) {
  const row: Fields = Object.create(null);
  for (let i = 0; i < headers.length; i++)
    if (headers[i]) row[headers[i]] = values[i] ?? '';
  return point(row, source);
}
function coordinatesHeader(columns: string[]) {
  const keys = columns.map(header);
  return keys.filter(k => latitude.includes(k)).length === 1 &&
    keys.filter(k => longitude.includes(k)).length === 1
    ? keys
    : undefined;
}

// Restrict free-text recognition to explicit labels. Never infer a coordinate
// from unrelated amounts, street numbers, filenames, times or pairs of dates.
const pair =
  /\b(?:gps(?:\s{1,6}coordinates?)?|coordinates?|lat(?:itude)?)\s{0,6}[:=]?\s{0,6}\(?([+-]?\d{1,2}(?:\.\d{1,20})?)\s{0,6}[,; ]\s{0,6}(?:lon(?:g(?:itude)?)?|lng)?\s{0,6}[:=]?\s{0,6}([+-]?\d{1,3}(?:\.\d{1,20})?)(?![\w°]|\.\d|\s{0,6}[EW]\b)/gi;
function mentions(file: LibraryFile, p: DiscoveryPassage) {
  const out: Place[] = [];
  for (const match of p.text.matchAll(pair)) {
    if (
      !match[1].includes('.') &&
      !match[2].includes('.') &&
      !/\blon|lng/i.test(match[0])
    )
      continue;
    const index = match.index;
    const text = p.text
      .slice(Math.max(0, index - 80), index + match[0].length + 80)
      .trim();
    const site = /\b(?:tower|cell site|sector)\b/i.test(text);
    const place = point(
      {
        lat: match[1],
        lon: match[2],
        label: site ? 'Site mentioned in ' + file.name : file.name,
      },
      citation(file, { ...p, text }),
      true
    );
    if (place) out.push(place);
  }
  return out;
}
export function placePassages(file: LibraryFile, passages: DiscoveryPassage[]) {
  const rows: Place[] = [];
  const sheets = new Map<string, string[]>();
  for (const p of passages) {
    if (p.reading?.originalSha256 && p.reading.originalSha256 !== file.sha256)
      continue;
    const row = /^(.*?)\brow (\d+)$/i.exec(p.locator);
    if (row) {
      const values = p.text.split('\t');
      const newHeader = coordinatesHeader(values);
      if (newHeader) {
        sheets.set(row[1], newHeader);
        continue;
      }
      const keys = sheets.get(row[1]);
      if (keys) {
        const place = structured(values, keys, citation(file, p));
        if (place) rows.push(place);
        continue;
      }
    }
    for (const line of p.text.split(/\r\n|\r|\n/)) {
      if (line.trimStart().startsWith('{')) {
        try {
          const record = JSON.parse(line);
          const fields: Fields = Object.create(null);
          for (const [key, v] of Object.entries(record))
            if (typeof v === 'number' || typeof v === 'string')
              fields[header(key)] = String(v);
          const place = point(fields, citation(file, { ...p, text: line }));
          if (place) {
            rows.push(place);
            continue;
          }
        } catch {
          /* A sentence can start with a brace. */
        }
      }
      rows.push(...mentions(file, { ...p, text: line }));
    }
  }
  return rows;
}

// Text indexes split on byte boundaries. Retain CSV quoting and row numbers
// across index pages, including empty lines and multiline quoted fields.
export function tableReader(file: LibraryFile) {
  const delimiter = /\.tsv$/i.test(file.name) ? '\t' : ',';
  const rows: Place[] = [];
  let fields: string[] = [];
  let value = '',
    raw = '',
    quoted = false,
    closed = false,
    cr = false,
    count = 0,
    invalid = false,
    omitted = 0;
  let keys: string[] | undefined;
  function finish() {
    count++;
    fields.push(value);
    if (invalid || quoted) {
      omitted++;
    } else if (raw.trim()) {
      const heads = coordinatesHeader(fields);
      if (heads) keys = heads;
      else if (keys) {
        const place =
          fields.length === keys.length &&
          structured(
            fields,
            keys,
            citation(file, { locator: 'Row ' + count, text: raw })
          );
        if (place) rows.push(place);
        else omitted++;
      }
    }
    raw = value = '';
    fields = [];
    closed = quoted = invalid = false;
  }
  function feed(text: string) {
    for (const ch of text) {
      if (cr && ch === '\n') {
        cr = false;
        continue;
      }
      cr = false;
      if (!quoted && (ch === '\n' || ch === '\r')) {
        finish();
        cr = ch === '\r';
        continue;
      }
      if (raw.length >= 256000) invalid = true;
      if (!invalid) raw += ch;
      if (quoted) {
        if (ch === '"') {
          quoted = false;
          closed = true;
        } else if (!invalid) value += ch;
      } else if (ch === delimiter) {
        if (!invalid) fields.push(value);
        value = '';
        closed = false;
      } else if (ch === '"' && (!value || closed)) {
        if (closed && !invalid) value += '"';
        quoted = true;
        closed = false;
      } else if (!invalid) {
        if (closed || ch === '"') invalid = true;
        else value += ch;
      }
    }
  }
  return {
    feed,
    end() {
      if (raw || fields.length || quoted || invalid) finish();
      return { rows, omitted, hasHeaders: !!keys };
    },
  };
}

export type LocationResults = {
  rows: Place[];
  skipped: string[];
  omitted: number;
};
export async function readPlaces(
  files: readonly LibraryFile[],
  projectId: string,
  active = () => true
): Promise<LocationResults> {
  const bridge = window.ordinDiscovery;
  const rows: Place[] = [];
  const skipped: string[] = [];
  let omitted = 0;
  const scope = files.filter(
    file => projectId && file.projectId === projectId && file.sourceStatus
  );
  let offset = 0;
  async function worker() {
    while (active() && offset < scope.length) {
      const file = scope[offset++];
      try {
        const delimited = /\.(?:csv|tsv)$/i.test(file.name);
        if (
          bridge?.textPage &&
          ((delimited && file.sourceFormat === 'text') || file.textIndexed)
        ) {
          const table = delimited ? tableReader(file) : undefined;
          let pages = 1;
          const fromFile: Place[] = [];
          for (let page = 0; page < pages; page++) {
            if (!active()) return;
            const item = await bridge.textPage(projectId, file.id, page);
            if (
              !item.ok ||
              item.value.page !== page ||
              !Number.isSafeInteger(item.value.pages) ||
              item.value.pages <= page ||
              (page > 0 && item.value.pages !== pages)
            )
              throw new Error('Page missing');
            pages = item.value.pages;
            if (table) table.feed(item.value.text);
            else
              for (const place of placePassages(file, [item.value]))
                fromFile.push(place);
          }
          if (table) {
            const result = table.end();
            omitted += result.omitted;
            for (const place of result.rows) rows.push(place);
          } else for (const place of fromFile) rows.push(place);
        } else {
          const result = await bridge?.read(projectId, file.id);
          if (
            !result?.ok ||
            result.value.id !== file.id ||
            result.value.projectId !== projectId
          )
            throw new Error('No passage');
          for (const place of placePassages(file, result.value.passages))
            rows.push(place);
        }
      } catch {
        skipped.push(file.name);
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  rows.sort(
    (a, b) =>
      (a.instant ?? Infinity) - (b.instant ?? Infinity) ||
      a.source.sourceName.localeCompare(b.source.sourceName) ||
      a.source.locator.localeCompare(b.source.locator, 'en', { numeric: true })
  );
  return { rows, skipped, omitted };
}

export function placeType(place: Place) {
  return place.kind === 'Site'
    ? 'Site reference'
    : place.kind === 'Mention'
      ? 'Mention in source'
      : place.kind === 'Area'
        ? 'Area reference'
        : place.kind === 'Device'
          ? 'Device record'
          : 'Coordinate';
}

export async function locationAnswer(
  files: readonly LibraryFile[],
  projectId: string,
  question: string,
  active = () => true
): Promise<{ text: string; sources: CaseCitation[] } | undefined> {
  if (
    !projectId ||
    !/^(?:please )?(?:(?:show|give)(?: me)? (?:a |the )?)?(?:map(?: of)?|list|plot|show(?: me)?) (?:all |the |our |all the )*(?:gps(?: records?| data| points?| fixes)?|(?:gps |recorded |case |device )?(?:locations?|coordinates?))(?: (?:in|from|for) (?:the |this |our )?(?:project|case|matter|evidence|files))?[.?!]*$/i.test(
      question.trim()
    )
  )
    return;
  const { rows, skipped, omitted } = await readPlaces(files, projectId, active);
  if (!active()) return;
  if (!rows.length)
    return {
      text:
        'No labeled coordinates were found in available readings. Add a CSV with latitude and longitude in Files to plot a map.' +
        (skipped.length
          ? ' ' + skipped.length + ' files could not be checked.'
          : ''),
      sources: [],
    };
  const sample = rows.slice(0, 20);
  const gaps = [
    skipped.length && skipped.length + ' files unavailable',
    omitted && omitted + ' rows without usable coordinates',
  ]
    .filter(Boolean)
    .join(' · ');
  const text = [
    'I found ' +
      rows.length.toLocaleString() +
      ' coordinate ' +
      (rows.length === 1 ? 'record' : 'records') +
      ' in the available material. Open **Case overview → Locations** for the interactive map.',
    rows.length > sample.length ? 'First ' + sample.length + ' records' : '',
    sample
      .map(
        (p, i) =>
          '- ' +
          placeType(p) +
          ' · ' +
          (p.instant !== undefined ? p.when + ' · ' : '') +
          p.coordinates +
          (p.radius ? ' · ' + p.radius + ' m reported radius' : '') +
          ' [S' +
          (i + 1) +
          ']'
      )
      .join('\n'),
    'A device or site reference alone cannot place a person at that point.',
    gaps,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    text,
    sources: sample.map(r => ({
      ...r.source,
      text: r.source.text.slice(0, 12000),
    })),
  };
}
