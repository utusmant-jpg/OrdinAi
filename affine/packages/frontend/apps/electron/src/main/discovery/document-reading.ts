import { randomUUID } from 'node:crypto';

import type {
  DiscoveryPassage,
  DocumentReading,
} from '../../shared/ordin-discovery';
import type { PdfTile } from './run-pdf-worker';

// Alternative readings belong to local history only. The current passage is
// also sent to search, chat and exports, so never decorate it with raw variants.
const alternatives = new WeakMap<DocumentReading, string>();
export function comparisonFor(reading: DocumentReading) {
  return alternatives.get(reading);
}

export function readingRecord(
  provider: string,
  model: string,
  page: boolean
): DocumentReading {
  return {
    version: 1,
    readingId: randomUUID(),
    provider,
    model,
    promptVersion: 'document-vision-3',
    processedAt: Date.now(),
    state: 'machine',
    transforms: [page ? 'PDF rendered in display orientation' : 'Source image'],
  };
}
export function flagReading(
  reading: DocumentReading,
  reason: string,
  conflict = false
) {
  if (conflict || reading.state === 'conflict') reading.state = 'conflict';
  else reading.state = 'uncertain';
  const reasons = (reading.reasons ??= []);
  if (!reasons.includes(reason) && reasons.length < 6) reasons.push(reason);
}
const unsure =
  /(?:[0-9]\?|\?[0-9]|\[(?:illegible|unclear|unreadable|uncertain)\]|\b(?:ambiguous|uncertain|illegible|unclear)\s+(?:digit|mark|number|initial|signature|checkbox)\b)/i;
const consequential =
  /\b(?:evidence|exhibit|incident|report|case|item|serial|barcode|property|account|invoice|lab|badge)\s*(?:id|no\.?|number|code|#)\s*[:#-]?\s*[a-z0-9.-]*\d|\b\d{5,}-\d{3,}(?:\.\d+)?\b|\b(?:total|amount due)\s*:?\s*[$€£]\s*\d/i;
export function needsRecheck(text: string) {
  return unsure.test(text) || consequential.test(text);
}
export function reviewVisibleText(reading: DocumentReading, text: string) {
  if (unsure.test(text))
    flagReading(reading, 'Some characters or marks remain unclear.');
  if (
    /^(?:\[)?(?:page (?:is )?)?(?:blank|fully redacted|no (?:legible|readable|visible|useful) (?:text|content))\b/i.test(
      text.trim()
    )
  )
    flagReading(
      reading,
      'The model found no readable content. Check the original.'
    );
}
// Compare what was transcribed, not the model's prose about the layout.
// Only accept a single paired heading. If a label is ambiguous, a description
// adds a number or an uncertainty is present, retain the entire reading.
function transcript(text: string) {
  const lines = text.trim().split(/\r?\n/);
  const heading = (s: string) => s.replace(/\*/g, '').trim();
  if (
    !/^transcription(?: \((?:verbatim|handwritten)\))?:?$/i.test(
      heading(lines[0])
    )
  )
    return text;
  const splits = lines.flatMap((line, i) =>
    /^(?:visible features|description of (?:directly )?visible features):?$/i.test(
      heading(line)
    )
      ? [i]
      : []
  );
  if (splits.length !== 1 || splits[0] < 2) return text;
  const body = lines.slice(1, splits[0]).join('\n').trim();
  const notes = lines.slice(splits[0] + 1).join('\n');
  const numbers = new Set(body.match(/\d+(?:[./:-]\d+)*/g));
  if (
    !body ||
    unsure.test(notes) ||
    /[☐☑☒]|\b(?:selected|checked|crossed out|struck through)\b/i.test(notes) ||
    (notes.match(/\d+(?:[./:-]\d+)*/g) ?? []).some(n => !numbers.has(n))
  )
    return text;
  return body;
}
// Preserve row boundaries in tables, identifiers, signs, leading zeros,
// qualifiers, ownership and punctuation. Never compare digit bags alone.
function comparable(text: string) {
  const body = transcript(text)
    .normalize('NFC')
    .replace(/_{5,}(?=\/)/g, '_____');
  return /[|\t☒☑☐]|\d[ ]{3,}\S/m.test(body)
    ? body
        .split(/\r?\n/)
        .map(line => line.trim().replace(/ {2,}/g, ' '))
        .filter(Boolean)
        .join('\n')
    : body.replace(/\s+/gu, ' ').trim();
}
export function recordRecheck(
  reading: DocumentReading,
  initial: string,
  second: string
) {
  reading.transforms.push('Second reading by the same provider and model');
  if (comparable(initial) !== comparable(second)) {
    flagReading(
      reading,
      'Two readings differ. Check both against the original.',
      true
    );
    alternatives.set(reading, second.slice(0, 11800));
  } else if (unsure.test(second))
    flagReading(reading, 'The second reading contained uncertainty.');
}

// A single fresh pass may settle a PDF disagreement. Never splice fields
// between variants or promote a model's reading to a human confirmation.
export function reconcilePdfReadings(
  reading: DocumentReading,
  first: string,
  second: string,
  third: string
) {
  if (reading.state !== 'conflict' || !third.trim() || unsure.test(third))
    return first;
  const match = comparable(third);
  const winner = [first, second].find(
    candidate => !unsure.test(candidate) && comparable(candidate) === match
  );
  if (!winner) return first;
  // A pair that drops an entire field or line is not good corroboration.
  const other = winner === first ? second : first;
  if (
    match.length < comparable(other).length * 0.95 ||
    !/\d/.test(match) ||
    (match.match(/\d+/g) ?? []).length <
      (comparable(other).match(/\d+/g) ?? []).length
  )
    return first;
  if (
    reading.reasons?.some(
      reason =>
        reason !== 'Two readings differ. Check both against the original.' &&
        reason !== 'Some characters or marks remain unclear.'
    )
  )
    return first;
  reading.state = 'machine';
  delete reading.reasons;
  reading.transforms.push(
    'Two of three transcriptions agree. The differing reading is retained in history.'
  );
  alternatives.set(reading, other.slice(0, 11800));
  reviewVisibleText(reading, winner);
  return winner;
}

// A small court filing stamp can be unreadable at full-page scale.
// Limit this check to an unambiguous header with a date followed by the
// filing time, never a date mentioned within the body of the filing.
export function filingStamp(text: string) {
  const first = text
    .trim()
    .split(/\r?\n/)
    .filter(s => s.trim())
    .slice(0, 2);
  const stamps = first
    .map(line =>
      /^.{0,52}?\b(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{1,2}:\d{2}(?::\d{2})?\s*[AP]M)\s+FILED\b/i.exec(
        line
      )
    )
    .filter(Boolean);
  if (stamps.length !== 1) return;
  const hit = stamps[0];
  if (!hit) return;
  return {
    offset: text.indexOf(hit[0]) + hit[0].indexOf(hit[1]),
    date: hit[1],
    time: hit[2].replace(/\s/g, '').toUpperCase(),
  };
}
export function checkFilingStamp(
  reading: DocumentReading,
  first: string,
  second: string,
  zoom: string,
  closer?: string
) {
  const top = filingStamp(first),
    alt = filingStamp(second),
    detail = filingStamp(zoom);
  if (!top) return first;
  reading.transforms.push(
    'Enlarged filing stamp checked against page readings'
  );
  if (
    detail?.time === top.time &&
    detail.date === top.date &&
    !unsure.test(zoom)
  )
    return first;
  if (!detail || unsure.test(zoom) || detail.time !== top.time) {
    flagReading(
      reading,
      'The filing date could not be confirmed from the enlarged stamp.'
    );
    return first;
  }
  const confirmation = closer !== undefined ? filingStamp(closer) : alt;
  const agree =
    confirmation?.date === detail.date &&
    confirmation.time === detail.time &&
    !unsure.test(closer ?? second);
  // A disputed date must not enter the active index as an established fact.
  // Retain both full readings locally. Only change this exact stamp on the
  // derivative. No global substitutions, even for another identical date.
  if (agree)
    reading.transforms.push(
      'Filing date corroborated against the enlarged stamp'
    );
  else flagReading(reading, 'The filing date is unclear.', true);
  alternatives.set(
    reading,
    [first, second !== first ? second : '']
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 11800)
  );
  return (
    first.slice(0, top.offset) +
    (agree ? detail.date : '[unclear filing date]') +
    first.slice(top.offset + top.date.length)
  );
}

// A whole-page map often mixes large handwritten annotations with a tiny
// publisher imprint. Do not treat a reference to a map in a pleading as one.
export function isMapScan(text: string) {
  const opening = text.trim().slice(0, 300);
  return (
    /^(?:(?:this (?:image|page|scan|is)|the (?:image|page|scan)|a|an|image|scan|page)\b[^.\n]{0,125}\bmap\b|(?:world |street |geographic )?map\b)/i.test(
      opening
    ) &&
    /\b(?:legend|cartographic|continents?|geographic|latitude|longitude|states|countries|cities|world map|map of)\b/i.test(
      text
    ) &&
    /\b(?:sideways|rotated|illegible|unclear|unreadable|small|tiny|reduced|poor contrast)\b/i.test(
      text
    )
  );
}

// Only matching text fragments can become searchable labels. Never use
// approximate matching to repair a number, name, street or direction.
export function reconcileMapLabels(
  reading: DocumentReading,
  initial: string,
  independent: string
) {
  const normalize = (s: string) =>
    s.normalize('NFC').replace(/\s+/gu, ' ').toLowerCase().trim();
  const original = normalize(initial);
  const labels = new Map<string, string>();
  const lines = independent.trim().split(/\r?\n/);
  const header = lines.shift()?.trim();
  if (header === 'NOT_MAP') {
    flagReading(
      reading,
      'The second reading disagreed about the page layout.',
      true
    );
    return initial;
  }
  if (header === 'MAP')
    for (const line of lines) {
      const clean = line.trim();
      const key = normalize(clean);
      if (
        key.length < 2 ||
        key.length > 240 ||
        !/\p{L}/u.test(key) ||
        /[?[\]]|\b(?:unclear|illegible|unreadable)\b/i.test(key)
      )
        continue;
      let pos = original.indexOf(key);
      while (pos >= 0) {
        if (
          !/[\p{L}\p{N}]/u.test(
            (original[pos - 1] ?? '') + (original[pos + key.length] ?? '')
          )
        ) {
          labels.set(key, clean);
          break;
        }
        pos = original.indexOf(key, pos + 1);
      }
    }
  reading.transforms.push('Independent map label comparison');
  flagReading(
    reading,
    'Small print or marks on the map may be incomplete. Use the original for positions and exact details.'
  );
  alternatives.set(reading, initial.slice(0, 11800));
  return labels.size
    ? 'Map. Matching text fragments from two readings (locations and associations unverified):\n' +
        [...labels.values()].join('\n')
    : 'Map. No text could be matched reliably across readings. See the original for labels and markings.';
}

// Deduplicate only exact, uniquely anchored runs of whole lines. Single short
// repetitions may be two different ledger rows and must never disappear.
export function reconcileTiles(
  reading: DocumentReading,
  tiles: PdfTile[],
  texts: string[],
  locator: string,
  prefix: string
): DiscoveryPassage[] {
  if (
    tiles.length !== 3 ||
    texts.length !== 3 ||
    texts.some(t => !t.trim() || t.length > 11800)
  )
    throw new Error('Incomplete page tiles');
  reading.regions = tiles.map(tile => tile.region);
  reading.transforms.push(
    'Three overlapping horizontal strips, contrast adjustment',
    'Deskew ' + -tiles[0].skew + ' degrees'
  );
  const result: DiscoveryPassage[] = [];
  let prior: string[] = [];
  for (const [index, raw] of texts.entries()) {
    const lines = raw.trim().split(/\r?\n/);
    let skip = 0;
    if (index > 0) {
      for (let n = Math.min(prior.length, lines.length - 1, 100); n >= 2; n--) {
        const run = lines.slice(0, n).join('\n');
        if (run.length < 24 || prior.slice(-n).join('\n') !== run) continue;
        if (
          prior.join('\n').indexOf(run) !== prior.join('\n').lastIndexOf(run) ||
          lines.join('\n').lastIndexOf(run) !== 0
        )
          continue;
        if (new Set(lines.slice(0, n).map(l => l.trim())).size < 2) continue;
        skip = n;
        break;
      }
      if (!skip)
        flagReading(
          reading,
          'Overlapping sections may repeat or split rows. Compare the section boundaries.'
        );
    }
    const text = lines.slice(skip).join('\n').trim();
    if (!text) throw new Error('Empty page section');
    prior = lines;
    reviewVisibleText(reading, text);
    if (needsRecheck(text))
      flagReading(
        reading,
        'Verify critical fields in this dense section against the original.'
      );
    result.push({
      locator: index === 0 ? locator : locator + ', part ' + (index + 1),
      text: prefix + text,
      reading,
    });
  }
  return result;
}
