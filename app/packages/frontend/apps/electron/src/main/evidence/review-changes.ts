import { createHash } from 'node:crypto';

import type {
  CaseBrain,
  ReviewItem,
  ReviewRow,
} from '../../shared/ordin-case-brain';

// Keep only comparison metadata, never a second copy of a superseded reading.
export type ChangeBase = {
  files: string[];
  incoming: string[];
  support: Record<string, number>;
  gaps: string[];
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function* entries(brain: CaseBrain) {
  yield* brain.contradictions;
  yield* brain.facts;
  yield* brain.timeline;
  yield* brain.questions;
}
export function baseline(
  brain: CaseBrain,
  items: ReviewItem[],
  files: string[],
  incoming: string[]
): ChangeBase {
  const support: Record<string, number> = Object.create(null);
  for (const r of entries(brain))
    support[r.id] = new Set(r.citations.map(c => c.sourceId)).size;
  return {
    files,
    incoming,
    support,
    gaps: items.flatMap(i =>
      i.category === 'Missing item' && i.reference ? [digest(i.reference)] : []
    ),
  };
}
export function readBaseline(raw: unknown): ChangeBase | undefined {
  if (!raw || typeof raw !== 'object') return;
  const b = raw as ChangeBase;
  if (
    ![b.files, b.incoming, b.gaps].every(
      arr => Array.isArray(arr) && arr.every(v => typeof v === 'string')
    ) ||
    !b.support ||
    typeof b.support !== 'object' ||
    !Object.values(b.support).every(n => Number.isSafeInteger(n) && n >= 0)
  )
    return;
  return b;
}
export function reviewChanges(
  brain: CaseBrain,
  items: ReviewItem[],
  base?: ChangeBase
): ReviewRow[] {
  if (!base) return [];
  const incoming = new Set(base.incoming);
  const rows: ReviewRow[] = [];
  const gaps = new Set(base.gaps);
  const seen = new Set<string>();
  const bySource = new Map<string, ReviewRow>();
  const comparisons = new Set(brain.contradictions.map(c => c.id));
  for (const row of entries(brain)) {
    seen.add(row.id);
    const before = Object.hasOwn(base.support, row.id)
      ? base.support[row.id]
      : 0;
    const after = new Set(row.citations.map(c => c.sourceId)).size;
    for (const source of row.citations) {
      if (!incoming.has(source.sourceId) || bySource.has(source.sourceId))
        continue;
      bySource.set(source.sourceId, {
        id: 'file-' + source.sourceId,
        label: 'New source',
        title: source.sourceName,
        text: row.text,
        citations: row.citations,
      });
    }
    if ((before && before !== after) || (!before && comparisons.has(row.id))) {
      rows.push({
        id: row.id,
        label: 'Updated evidence',
        title: !before
          ? 'New comparison'
          : after > before
            ? 'Additional source'
            : 'Fewer sources',
        text: row.text,
        citations: row.citations,
      });
    }
  }
  for (const item of items)
    if (item.category === 'Missing item' && item.reference)
      gaps.delete(digest(item.reference));
  const removed = Object.keys(base.support).filter(id => !seen.has(id)).length;
  const summary: ReviewRow[] = [];
  if (gaps.size)
    summary.push({
      id: 'gaps',
      label: 'References',
      title: 'Missing item list changed',
      text:
        gaps.size +
        ' earlier ' +
        (gaps.size === 1 ? 'reference is' : 'references are') +
        ' no longer flagged. A filename match alone does not confirm receipt.',
      citations: [],
    });
  if (removed)
    summary.push({
      id: 'removed',
      label: 'Coverage',
      title: 'Earlier entries changed',
      text:
        removed +
        ' earlier ' +
        (removed === 1 ? 'entry is' : 'entries are') +
        ' no longer in the current reading. This can happen while a source is being checked.',
      citations: [],
    });
  return [...summary, ...rows, ...bySource.values()];
}
