import {
  type CaseBrain,
  type CaseBrainCitation,
  caseBrainRoleLabel,
  type ReviewFocus,
  type ReviewItem,
  type ReviewResult,
  type ReviewRow,
} from '../../shared/ordin-case-brain';
import { addContext } from './review-brief';

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim();
type ProjectRow = { id: string; citations: CaseBrainCitation[] };
// Store references until a page is requested. Only construct search strings
// once per revision, and retain the last match list when paging through it.
export function buildAll(brain: CaseBrain, items: ReviewItem[]) {
  const entries: { kind: string; read: () => ReviewRow; terms?: string }[] = [];
  function collect<T extends ProjectRow>(
    kind: string,
    source: T[],
    render: (entry: T) => Omit<ReviewRow, 'citations' | 'id'>
  ) {
    for (const entry of source)
      entries.push({
        kind,
        read: () => ({
          id: entry.id,
          citations: entry.citations,
          ...render(entry),
        }),
      });
  }
  collect('facts', brain.facts, f => ({
    title: 'Key fact',
    label: f.basis ?? 'Fact',
    text: f.text,
    tags: f.link ? Object.values(f.link) : undefined,
  }));
  collect('timeline', brain.timeline, e => ({
    title: e.when,
    label: 'Timeline',
    text: e.text,
    event: e,
    tags: [
      e.clock,
      e.zone,
      e.until,
      e.sortKey,
      e.disputed ? 'disputed' : undefined,
    ].filter((x): x is string => !!x),
  }));
  collect('people', brain.people, p => ({
    title: p.name,
    label: caseBrainRoleLabel[p.role],
    text: p.note || p.name,
    tags: p.aliases,
    related: p.possibleMentions,
  }));
  collect('contradictions', brain.contradictions, c => ({
    title: 'Comparison',
    label: c.kind ?? 'Conflict',
    text: c.text,
  }));
  collect('questions', brain.questions, q => ({
    title: 'Question',
    label: q.kind ?? 'Lead',
    text: q.text,
    detail: q.limitation,
    related: q.counter,
  }));
  collect(
    'review',
    items.filter(
      i => !i.automatic && i.category !== 'Conflict' && i.category !== 'Lead'
    ),
    i => ({
      title: i.category,
      label: 'Source note',
      text: i.text,
      detail: i.state,
    })
  );
  const expanded = new Map<string, ReviewRow>();
  let previous: string | undefined;
  let matches = entries;
  return (focus: ReviewFocus): ReviewResult => {
    const terms = normalize(focus.query ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const key = JSON.stringify([focus.filter, terms]);
    if (previous !== key) {
      matches =
        !focus.filter && !terms.length
          ? entries
          : entries.filter(entry => {
              if (focus.filter && focus.filter !== entry.kind) return false;
              if (!terms.length) return true;
              if (entry.terms === undefined) {
                const r = entry.read();
                entry.terms = normalize(
                  [
                    r.label,
                    r.title,
                    r.text,
                    r.detail,
                    ...(r.tags ?? []),
                    ...[...r.citations, ...(r.related ?? [])].map(c =>
                      [c.sourceName, c.locator, c.quote].join(' ')
                    ),
                  ].join(' ')
                );
              }
              const haystack = entry.terms;
              return terms.every(term => haystack.includes(term));
            });
      previous = key;
    }
    const offset = Math.max(0, focus.offset ?? 0);
    const size = Math.max(1, Math.min(100, focus.size ?? 25));
    const page = matches.slice(offset, offset + size);
    const rows = page.map(e => e.read());
    // Investigate a selected lead across the whole record. A semantic
    // match supplies context only, never a new citation to the assertion.
    const selected = focus.id ? rows.findIndex(r => r.id === focus.id) : 0;
    if (page[selected]?.kind === 'questions' && size <= 30) {
      const question = rows[selected];
      const cached = expanded.get(question.id);
      if (cached) rows[selected] = cached;
      else {
        addContext(brain, [question]);
        if (expanded.size >= 80) {
          const oldest = expanded.keys().next();
          if (!oldest.done) expanded.delete(oldest.value);
        }
        expanded.set(question.id, question);
      }
    }
    return { total: matches.length, rows };
  };
}
