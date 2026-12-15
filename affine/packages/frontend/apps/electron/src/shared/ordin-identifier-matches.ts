import type { DiscoveryPassage } from './ordin-discovery';

// Machine transcripts of recordings are unconfirmed until counsel listens to
// the original. Shared home of the predicate; the renderer's speech-lead
// re-exports it.
export function isUnconfirmedSpeech(source: {
  locator: string;
  text: string;
  unconfirmedSpeech?: true;
}) {
  return (
    source.unconfirmedSpeech === true ||
    (/^Audio\b/i.test(source.locator) &&
      (/\bspeech segment \d+\b/i.test(source.locator) ||
        /^\s*(?:(?:Local|Gemini) )?Machine transcript\s*\(/i.test(source.text)))
  );
}

const identifierMaxLength = 64;
const identifier =
  /^[A-Za-z0-9]+(?:[-._/][A-Za-z0-9]+)*(?: [A-Za-z0-9]+(?:[-._/][A-Za-z0-9]+)*)*$/;
const token = /[\p{L}\p{M}\p{N}]+(?:[-._/][\p{L}\p{M}\p{N}]+)*/gu;
const opticalPairs = ['0O', '1IL', '2Z', '5S', '6G', '8B'];
const ocrPage =
  /^(?:Page [1-9]\d* · local OCR|OCR page [1-9]\d*)(?:, part \d+)?$/i;
const ocrImage = /^Image · local OCR(?:, part \d+)?$/i;

export type IdentifierSource = 'pdf' | 'image' | 'other';

export type IdentifierMatch = {
  locator: string;
  machineRead: boolean;
  unconfirmedSpeech?: true;
  before: string;
  text: string;
  after: string;
  kind: 'exact' | 'candidate';
};

export function parseIdentifier(input: string) {
  const value = input.trim();
  if (value.length <= identifierMaxLength && identifier.test(value))
    return value.toUpperCase();
  return undefined;
}

function isOcrLookalike(query: string, observed: string, maxChanges: number) {
  if (query.length !== observed.length) return false;
  let changes = 0;
  for (let i = 0; i < query.length; i++) {
    if (query[i] === observed[i]) continue;
    if (
      ++changes > maxChanges ||
      !opticalPairs.some(
        pair => pair.includes(query[i]) && pair.includes(observed[i])
      )
    )
      return false;
  }
  return changes > 0;
}

/** A generated photo description cannot establish text on the original. */
export function hasIdentifierText(
  passage: Pick<DiscoveryPassage, 'locator' | 'text'>,
  source: IdentifierSource
): boolean {
  return (
    /\S/.test(passage.text) &&
    !(
      source === 'image' &&
      passage.locator === 'Image' &&
      /^Machine observation \(verify against original\):/i.test(passage.text)
    )
  );
}

export function* identifierMatches(
  passage: DiscoveryPassage,
  query: string,
  source: IdentifierSource
): Generator<IdentifierMatch> {
  if (!hasIdentifierText(passage, source)) return;
  const machineRead =
    (source === 'pdf' && ocrPage.test(passage.locator)) ||
    (source === 'image' && ocrImage.test(passage.locator));
  const unconfirmedSpeech = isUnconfirmedSpeech(passage);
  const length = query.replace(/[-._/]/g, '').length;
  const suggest =
    machineRead && /[A-Z]/.test(query) && /\d/.test(query) && length >= 5;
  const maxChanges = length >= 10 ? 3 : 2;
  if (/\S \S/.test(query)) {
    // Spaced identifiers — EXHIBIT A — are matched as whole phrases with
    // token boundaries so near-neighbors like EXHIBIT 4 stay distinct.
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phrase = new RegExp(
      '(?<![-._/\\p{L}\\p{N}])' +
        escaped.replace(/ /g, '\\s+') +
        '(?![-_/\\p{L}\\p{N}]|\\.[\\p{L}\\p{N}])',

      'giu'
    );
    for (const match of passage.text.matchAll(phrase)) {
      const start = match.index;
      const end = start + match[0].length;
      yield {
        locator: passage.locator,
        machineRead,
        ...(unconfirmedSpeech && { unconfirmedSpeech: true }),
        kind: 'exact',
        before:
          (start > 45 ? '…' : '') +
          passage.text.slice(Math.max(0, start - 45), start),
        text: match[0],
        after:
          passage.text.slice(end, end + 55) +
          (passage.text.length > end + 55 ? '…' : ''),
      };
    }
    return;
  }
  for (const match of passage.text.matchAll(token)) {
    const raw = match[0];
    if (raw.length !== query.length || !identifier.test(raw)) continue;
    const observed = raw.toUpperCase();
    const kind =
      observed === query
        ? 'exact'
        : suggest && isOcrLookalike(query, observed, maxChanges)
          ? 'candidate'
          : undefined;
    if (!kind) continue;
    const start = match.index;
    const end = start + raw.length;
    yield {
      locator: passage.locator,
      machineRead,
      ...(unconfirmedSpeech && { unconfirmedSpeech: true }),
      kind,
      before:
        (start > 45 ? '…' : '') +
        passage.text.slice(Math.max(0, start - 45), start),
      text: raw,
      after:
        passage.text.slice(end, end + 55) +
        (passage.text.length > end + 55 ? '…' : ''),
    };
  }
}
