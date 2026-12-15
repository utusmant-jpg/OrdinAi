import type { CaseCitation } from '../workspace-state';
import { requestedFileNames } from './answer-completeness';
import {
  casePassagePacket,
  locatorInterval,
  temporalCues,
} from './case-retrieval';
import { responseWeight } from './case-timeline';
import { claimParts, refs } from './evidence-check';

type Packet = ReturnType<typeof casePassagePacket>;

// Rebuild from evidence, never from a rejected sentence. Reference numbers
// are hints for ranking only. In particular they cannot exclude a second
// exhibit missing from the original answer.
export function recoveryPacket(
  question: string,
  sources: CaseCitation[],
  draft: string,
  budget: number,
  dated: Packet = []
) {
  const names = requestedFileNames(
    question,
    sources.map(s => s.sourceName)
  );
  const cited = new Set(refs(draft));
  const response = responseWeight(question);
  const { times } = temporalCues(question);
  const packet = dated.length ? dated : casePassagePacket(sources);
  const groups = new Map<string, { item: Packet[number]; weight: number }[]>();
  for (const item of packet) {
    const index = Number(item.ref.slice(1));
    const source = sources[index - 1];
    if (!source || !item.excerpt.trim()) continue;
    const interval = locatorInterval(item.location);
    const target =
      interval &&
      times.some(
        ({ exact, wholeSecond }) =>
          interval.start === exact ||
          (wholeSecond && Math.floor(interval.start) === exact) ||
          (interval.start < exact && interval.end > exact)
      );
    const weight = dated.length
      ? 0
      : (names.has(item.file) ? 16 : 0) +
        (response?.(source.text) ?? 0) +
        (target ? 8 : 0) +
        (cited.has(index) ? 4 : 0) +
        (source.coverageSample ? 0 : 1);
    const rows = groups.get(source.sourceId) ?? [];
    rows.push({ item, weight });
    groups.set(source.sourceId, rows);
  }
  const files = [...groups.values()]
    .map(rows => rows.sort((a, b) => b.weight - a.weight))
    .sort((a, b) => b[0].weight - a[0].weight);
  const selected: Packet = [];
  // Preserve whole observations with their original labels. Fit one per
  // represented file before adding a second, even on a single-sided draft.
  for (let round = 0; files.length; round++) {
    for (let i = 0; i < files.length;) {
      const rows = files[i];
      const { item } = rows[round];
      if (round + 1 === rows.length) files.splice(i, 1);
      else i++;
      const size = JSON.stringify(item).length + 1;
      if (size > budget) continue;
      selected.push(item);
      budget -= size;
    }
  }
  return selected;
}

// Every sentence of a replacement answer must stand on its own. A valid
// marker in a later paragraph cannot rescue an ungrounded opening claim.
export function groundedRevision(text: string, packet: Packet) {
  const allowed = new Set(packet.map(item => Number(item.ref.slice(1))));
  if (!text.trim() || /\[(?:E:|R\d)/i.test(text)) return false;
  return text
    .split(/\r?\n/)
    .flatMap(claimParts)
    .every(part => {
      if (!part.trim()) return true;
      const cited = refs(part);
      return (
        cited.length > 0 &&
        cited.every(index => allowed.has(index)) &&
        /[\p{L}\p{N}]/u.test(part.replace(/\[[^\]]*\]/g, ''))
      );
    });
}

// A surviving heading or qualification alone is not an answer. Use actual
// ledger offsets, never model-provided text or locators from a failed draft.
export function overviewSourceLinks(question: string, sources: CaseCitation[]) {
  const gaps = /\bmissing\b/i.test(question);
  const seen = new Set<string>();
  const links: string[] = [];
  const candidates = sources
    .map((source, i) => ({
      source,
      i,
      score: Number(
        gaps &&
          /\b(?:missing|not (?:provided|received|produced)|discovery|outstanding|requested)\b/i.test(
            source.text
          )
      ),
    }))
    .sort((a, b) => b.score - a.score);
  const label = (value: string) =>
    value.replace(/[\r\n[\]*_<>|\x60\\]/g, ' ').trim();
  for (const { source, i } of candidates) {
    if (seen.has(source.sourceId)) continue;
    seen.add(source.sourceId);
    links.push(
      '- ' +
        label(source.sourceName) +
        ' · ' +
        label(source.locator) +
        ' [S' +
        (i + 1) +
        ']'
    );
    if (links.length >= 5) break;
  }
  return [
    (gaps
      ? 'These excerpts do not establish which items are still missing.'
      : 'I couldn’t verify a full overview.') +
      ' Matching passages from the case files',
    ...links,
  ].join('\n');
}
