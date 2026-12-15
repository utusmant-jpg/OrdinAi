import type { WorkspaceState } from '../workspace-state';
import { memoRefs } from './engine';
import type { Authority, ResearchLibrary, ResearchRun } from './types';
import { validityLabel } from './validity';

const RUN_LIMIT = 50;
const AUTHORITY_LIMIT = 1500;

export function emptyLibrary(): ResearchLibrary {
  return { runs: [], authorities: [] };
}

/**
 * Add what a run found to the matter's library. An authority found again
 * keeps counsel's own marks (confirmed, watched) and takes the newer check.
 */
export function mergeAuthorities(
  existing: Authority[],
  fresh: Authority[]
): Authority[] {
  const byKey = new Map(existing.map(item => [item.key, item]));
  for (const item of fresh) {
    const old = byKey.get(item.key);
    if (!old) {
      byKey.set(item.key, item);
      continue;
    }
    const newer = (item.checkedAt ?? 0) >= (old.checkedAt ?? 0) ? item : old;
    byKey.set(item.key, {
      ...old,
      ...item,
      validity: newer.validity,
      ...(newer.checkedAt ? { checkedAt: newer.checkedAt } : {}),
      issues: [...new Set([...old.issues, ...item.issues])],
      providers: [...new Set([...old.providers, ...item.providers])],
      origin: [...new Set([...old.origin, ...item.origin])],
      ...(old.confirmed && newer.validity.status === old.validity.status
        ? { confirmed: true as const }
        : {}),
      ...(old.watch ? { watch: true as const } : {}),
    });
  }
  return [...byKey.values()].slice(-AUTHORITY_LIMIT);
}

/** The workspace with a matter's research library changed. */
export function withLibrary(
  state: WorkspaceState,
  projectId: string,
  change: (library: ResearchLibrary) => ResearchLibrary
): WorkspaceState {
  return {
    ...state,
    projects: state.projects.map(project =>
      project.id === projectId
        ? {
            ...project,
            research: change(project.research ?? emptyLibrary()),
            updatedAt: Date.now(),
          }
        : project
    ),
  };
}

export function saveRun(
  library: ResearchLibrary,
  run: ResearchRun,
  authorities: Authority[]
): ResearchLibrary {
  return {
    ...library,
    runs: [run, ...library.runs.filter(item => item.id !== run.id)].slice(
      0,
      RUN_LIMIT
    ),
    authorities: mergeAuthorities(library.authorities, authorities),
  };
}

/** A table of authorities in plain text, grouped by kind, with each status. */
export function tableOfAuthorities(authorities: Authority[]) {
  const group = (kind: Authority['kind'], title: string) => {
    const rows = authorities
      .filter(item => item.kind === kind)
      .sort((a, b) => a.title.localeCompare(b.title));
    return rows.length
      ? [
          title,
          ...rows.map(
            item =>
              '- ' +
              item.title +
              (item.citation ? ', ' + item.citation : '') +
              (item.court
                ? ' (' + item.court + (item.date ? ', ' + item.date : '') + ')'
                : '') +
              ' — ' +
              validityLabel[item.validity.status] +
              (item.validity.checkedBy
                ? ' (' + item.validity.checkedBy + ')'
                : '')
          ),
          '',
        ]
      : [];
  };
  return [
    'Table of authorities',
    '',
    ...group('case', 'Cases'),
    ...group('statute', 'Statutes'),
    ...group('rule', 'Rules'),
  ].join('\n');
}

/** The memo as text for the matter draft: references spelled out, then a table of authorities. */
export function memoForDraft(run: ResearchRun, authorities: Authority[]) {
  const used = authorities.filter(item => run.found.includes(item.key));
  const refs = memoRefs(used);
  const names = new Map(
    [...refs].map(([key, ref]) => {
      const item = used.find(row => row.key === key);
      if (!item) throw new Error('Missing source for reference ' + ref);
      return [ref, item.title + (item.citation ? ', ' + item.citation : '')];
    })
  );
  const memo = (run.memo ?? '')
    .replace(/\[(A\d{1,3})\]/g, (_whole, ref: string) =>
      names.has(ref) ? '(' + names.get(ref) + ')' : ''
    )
    .replace(/\[(W\d{1,3})\]/g, (_whole, ref: string) => {
      const page = run.background?.find(item => item.id === ref);
      return page
        ? '(secondary source: ' + page.title + ', ' + page.site + ')'
        : '';
    });
  return [
    'Research: ' + run.plan.question,
    'Prepared ' +
      new Date(run.createdAt).toLocaleDateString() +
      '. Verify every authority before relying on it.',
    '',
    memo,
    '',
    tableOfAuthorities(used),
  ].join('\n');
}
