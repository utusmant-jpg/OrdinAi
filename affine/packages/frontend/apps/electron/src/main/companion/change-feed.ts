export type CompanionEntityChange = {
  kind:
    | 'project'
    | 'thread'
    | 'review'
    | 'draft'
    | 'file'
    | 'run'
    | 'bot'
    | 'workflow'
    | 'audit'
    | 'quickAction';
  id: string;
  projectId?: string;
};
export type CompanionRunCompletionNotice = {
  id: string;
  runKind: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  finishedAt: number;
  projectId?: string;
  threadId?: string;
  workflowId?: string;
  fileId?: string;
};
export type CompanionRunCompletionMetadata = {
  projectId?: string;
  threadId?: string;
  workflowId?: string;
  fileId?: string;
};
type RetainedRunCompletion = CompanionRunCompletionNotice & {
  sequence: number;
};
type ChangeEntry = {
  baseRevision: number;
  revision: number;
  changes: CompanionEntityChange[];
  runRevisions: Map<string, number>;
};
type State = Record<string, unknown>;
type Snapshot = { revision: number; state: State };

function rows(state: State, key: string) {
  const value = state[key];
  return Array.isArray(value)
    ? value.filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object' && !Array.isArray(row)
      )
    : [];
}
function byId(state: State, key: string) {
  return new Map(
    rows(state, key)
      .filter(row => typeof row.id === 'string')
      .map(row => [row.id as string, row] as const)
  );
}
function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}
function add(
  changes: Map<string, CompanionEntityChange>,
  kind: CompanionEntityChange['kind'],
  id: unknown,
  projectId?: unknown
) {
  if (typeof id !== 'string' || !id) return;
  const change: CompanionEntityChange = {
    kind,
    id,
    ...(typeof projectId === 'string' && projectId ? { projectId } : {}),
  };
  changes.set(
    change.kind + '\0' + change.id + '\0' + (change.projectId ?? ''),
    change
  );
}
function folderMembership(project: Record<string, unknown>) {
  const membership = new Map<string, string>();
  if (!Array.isArray(project.exhibitFolders)) return membership;
  for (const folder of project.exhibitFolders) {
    if (!folder || typeof folder !== 'object') continue;
    const row = folder as Record<string, unknown>;
    if (typeof row.id !== 'string' || !Array.isArray(row.fileIds)) continue;
    const { fileIds: _fileIds, ...folderDetails } = row;
    const descriptor = row.id + '\0' + JSON.stringify(folderDetails);
    for (const fileId of row.fileIds)
      if (typeof fileId === 'string') membership.set(fileId, descriptor);
  }
  return membership;
}
function evidenceMarkFiles(project: Record<string, unknown>) {
  const files = new Map<string, unknown[]>();
  if (!Array.isArray(project.evidenceMarks)) return files;
  for (const mark of project.evidenceMarks) {
    if (!mark || typeof mark !== 'object') continue;
    const row = mark as Record<string, unknown>;
    if (typeof row.fileId !== 'string') continue;
    const marks = files.get(row.fileId) ?? [];
    marks.push(mark);
    files.set(row.fileId, marks);
  }
  return files;
}
function projectChanges(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  changes: Map<string, CompanionEntityChange>
) {
  const project = after ?? before;
  const id = project?.id;
  if (!project || typeof id !== 'string') return;
  if (!before || !after) {
    add(changes, 'project', id, id);
    return;
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = [...keys].filter(key => !same(before[key], after[key]));
  if (!changed.length) {
    if (!same(before.updatedAt, after.updatedAt))
      add(changes, 'project', id, id);
    return;
  }
  if (changed.includes('draft') || changed.includes('motionDraft'))
    add(changes, 'draft', id, id);
  add(changes, 'project', id, id);
  if (changed.includes('exhibitFolders')) {
    const beforeMembership = folderMembership(before);
    const afterMembership = folderMembership(after);
    for (const fileId of new Set([
      ...beforeMembership.keys(),
      ...afterMembership.keys(),
    ]))
      if (beforeMembership.get(fileId) !== afterMembership.get(fileId))
        add(changes, 'file', fileId, id);
  }
  if (changed.includes('evidenceMarks')) {
    const beforeMarks = evidenceMarkFiles(before);
    const afterMarks = evidenceMarkFiles(after);
    for (const fileId of new Set([...beforeMarks.keys(), ...afterMarks.keys()]))
      if (!same(beforeMarks.get(fileId), afterMarks.get(fileId)))
        add(changes, 'file', fileId, id);
  }
}

function quickActionChanges(
  before: State,
  after: State,
  changes: Map<string, CompanionEntityChange>
) {
  const list = (state: State) =>
    Array.isArray(state.quickActions)
      ? state.quickActions.filter(
          (row): row is string => typeof row === 'string'
        )
      : [];
  if (!same(list(before), list(after)))
    add(changes, 'quickAction', 'quickActions');
}

function collectionChanges(
  before: State,
  after: State,
  key: string,
  kind: CompanionEntityChange['kind'],
  changes: Map<string, CompanionEntityChange>
) {
  const left = byId(before, key);
  const right = byId(after, key);
  for (const [id, row] of left)
    if (!right.has(id)) add(changes, kind, id, row.projectId);
  for (const [id, row] of right) {
    const previous = left.get(id);
    if (!previous || !same(previous, row))
      add(changes, kind, id, row.projectId);
  }
}
export function diffWorkspaceStates(before: State, after: State) {
  const changes = new Map<string, CompanionEntityChange>();
  const leftProjects = byId(before, 'projects');
  const rightProjects = byId(after, 'projects');
  for (const [id, row] of leftProjects)
    if (!rightProjects.has(id)) projectChanges(row, undefined, changes);
  for (const [id, row] of rightProjects)
    projectChanges(leftProjects.get(id), row, changes);
  collectionChanges(before, after, 'threads', 'thread', changes);
  collectionChanges(before, after, 'reviews', 'review', changes);
  collectionChanges(before, after, 'files', 'file', changes);
  collectionChanges(before, after, 'bots', 'bot', changes);
  collectionChanges(before, after, 'workflows', 'workflow', changes);
  collectionChanges(before, after, 'auditLog', 'audit', changes);
  quickActionChanges(before, after, changes);
  return [...changes.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)
  );
}

/**
 * Bounded in-memory workspace-change journal. The server observes durable
 * snapshots and keeps only entity notices; after a restart or overflow the
 * feed reports truncation instead of pretending to be a complete event log.
 */
export class CompanionWorkspaceChangeFeed {
  private baseline?: { revision: number; state: State };
  private readonly entries: ChangeEntry[] = [];
  private readonly pendingRuns = new Map<number, Set<string>>();
  private readonly observedRevisions = new Set<number>();
  private readonly runCompletions: RetainedRunCompletion[] = [];
  private readonly runCursorBase = Date.now();
  private runSequence = this.runCursorBase;
  constructor(private readonly retention = 500) {}

  private rememberRevision(revision: number) {
    this.observedRevisions.add(revision);
    while (this.observedRevisions.size > this.retention + 1) {
      const oldest = this.observedRevisions.values().next().value;
      if (oldest === undefined) break;
      this.observedRevisions.delete(oldest);
    }
  }
  noteRun(runId: string, revision: number) {
    if (!runId || !Number.isSafeInteger(revision)) return;
    const entry = this.entries.find(
      row => row.baseRevision < revision && row.revision >= revision
    );
    if (entry) {
      if (
        !entry.changes.some(
          change => change.kind === 'run' && change.id === runId
        )
      ) {
        entry.changes.push({ kind: 'run', id: runId });
        entry.runRevisions.set(runId, revision);
      }
      return;
    }
    const runs = this.pendingRuns.get(revision) ?? new Set<string>();
    runs.add(runId);
    this.pendingRuns.set(revision, runs);
  }
  noteRunFinished(
    run: {
      id: string;
      kind: string;
      status: string;
      finishedAt?: number;
    },
    metadata: CompanionRunCompletionMetadata = {}
  ) {
    if (
      !run.id ||
      !['succeeded', 'failed', 'cancelled'].includes(run.status) ||
      typeof run.finishedAt !== 'number' ||
      !Number.isFinite(run.finishedAt)
    )
      return;
    if (this.runCompletions.some(row => row.id === run.id)) return;
    const sequence = ++this.runSequence;
    this.runCompletions.push({
      id: run.id,
      runKind: run.kind,
      status: run.status as CompanionRunCompletionNotice['status'],
      finishedAt: run.finishedAt,
      ...(metadata.projectId ? { projectId: metadata.projectId } : {}),
      ...(metadata.threadId ? { threadId: metadata.threadId } : {}),
      ...(metadata.workflowId ? { workflowId: metadata.workflowId } : {}),
      ...(metadata.fileId ? { fileId: metadata.fileId } : {}),
      sequence,
    });
    if (this.runCompletions.length > this.retention)
      this.runCompletions.splice(
        0,
        this.runCompletions.length - this.retention
      );
  }
  runCompletionsSince(sinceRunSequence?: number) {
    const first = this.runCompletions[0]?.sequence;
    const floor = first === undefined ? this.runCursorBase : first - 1;
    const truncated =
      sinceRunSequence !== undefined &&
      sinceRunSequence !== 0 &&
      (sinceRunSequence > this.runSequence || sinceRunSequence < floor);
    const completedRuns =
      sinceRunSequence === undefined || truncated
        ? []
        : this.runCompletions
            .filter(row => row.sequence > sinceRunSequence)
            .map(({ sequence: _sequence, ...notice }) => notice);
    return {
      completedRuns,
      runSequence: this.runSequence,
      truncated,
    };
  }
  observe(snapshot: Snapshot) {
    if (!this.baseline) {
      this.baseline = { revision: snapshot.revision, state: snapshot.state };
      this.rememberRevision(snapshot.revision);
      return;
    }
    if (snapshot.revision <= this.baseline.revision) return;
    const changes = diffWorkspaceStates(this.baseline.state, snapshot.state);
    const runRevisions = new Map<string, number>();
    for (const [runRevision, runIds] of this.pendingRuns) {
      if (runRevision > snapshot.revision) continue;
      if (runRevision > this.baseline.revision)
        for (const runId of runIds)
          if (
            !changes.some(
              change => change.kind === 'run' && change.id === runId
            )
          ) {
            changes.push({ kind: 'run', id: runId });
            runRevisions.set(runId, runRevision);
          }
      this.pendingRuns.delete(runRevision);
    }
    this.entries.push({
      baseRevision: this.baseline.revision,
      revision: snapshot.revision,
      changes,
      runRevisions,
    });
    if (this.entries.length > this.retention)
      this.entries.splice(0, this.entries.length - this.retention);
    this.baseline = { revision: snapshot.revision, state: snapshot.state };
    this.rememberRevision(snapshot.revision);
  }
  since(sinceRevision: number, currentRevision: number) {
    const relevant = this.entries.filter(
      entry => entry.revision > sinceRevision
    );
    const merged = new Map<string, CompanionEntityChange>();
    for (const entry of relevant)
      for (const change of entry.changes) {
        const runRevision =
          change.kind === 'run' ? entry.runRevisions.get(change.id) : undefined;
        if (runRevision !== undefined && runRevision <= sinceRevision) continue;
        merged.set(
          change.kind + '\0' + change.id + '\0' + (change.projectId ?? ''),
          change
        );
      }
    const floor = this.entries.length
      ? this.entries[0].baseRevision
      : (this.baseline?.revision ?? currentRevision);
    return {
      changes: [...merged.values()].sort(
        (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)
      ),
      truncated:
        !this.baseline ||
        !this.observedRevisions.has(sinceRevision) ||
        sinceRevision < floor ||
        sinceRevision > currentRevision,
    };
  }
}
