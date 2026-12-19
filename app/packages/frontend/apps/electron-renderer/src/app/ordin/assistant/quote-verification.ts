import { Lexer, type MarkedToken, type Token } from 'marked';

import { isUnconfirmedSpeech, unconfirmedSpeechNotice } from '../speech-lead';
import type { CaseCitation } from '../workspace-state';

export const citationGroup =
  /(\[(?:[SR][1-9]\d{0,2}\b|E:[A-Za-z0-9][A-Za-z0-9-]{0,100}\b|A:[A-Za-z0-9][A-Za-z0-9-]{1,100})[^\]\r\n]{0,240}\])/g;
const citationId =
  /(?:\b[SR][1-9]\d{0,2}\b|\bE:[A-Za-z0-9][A-Za-z0-9-]{0,100}\b|\bA:[A-Za-z0-9][A-Za-z0-9-]{1,100})/g;

export function rewriteEvidenceReferences(text: string) {
  return text.replace(citationGroup, group =>
    group.replace(/\bS([1-9]\d{0,2})(?=[\s,;\]])/g, 'E:$1')
  );
}

export function evidenceCitationIndex(id: string) {
  if (id.startsWith('S')) return Number(id.slice(1));
  if (id.startsWith('E:')) return Number(id.slice(2));
  return 0;
}
const quoted =
  /“([^”]+)”|"([^"]+)"|‘([\s\S]+?)’(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])'([\s\S]+?)'(?![\p{L}\p{N}])/gu;
type Group = { ids: string[]; start: number; end: number };
function groups(text: string) {
  const result: Group[] = [];
  for (const m of text.matchAll(citationGroup)) {
    const ids = m[0].match(citationId) ?? [];
    const previous = result.at(-1);
    if (previous && /^[\s,;&]*$/.test(text.slice(previous.end, m.index))) {
      previous.ids.push(...ids);
      previous.end = m.index + m[0].length;
    } else result.push({ ids, start: m.index, end: m.index + m[0].length });
  }
  return result;
}
function evidenceIds(text: string) {
  return [
    ...new Set(
      [...paragraphs(Lexer.lex(text, { gfm: true }))].flatMap(paragraph =>
        groups(paragraph).flatMap(group => group.ids)
      )
    ),
  ].filter(id => evidenceCitationIndex(id) > 0);
}
export function citedFileCount(text: string, sources: CaseCitation[]) {
  return new Set(
    evidenceIds(text)
      .map(id => sources[evidenceCitationIndex(id) - 1]?.sourceId)
      .filter(Boolean)
  ).size;
}
export function caseCitationIssues(text: string, sourceCount: number) {
  const ids = evidenceIds(text);
  return {
    missing: !ids.some(id => evidenceCitationIndex(id) <= sourceCount),
    unknown: ids.filter(id => evidenceCitationIndex(id) > sourceCount),
  };
}
export function stripUnknownResearchCitations(
  text: string,
  authorityCount: number,
  citableIndexes?: ReadonlySet<number>
) {
  let changed = false;
  const stripped = text.replace(citationGroup, token => {
    const researchIds = (token.match(citationId) ?? []).filter(id =>
      id.startsWith('R')
    );
    if (!researchIds.length) return token;
    if (
      researchIds.every(id => {
        const index = Number(id.slice(1));
        return (
          index >= 1 &&
          index <= authorityCount &&
          (!citableIndexes || citableIndexes.has(index))
        );
      })
    )
      return token;
    changed = true;
    return '';
  });
  if (!changed) return text;
  return stripped
    .replace(/[ \t]+([,.;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n');
}

export function caseReviewIssues(text: string, sources: CaseCitation[]) {
  const lines = [...paragraphs(Lexer.lex(text, { gfm: true }))];
  const conflicts = lines.filter(line =>
    /^(?:conflict|discrepancy|contradiction|clock offset|not a contradiction)\s*:/i.test(
      line.trim()
    )
  );
  const noConflict = lines.some(line =>
    /^no supported conflicts identified in this packet\b/i.test(line.trim())
  );
  const wording = (value: string) =>
    value.replace(/\s+/g, ' ').trim().toLowerCase();
  function cited(side: string) {
    return groups(side).flatMap(group =>
      group.ids.flatMap(id => {
        const source = evidenceCitationIndex(id)
          ? sources[evidenceCitationIndex(id) - 1]
          : undefined;
        return source ? [source] : [];
      })
    );
  }
  let speechConflicts = 0;
  const unpaired = conflicts.filter(conflict => {
    // Split at the last separator: earlier occurrences are usually
    // subordinate conjunctions inside the first side, not the versus marker.
    const separators = [
      ...conflict.matchAll(
        /\s+(?:—\s*versus\s*—|whereas|while|in contrast to|compared with)\s+/gi
      ),
    ];
    const separator = separators[separators.length - 1];
    const sides = separator
      ? [
          conflict.slice(0, separator.index),
          conflict.slice(separator.index + separator[0].length),
        ]
      : [conflict];
    if (sides.length !== 2) return true;
    sides[0] = sides[0].replace(
      /^\s*(?:conflict|discrepancy|contradiction|clock offset|not a contradiction)\s*:/i,
      ''
    );
    if (
      sides.some(side => !/[\p{L}\p{N}]/u.test(side.replace(citationGroup, '')))
    )
      return true;
    const [first, second] = sides.map(cited);
    if (
      /^(?:conflict|discrepancy|contradiction)\s*:/i.test(conflict.trim()) &&
      [...first, ...second].some(isUnconfirmedSpeech)
    ) {
      speechConflicts++;
      return false;
    }
    return !first.some(a =>
      second.some(
        b =>
          (a.sourceId !== b.sourceId || a.locator !== b.locator) &&
          wording(a.text) !== wording(b.text)
      )
    );
  }).length;
  return {
    unpaired,
    ...(speechConflicts > 0 && { speechConflicts }),
    missingAssessment: conflicts.length === 0 && !noConflict,
  };
}
function plain(tokens: Token[]): string {
  return tokens
    .map(raw => {
      const t = raw as MarkedToken;
      if (t.type === 'br') return '\n';
      if (t.type === 'text' || t.type === 'escape')
        return t.type === 'text' && t.tokens ? plain(t.tokens) : t.text;
      if (
        t.type === 'strong' ||
        t.type === 'em' ||
        t.type === 'del' ||
        t.type === 'link'
      )
        return plain(t.tokens);
      return '\u0000';
    })
    .join('');
}
function* paragraphs(tokens: Token[]): Generator<string> {
  for (const raw of tokens) {
    const t = raw as MarkedToken;
    if (t.type === 'paragraph' || t.type === 'heading') yield plain(t.tokens);
    else if (t.type === 'list')
      for (const item of t.items) yield* paragraphs(item.tokens);
    else if (t.type === 'blockquote') yield* paragraphs(t.tokens);
    else if (t.type === 'table')
      for (const row of [t.header, ...t.rows])
        for (const cell of row) yield plain(cell.tokens);
    else if (t.type === 'text') yield t.tokens ? plain(t.tokens) : t.text;
  }
}
function sameClause(gap: string) {
  const words = gap.replace(quoted, match =>
    /[.!?][”’"']$/.test(match) ? '!' : ' '
  );
  if (words.includes('\u0000') || /[!?;]/.test(words)) return false;
  for (const stop of words.matchAll(/\.(?=\s|$)/gu)) {
    const previous = words.slice(0, stop.index).match(/[\p{L}.]+$/u)?.[0] ?? '';
    const next = words.slice(stop.index + 1).trimStart();
    const abbreviation =
      /^[A-Z]$|^(?:[A-Za-z]\.)+[A-Za-z]$/.test(previous) ||
      /^(?:ne|nw|se|sw|st|ave|blvd|rd|ln|ct|dr|hwy|pkwy|mr|mrs|ms|hon|sgt|det|lt|capt|ofc|v|vs|no|nos|ex|exs|tr|vol|pp?|para|sec|art|app|supp|inc|dept|dist|cir|e\.g|i\.e)$/i.test(
        previous
      );
    if (
      !abbreviation ||
      /^(?:The|This|That|Another|It|He|She|They|However|According|Meanwhile|Counsel|Officers)\b/.test(
        next
      )
    )
      return false;
  }
  return true;
}
function relatedGroup(
  text: string,
  refs: Group[],
  start: number,
  end: number,
  content: string
) {
  const next = refs.find(ref => ref.start >= end);
  const previous = refs.findLast(ref => ref.end <= start);
  const after = next ? text.slice(end, next.start) : '';
  // A citation can immediately follow a sentence's punctuation or closing parenthesis.
  if (next && /^[\s.,:!?;()–—-]*$/.test(after)) return next;
  const before = previous ? text.slice(previous.end, start) : '';
  if (previous && /^[\s,:()–—-]*$/.test(before)) return previous;
  // Otherwise stay within the same sentence or semicolon-delimited clause.
  // Internal punctuation is quoted material. A full stop just inside a closing
  // quote can still end the surrounding sentence.
  if (next && sameClause(after) && !/[.!?]\s*$/.test(content)) return next;
  if (previous && sameClause(before)) return previous;
  return undefined;
}
// Quotes anywhere in a paragraph citing this label, without the strict
// clause-attribution rules. Answers often write attribution scaffolding
// between the quote and its citation marker (“…” — Exhibit.pdf, Page 3 [S2]),
// which strict attribution rejects; callers that verify the quote against the
// passage itself (exact match) can use this wider net safely.
export function quotesNearCitation(reply: string, label: string) {
  const matches: { quote: string; distance: number }[] = [];
  for (const text of paragraphs(Lexer.lex(reply, { gfm: true }))) {
    const refs = groups(text);
    const own = refs.filter(ref => ref.ids.includes(label));
    if (!own.length) continue;
    for (const m of text.matchAll(quoted)) {
      const content = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
      if (!content || content.includes('\u0000')) continue;
      const distance = Math.min(
        ...own.map(ref =>
          Math.min(Math.abs(ref.start - m.index), Math.abs(ref.end - m.index))
        )
      );
      matches.push({ quote: content, distance });
    }
  }
  // Nearest-first ordering keeps one exhibit's quote ahead of another's when a
  // paragraph cites several exhibits; exact passage matching then verifies.
  const seen = new Set<string>();
  return matches
    .sort((a, b) => a.distance - b.distance)
    .map(match => match.quote)
    .filter(quote => {
      if (seen.has(quote)) return false;
      seen.add(quote);
      return true;
    });
}

export function quotedPhrases(text: string) {
  return [
    ...new Set(
      [...text.matchAll(quoted)]
        .map(match => (match[1] ?? match[2] ?? match[3] ?? match[4]).trim())
        .filter(content => content && !content.includes('\u0000'))
    ),
  ];
}

// Quotes in the single sentence or line containing the clicked citation
// occurrence. Occurrence-level pinpointing: a citation whose sentence has no
// verbatim quote is ambiguous and must not borrow another claim's quote.
export function quotesInOccurrenceSentence(
  text: string,
  start: number,
  end: number
) {
  let from = 0;
  let to = text.length;
  for (const m of text.matchAll(/[.!?](?=\s|$)|\n/g)) {
    if (m.index < start) from = m.index + m[0].length;
    else if (m.index >= end) {
      to = m.index;
      break;
    }
  }
  const span = text.slice(from, to);
  // Order quotes by closeness to the clicked citation occurrence: in a
  // sentence citing two sources, each citation's own quote is the nearest.
  const positioned: { content: string; distance: number }[] = [];
  for (const m of span.matchAll(quoted)) {
    const content = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
    if (!content || content.includes('\u0000')) continue;
    const center = from + m.index + m[0].length / 2;
    const distance = Math.min(Math.abs(center - start), Math.abs(center - end));
    if (!positioned.some(entry => entry.content === content))
      positioned.push({ content, distance });
  }
  return positioned
    .sort((a, b) => a.distance - b.distance)
    .map(entry => entry.content);
}

export function quotesForCitation(reply: string, label: string) {
  const matches = new Set<string>();
  for (const text of paragraphs(Lexer.lex(reply, { gfm: true }))) {
    const refs = groups(text);
    if (!refs.some(ref => ref.ids.includes(label))) continue;
    for (const m of text.matchAll(quoted)) {
      const content = (m[1] ?? m[2] ?? m[3] ?? m[4]).trim();
      if (!content || content.includes('\u0000')) continue;
      const group = relatedGroup(
        text,
        refs,
        m.index,
        m.index + m[0].length,
        content
      );
      if (group?.ids.includes(label)) matches.add(content);
    }
  }
  return [...matches];
}
function containsWording(passage: string, quote: string) {
  if (!quote) return false;
  const word = /[\p{L}\p{N}]/u;
  for (
    let pos = passage.indexOf(quote);
    pos >= 0;
    pos = passage.indexOf(quote, pos + 1)
  ) {
    const end = pos + quote.length;
    if (
      !(word.test(quote[0]) && word.test(passage[pos - 1] ?? '')) &&
      !(word.test(quote[quote.length - 1]) && word.test(passage[end] ?? ''))
    )
      return true;
  }
  return false;
}
export function compareQuote(quote: string, passage: string) {
  if (!passage.trim()) return 'No saved passage available for comparison';
  if (containsWording(passage, quote)) return 'Exact wording match';
  const spaces = (value: string) => value.replace(/\s+/gu, ' ').trim();
  return containsWording(spaces(passage), spaces(quote))
    ? 'Matches after normalizing whitespace'
    : 'Wording not found in cited passage';
}
type CitedExcerpt = Pick<
  CaseCitation,
  'locator' | 'text' | 'unconfirmedSpeech'
>;
export function compareCitedQuote(quote: string, source: CitedExcerpt) {
  return isUnconfirmedSpeech(source)
    ? unconfirmedSpeechNotice
    : compareQuote(quote, source.text);
}
export function machineSource(
  locator: string,
  passage: string,
  unconfirmedSpeech?: true,
  readingState?: CaseCitation['readingState']
) {
  if (readingState === 'confirmed')
    return 'A reviewer confirmed this machine reading. Open the original to inspect the source.';
  if (readingState === 'conflict')
    return 'Readings disagree. Check the saved excerpt against the original before relying on it.';
  if (readingState === 'uncertain')
    return 'The reading is uncertain. Check this section in the original.';
  if (/^Image · local OCR\b/i.test(locator))
    return 'Machine-derived OCR. Check the original image for transcription errors.';
  if (/\blocal OCR\b|^OCR page\b/i.test(locator))
    return 'Machine-derived OCR. Check the original page for transcription errors.';
  if (isUnconfirmedSpeech({ locator, text: passage, unconfirmedSpeech }))
    return 'Machine-generated transcript. Listen to the original audio at this timestamp to verify exact wording.';
  if (
    /^(?:Image\b|Frame at\b)/i.test(locator) &&
    /^(?:Sampled frame,\s*)?Machine observation\s*\(/i.test(passage)
  )
    return 'Machine-generated observation. Check the original for the detail described.';
  return undefined;
}
