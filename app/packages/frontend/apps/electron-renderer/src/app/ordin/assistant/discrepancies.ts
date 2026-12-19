import { isUnconfirmedSpeech } from '../speech-lead';
import type { CaseCitation } from '../workspace-state';

export type DiscrepancyKind =
  | 'contradiction'
  | 'clock-offset'
  | 'not-contradiction';
export type DiscrepancyAssessment = {
  kind: DiscrepancyKind;
  text: string;
  firstClaim: string;
  secondClaim: string;
  first: CaseCitation[];
  second: CaseCitation[];
  problems: string[];
  promotable: boolean;
};

const heading =
  /^\s*(?:[-*]\s*)?\*\*(contradiction|conflict|discrepancy|clock offset|not a contradiction|different moment|duplicate wording|unrelated event):\*\*\s*(.+)$/gim;
const explicitSeparator = /\s+—\s*versus\s*—\s+/gi;
const separator = /\s+(?:whereas|while|in contrast to|compared with)\s+/gi;
const citationBlock = /\[([^\]\r\n]{0,240})\]/g;
const citation = /(?:\bS([1-9]\d{0,2})\b|\bE:([1-9]\d{0,2})\b)/g;

function kindOf(label: string): DiscrepancyKind {
  const normalized = label.toLowerCase();
  if (normalized === 'clock offset') return 'clock-offset';
  if (
    [
      'not a contradiction',
      'different moment',
      'duplicate wording',
      'unrelated event',
    ].includes(normalized)
  )
    return 'not-contradiction';
  return 'contradiction';
}
function citations(side: string, sources: CaseCitation[]) {
  const result: CaseCitation[] = [];
  for (const block of side.matchAll(citationBlock)) {
    if (
      !/^\s*(?:S[1-9]\d{0,2}|E:[A-Za-z0-9][A-Za-z0-9-]{0,100})\b/.test(block[1])
    )
      continue;
    for (const match of block[1].matchAll(citation)) {
      const source = sources[Number(match[1] ?? match[2]) - 1];
      if (source && !result.includes(source)) result.push(source);
    }
  }
  return result;
}
function claim(side: string) {
  return side
    .replace(
      /\[(?:[SR][1-9]\d{0,2}|E:[A-Za-z0-9][A-Za-z0-9-]{0,100})\b[^\]\r\n]{0,240}\]/g,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/, '');
}
function samePassage(a: CaseCitation, b: CaseCitation) {
  return (
    a.sourceId === b.sourceId &&
    a.locator === b.locator &&
    a.text.replace(/\s+/g, ' ').trim().toLowerCase() ===
      b.text.replace(/\s+/g, ' ').trim().toLowerCase()
  );
}
function distinctCrossExhibit(first: CaseCitation[], second: CaseCitation[]) {
  return first.some(a =>
    second.some(b => a.sourceId !== b.sourceId && !samePassage(a, b))
  );
}

// Parses the explicit case-review taxonomy requested from the provider. The
// taxonomy is evidence organization, not an independent factual finding: only
// structurally verified, cross-exhibit contradiction pairs are eligible for
// counsel to promote into the worksheet.
export function discrepancyAssessments(
  text: string,
  sources: CaseCitation[]
): DiscrepancyAssessment[] {
  const result: DiscrepancyAssessment[] = [];
  for (const match of text.matchAll(heading)) {
    const kind = kindOf(match[1]);
    const body = match[2].trim();
    const explicit = [...body.matchAll(explicitSeparator)];
    const separators = explicit.length
      ? explicit
      : [...body.matchAll(separator)];
    const split = explicit.length
      ? explicit[0]
      : separators[separators.length - 1];
    const left = split ? body.slice(0, split.index) : body;
    const right = split ? body.slice(split.index + split[0].length) : '';
    const first = citations(left, sources);
    const second = citations(right, sources);
    const problems: string[] = [];
    if (!split) problems.push('missing versus comparison');
    if (!first.length || !second.length)
      problems.push('missing citation on one side');
    if (first.length && second.length && !distinctCrossExhibit(first, second))
      problems.push('no distinct cross-exhibit citation pair');
    else if (
      first[0] &&
      second[0] &&
      (first[0].sourceId === second[0].sourceId ||
        samePassage(first[0], second[0]))
    )
      problems.push('lead citations are not a cross-exhibit pair');
    const speech = [...first, ...second].some(isUnconfirmedSpeech);
    if (kind === 'contradiction' && speech)
      problems.push('unconfirmed speech needs original review');
    const firstClaim = claim(left);
    const secondClaim = claim(right);
    if (!firstClaim || !secondClaim) problems.push('missing claim wording');
    result.push({
      kind,
      text: body,
      firstClaim,
      secondClaim,
      first,
      second,
      problems,
      promotable:
        kind === 'contradiction' &&
        problems.length === 0 &&
        first.length > 0 &&
        second.length > 0,
    });
  }
  return result;
}
