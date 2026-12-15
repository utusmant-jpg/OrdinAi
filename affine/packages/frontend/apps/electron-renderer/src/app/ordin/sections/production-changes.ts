import type {
  DiscoveryPassage,
  ProductionBatch,
  ProductionItem,
} from '@affine/electron/ordin-discovery';

import type {
  CaseCitation,
  LibraryFile,
  Project,
  ShellRoute,
  WorkspaceState,
} from '../workspace-state';

type Dependency = { label: string; locator?: string; route?: ShellRoute };
export type DeliveryRow = {
  item: ProductionItem;
  kind: ProductionItem['status'];
  file?: LibraryFile;
  previous?: LibraryFile;
  links: Dependency[];
};
type Delivery = { batch: ProductionBatch; rows: DeliveryRow[] };

// Index explicit links only. A matching name in a draft is not a citation.
function linkedWork(state: WorkspaceState, project: Project) {
  const projectId = project.id;
  const byFile = new Map<string, Dependency[]>();
  function add(id: string | undefined, entry: Dependency) {
    if (!id) return;
    const links = byFile.get(id) ?? [];
    links.push(entry);
    byFile.set(id, links);
  }
  const defense: ShellRoute = {
    section: 'projects',
    projectId,
    id: 'defense-review',
  };
  const findings = new Map((project.findings ?? []).map(f => [f.id, f]));
  for (const f of findings.values()) {
    const label = f.privateNote
      ? 'Private finding'
      : f.question
        ? 'Hearing question · ' + f.question
        : 'Finding · ' + (f.element || f.charge || f.locator);
    const link = { label, route: defense };
    add(f.fileId, link);
    add(f.secondFileId, link);
    if (f.countSource)
      add(f.countSource.fileId, {
        label: 'Count · ' + f.countSource.count,
        locator: f.countSource.locator,
        route: defense,
      });
  }
  for (const pair of project.statementPairs ?? []) {
    const link = {
      label: 'Witness comparison · ' + pair.witness,
      route: defense,
    };
    for (const id of [pair.priorFindingId, pair.laterFindingId])
      add(findings.get(id)?.fileId, link);
  }
  for (const bookmark of project.reviewBookmarks ?? [])
    for (const citation of bookmark.citations)
      if (citation.projectId === projectId)
        add(citation.sourceId, {
          label: 'Saved passage · ' + citation.locator,
          locator: citation.locator,
          route: {
            section: 'projects',
            projectId,
            id: 'review',
            tab: 'findings',
          },
        });
  for (const mark of project.evidenceMarks ?? [])
    add(mark.fileId, {
      label: 'Passage note · ' + mark.locator,
      locator: mark.locator,
    });
  for (const exhibit of project.hearingExhibits ?? [])
    add(exhibit.fileId, {
      label: 'Hearing exhibit · ' + exhibit.label,
      locator: exhibit.locator,
      route: defense,
    });
  for (const assignment of project.teamAssignments ?? [])
    for (const id of assignment.fileIds)
      add(id, { label: 'Assignment · ' + assignment.task });
  for (const review of state.reviews) {
    if (review.projectId !== projectId) continue;
    const link = {
      label: 'Review · ' + review.name,
      route: { section: 'tabular', projectId, id: review.id } as ShellRoute,
    };
    for (const id of new Set((review.cells ?? []).map(row => row.fileId)))
      add(id, link);
  }
  for (const thread of state.threads) {
    if (thread.projectId !== projectId || thread.botId) continue;
    const linked = new Set<string>();
    for (const message of thread.messages) {
      if (message.contextProjectId && message.contextProjectId !== projectId)
        continue;
      const drafts = (message.workProducts ?? []).map(draft => ({
        label: 'Draft in chat · ' + draft.title,
        route: { section: 'assistant', projectId, id: thread.id } as ShellRoute,
      }));
      for (const source of message.sources ?? []) {
        if (source.projectId !== projectId) continue;
        if (drafts.length)
          for (const draft of drafts) add(source.sourceId, draft);
        else linked.add(source.sourceId);
      }
    }
    const link: Dependency = {
      label: 'Chat · ' + thread.title,
      route: { section: 'assistant', projectId, id: thread.id },
    };
    for (const id of linked) add(id, link);
  }
  return byFile;
}

function digest(value?: string) {
  return value && /^[a-f0-9]{64}$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}

// The importer records file IDs for current receipts. Older or restored receipts
// may carry only a digest or a Bates number. Never cross the matter boundary.
export function deliveryHistory(
  state: WorkspaceState,
  project: Project
): Delivery[] {
  const files = new Map(
    state.files.filter(f => f.projectId === project.id).map(f => [f.id, f])
  );
  const linked = linkedWork(state, project);
  const hashes = new Map<string, LibraryFile>();
  const labels = new Map<string, LibraryFile>();
  const history: Delivery[] = [];
  const batches = [...(project.productions ?? [])]
    .reverse()
    .sort((a, b) => a.receivedAt - b.receivedAt);
  for (const batch of batches) {
    const rows: DeliveryRow[] = [];
    for (const item of batch.items) {
      const sha = digest(item.sha256);
      const id = item.fileId || item.duplicateOfFileId;
      const record = id ? files.get(id) : undefined;
      const bates = item.bates?.trim().toUpperCase();
      let file =
        item.status !== 'missing' &&
        record &&
        (!record.sha256 || !sha || digest(record.sha256) === sha)
          ? record
          : undefined;
      let kind = item.status;
      let previous: LibraryFile | undefined;
      if (kind !== 'missing' && kind !== 'ambiguous') {
        const exact = sha ? hashes.get(sha) : undefined;
        const explicit = item.replacesFileId
          ? files.get(item.replacesFileId)
          : undefined;
        const byBates = bates ? labels.get(bates) : undefined;
        if (kind === 'duplicate' || exact) {
          kind = 'duplicate';
          previous = exact ?? file;
          file = file ?? previous;
        } else if (explicit && byBates && explicit.id !== byBates.id) {
          kind = 'ambiguous';
        } else if (kind === 'replacement') {
          previous = explicit ?? (!item.replacesFileId ? byBates : undefined);
        } else if (
          byBates &&
          byBates.id !== file?.id &&
          sha &&
          digest(byBates.sha256)
        ) {
          previous = byBates;
          kind = sha === digest(previous.sha256) ? 'duplicate' : 'replacement';
        }
        if (file && kind !== 'ambiguous') {
          if (sha) hashes.set(sha, file);
          if (bates) labels.set(bates, file);
        }
      }
      const reference = previous?.id ?? item.replacesFileId;
      rows.push({
        item,
        kind,
        file,
        previous,
        links:
          kind === 'replacement' && reference
            ? [...new Set(linked.get(reference) ?? [])]
            : [],
      });
    }
    history.push({ batch, rows });
  }
  return history.reverse();
}
export function receiptCounts(rows: DeliveryRow[]) {
  const n = { new: 0, duplicate: 0, replacement: 0, ambiguous: 0, missing: 0 };
  const work = new Set<Dependency>();
  for (const row of rows) {
    n[row.kind]++;
    for (const link of row.links) work.add(link);
  }
  return { ...n, linked: work.size };
}
const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
function startOfDay(s: string, now: Date) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const day = weekdays.indexOf(s);
  if (day >= 0) d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7));
  else if (s === 'yesterday') d.setDate(d.getDate() - 1);
  else if (s !== 'today') {
    if (!/^\d{4}-\d\d-\d\d$/.test(s)) return;
    const [year, month, date] = s.split('-').map(Number);
    d.setFullYear(year, month - 1, date);
    if (d.getDate() !== date || d.getMonth() !== month - 1) return;
  }
  return d;
}
export async function readVersion(file: LibraryFile) {
  if (!file.projectId || typeof window === 'undefined') return;
  const result = await window.ordinDiscovery?.read(file.projectId, file.id);
  if (
    result?.ok &&
    result.value.projectId === file.projectId &&
    result.value.id === file.id
  )
    return result.value;
  return undefined;
}

export async function productionChangeAnswer(
  state: WorkspaceState,
  projectId: string,
  question: string,
  now = new Date(),
  active = () => true,
  activity?: (label: string) => void
) {
  const normalized = question
    .toLowerCase()
    .trim()
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const onDay =
    / (?:in|with|from) (?:the )?([a-z]+)'s (?:delivery|production|batch|supplement)$/.exec(
      normalized
    );
  const since = / since ([a-z]+|\d{4}-\d\d-\d\d)$/.exec(normalized);
  const when = onDay ?? since;
  const core = when ? normalized.slice(0, when.index) : normalized;
  if (
    !/^(?:(?:ok|please) )?(?:what(?:'s| is| has)? (?:new|changed|arrived|was added)|what did we receive|(?:show|list|summarize|compare|review)(?: me)?(?: the)? (?:changes|new files|latest (?:production|delivery|discovery)|supplemental discovery))(?: (?:in|with|from) (?:the )?(?:latest |new |last )?(?:production|discovery|delivery|batch|supplement))?$/.test(
      core
    )
  )
    return;
  const project = state.projects.find(p => p.id === projectId);
  if (!project?.productions?.length) return;
  const from = when ? startOfDay(when[1], now) : undefined;
  if (when && !from) return;
  const history = deliveryHistory(state, project);
  const until = new Date(from ?? now);
  until.setDate(until.getDate() + 1);
  const selected = from
    ? history.filter(
        h =>
          h.batch.receivedAt >= from.getTime() &&
          (!onDay || h.batch.receivedAt < until.getTime())
      )
    : history.slice(0, 1);
  const period = from
    ? (onDay ? 'Delivered ' : 'Since ') + from.toLocaleDateString()
    : 'Latest delivery · ' +
      new Date(history[0].batch.receivedAt).toLocaleDateString();
  const rows = selected.flatMap(h => h.rows);
  const counts = receiptCounts(rows);
  const sources: CaseCitation[] = [];
  function ref(file?: LibraryFile) {
    if (!file) return '';
    let n = sources.findIndex(s => s.sourceId === file.id) + 1;
    if (!n && sources.length < 40)
      n = sources.push({
        sourceId: file.id,
        sourceName: file.name,
        projectId,
        locator: 'File name',
        filenameMatch: true,
        text: file.name,
        ...(file.sha256 && { sourceSha256: file.sha256 }),
      });
    return n ? ' [E:' + n + ']' : '';
  }
  const lines = ['**' + period + '**'];
  if (!rows.length) lines.push('No recorded deliveries in this period.');
  else {
    lines.push(
      [
        counts.new + ' new',
        counts.replacement + ' revised',
        counts.duplicate +
          ' exact ' +
          (counts.duplicate === 1 ? 'copy' : 'copies'),
        counts.ambiguous ? counts.ambiguous + ' unmatched' : '',
        counts.missing
          ? counts.missing + ' listed but missing at delivery'
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    );
    if (counts.linked)
      lines.push(
        counts.linked +
          ' saved ' +
          (counts.linked === 1
            ? 'item links to an earlier version.'
            : 'items link to earlier versions.')
      );
    const names = {
      replacement: 'Revised',
      new: 'New',
      ambiguous: 'Unmatched',
      missing: 'Missing at delivery',
      duplicate: 'Exact copy',
    };
    const items: string[] = [];
    const safe = (s: string) => {
      const fence = '\x60'.repeat(
        1 + Math.max(0, ...Array.from(s.matchAll(/\x60+/g), m => m[0].length))
      );
      return fence + ' ' + s.replace(/[\r\n]/g, ' ') + ' ' + fence;
    };
    // The local summary uses the first paired wording change per revision.
    // Files exposes the remaining differences, including unmatched locations.
    let revised = 0;
    let remaining = 70000;
    outer: for (const kind of [
      'replacement',
      'new',
      'ambiguous',
      'missing',
      'duplicate',
    ] as const) {
      for (const row of rows) {
        if (kind !== row.kind) continue;
        const sourceCount = sources.length;
        let line =
          '- ' +
          names[kind] +
          ' · ' +
          safe(row.item.name) +
          ref(row.file) +
          (kind === 'replacement' && row.previous
            ? ' · Earlier version ' +
              safe(row.previous.name) +
              ref(row.previous)
            : kind === 'duplicate' &&
                row.previous &&
                row.previous.name !== row.item.name
              ? ' · Already held as ' + safe(row.previous.name)
              : '');
        if (
          kind === 'replacement' &&
          row.previous &&
          row.file &&
          row.previous.id !== row.file.id
        ) {
          if (!active()) return;
          const earlier = sources.findIndex(
            s => s.sourceId === row.previous?.id
          );
          const later = sources.findIndex(s => s.sourceId === row.file?.id);
          if (
            earlier >= 0 &&
            later >= 0 &&
            sources[earlier].filenameMatch &&
            sources[later].filenameMatch
          ) {
            activity?.(
              'Comparing saved text · ' +
                ++revised +
                ' of ' +
                counts.replacement
            );
            const pair = await comparisonExcerpts(row.previous, row.file);
            if (!active()) return;
            if (pair) {
              const comparison =
                '\n  - Earlier ' +
                safe(pair[0].excerpt) +
                ' [E:' +
                (earlier + 1) +
                ']\n  - Later ' +
                safe(pair[1].excerpt) +
                ' [E:' +
                (later + 1) +
                ']';
              if (line.length + comparison.length + 1 <= remaining) {
                line += comparison;
                sources[earlier] = pair[0].citation;
                sources[later] = pair[1].citation;
              }
            }
          }
        }
        if (line.length + 1 > remaining) {
          sources.length = sourceCount;
          break outer;
        }
        items.push(line);
        remaining -= line.length + 1;
      }
    }
    if (counts.replacement)
      lines.push('Compare saved text and linked work in Files → What changed?');
    lines.push(items.join('\n'));
    if (items.length < rows.length)
      lines.push(
        'Showing ' +
          items.length +
          ' of ' +
          rows.length +
          ' entries. See Files → Production ledger for every receipt.'
      );
  }
  return { text: lines.join('\n\n'), sources, contextProjectId: projectId };
}

export type ChangedPassage = {
  earlier?: DiscoveryPassage;
  later?: DiscoveryPassage;
};

// Pair the same recorded location, never two arbitrary hits from retrieval.
// Normalize spacing but preserve punctuation, numbers and letter case.
const collapsed = (s: string) => s.replace(/\s+/g, ' ').trim();
export function changedPassages(
  before: DiscoveryPassage[],
  after: DiscoveryPassage[]
) {
  const changes: ChangedPassage[] = [];
  const remaining = new Map(after.map(p => [p.locator, p]));
  for (const earlier of before) {
    const later = remaining.get(earlier.locator);
    remaining.delete(earlier.locator);
    if (!later || collapsed(earlier.text) !== collapsed(later.text))
      changes.push({ earlier, later });
  }
  for (const later of remaining.values()) changes.push({ later });
  return changes;
}

export function wording(change: ChangedPassage) {
  const first = collapsed(change.earlier?.text ?? '').split(' ');
  const second = collapsed(change.later?.text ?? '').split(' ');
  let start = 0,
    end = 0;
  const shortest = Math.min(first.length, second.length);
  while (start < shortest && first[start] === second[start]) start++;
  while (
    end < shortest - start &&
    first[first.length - end - 1] === second[second.length - end - 1]
  )
    end++;
  return [first, second].map(words => ({
    prefix:
      (start > 10 ? '… ' : '') +
      words.slice(Math.max(0, start - 10), start).join(' '),
    changed: words.slice(start, words.length - end).join(' '),
    suffix:
      words.slice(words.length - end, words.length - end + 10).join(' ') +
      (end > 10 ? ' …' : ''),
  }));
}

async function comparisonExcerpts(earlier: LibraryFile, later: LibraryFile) {
  // Work on the existing index only. The reader checks the linked originals
  // before returning passages, and no content is sent out for this comparison.
  const [a, b] = await Promise.all([
    readVersion(earlier),
    readVersion(later),
  ]).catch(() => []);
  if (!a || !b) return;
  const change = changedPassages(a.passages, b.passages).find(
    c => c.earlier?.text.trim() && c.later?.text.trim()
  );
  if (!change?.earlier || !change.later) return;
  const result: { citation: CaseCitation; excerpt: string }[] = [];
  const pair = wording(change);
  for (const [i, passage] of [change.earlier, change.later].entries()) {
    const file = i ? later : earlier;
    if (
      !file.projectId ||
      passage.locator.length > 240 ||
      passage.text.length > 12000
    )
      return;
    const { prefix, changed, suffix } = pair[i];
    const excerpt = collapsed([prefix, changed, suffix].join(' '));
    // Long machine text can include boilerplate before the first change.
    // Keep the differing words in view, or defer to the full text comparison.
    if (prefix.length > 200 || excerpt.includes('[E:')) return;
    const reading = passage.reading;
    if (
      reading?.originalSha256 &&
      file.sha256 &&
      digest(reading.originalSha256) !== digest(file.sha256)
    )
      return;
    result.push({
      excerpt: excerpt.length > 300 ? excerpt.slice(0, 300) + '…' : excerpt,
      citation: {
        projectId: file.projectId,
        sourceId: file.id,
        sourceName: file.name,
        locator: passage.locator,
        text: passage.text,
        ...(file.sha256 && { sourceSha256: file.sha256 }),
        ...(reading && {
          readingId: reading.readingId,
          readingState:
            reading.review?.decision === 'confirmed'
              ? 'confirmed'
              : reading.state,
        }),
      },
    });
  }
  return result;
}
