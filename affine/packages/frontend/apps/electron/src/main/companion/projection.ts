import { delimitedDelimiter } from '../../shared/ordin-discovery';
import { isRecordingName } from '../../shared/ordin-recordings';
import { starterPrompt } from '../../shared/ordin-starter-prompts';
import type { WorkspaceSnapshotStore } from '../workspace-store';

export type WorkspaceRecord = Record<string, unknown> & {
  id: string;
  updatedAt?: number;
};
export type CompanionWorkspaceState = {
  projects: WorkspaceRecord[];
  files: WorkspaceRecord[];
  reviews: WorkspaceRecord[];
  bots: WorkspaceRecord[];
  threads: (WorkspaceRecord & {
    title?: string;
    projectId?: string;
    botId?: string;
    messages?: Record<string, unknown>[];
  })[];
  quickActions: string[];
  workflows: WorkspaceRecord[];
  auditLog: WorkspaceRecord[];
};
export type CompanionWorkspaceSnapshot = {
  revision: number;
  writtenAt?: number;
  state: CompanionWorkspaceState;
};

function emptyState(): CompanionWorkspaceState {
  return {
    projects: [],
    files: [],
    reviews: [],
    bots: [],
    threads: [],
    quickActions: [],
    workflows: [],
    auditLog: [],
  };
}
function objectWithId(value: unknown): value is WorkspaceRecord {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { id?: unknown }).id === 'string'
  );
}
function idList(value: unknown) {
  return Array.isArray(value) ? value.filter(objectWithId) : [];
}
function parseState(serialized: string): CompanionWorkspaceState {
  const value: unknown = JSON.parse(serialized);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Workspace state is not an object.');
  const row = value as Record<string, unknown>;
  return {
    projects: idList(row.projects),
    files: idList(row.files),
    reviews: idList(row.reviews),
    bots: idList(row.bots),
    threads: idList(row.threads) as CompanionWorkspaceState['threads'],
    quickActions: Array.isArray(row.quickActions)
      ? row.quickActions.filter(item => typeof item === 'string')
      : [],
    workflows: idList(row.workflows),
    auditLog: idList(row.auditLog),
  };
}
export async function readWorkspaceSnapshot(
  store: WorkspaceSnapshotStore
): Promise<CompanionWorkspaceSnapshot> {
  const snapshot = await store.load();
  if (!snapshot) {
    return {
      revision: 0,
      writtenAt: undefined,
      state: emptyState(),
    };
  }
  return {
    revision: snapshot.revision,
    writtenAt: snapshot.writtenAt,
    state: parseState(snapshot.serialized),
  };
}
export function snapshotInfo(snapshot: CompanionWorkspaceSnapshot) {
  return {
    revision: snapshot.revision,
    ...(snapshot.writtenAt === undefined
      ? {}
      : { writtenAt: snapshot.writtenAt }),
  };
}
export function sorted<T extends { updatedAt?: unknown }>(items: T[]) {
  return [...items].sort((a, b) => {
    const first = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
    const second = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
    return second - first;
  });
}
export function page<T>(items: T[], offset: number, limit: number) {
  return {
    items: items.slice(offset, offset + limit),
    offset,
    limit,
    total: items.length,
  };
}
export function workspaceCounts(state: CompanionWorkspaceState) {
  return {
    projects: state.projects.length,
    threads: state.threads.length,
    reviews: state.reviews.length,
    files: state.files.length,
  };
}
export function projectCounts(
  state: CompanionWorkspaceState,
  projectId: string
) {
  const project = state.projects.find(row => row.id === projectId);
  const findings = Array.isArray(project?.findings) ? project.findings : [];
  const assignments = Array.isArray(project?.teamAssignments)
    ? project.teamAssignments
    : [];
  return {
    files: state.files.filter(row => row.projectId === projectId).length,
    threads: state.threads.filter(row => row.projectId === projectId).length,
    reviews: state.reviews.filter(row => row.projectId === projectId).length,
    findings: findings.length,
    teamAssignments: assignments.length,
  };
}
export function projectSummaries(state: CompanionWorkspaceState) {
  return sorted(state.projects).map(project => ({
    id: project.id,
    name: typeof project.name === 'string' ? project.name : 'Untitled matter',
    ...(typeof project.updatedAt === 'number'
      ? { updatedAt: project.updatedAt }
      : {}),
    counts: projectCounts(state, project.id),
  }));
}

const fileFields = [
  'projectId',
  'name',
  'size',
  'updatedAt',
  'sourceFormat',
  'sourceStatus',
  'passageCount',
  'originalStorage',
  'sha256',
  'bates',
  'productionPath',
  'productionId',
  'productionName',
  'receivedAt',
  'replacesFileId',
  'imageOcr',
  'imageOcrVersion',
  'pdfCoverage',
  'textIndexed',
  'coverageNotes',
] as const;
function definedFileFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>
) {
  for (const key of fileFields)
    if (source[key] !== undefined) target[key] = source[key];
}
export type CompanionProjectFile = {
  id: string;
  file: Record<string, unknown>;
  discoveryFile?: Record<string, unknown>;
};
/**
 * Merges renderer library metadata with the discovery-store rows that own the
 * original bytes. Workspace file ids are authoritative because reviews,
 * findings, evidence marks and hearing exhibits already reference them. A
 * digest or exact name/size match maps those public ids back to import-time
 * discovery UUIDs without exposing local paths or changing stored state.
 */
export function projectFileInventory(
  state: CompanionWorkspaceState,
  projectId: string,
  discoveryFiles: Record<string, unknown>[]
): CompanionProjectFile[] {
  const remaining = new Map(
    discoveryFiles
      .filter(file => typeof file.id === 'string')
      .map(file => [file.id as string, file] as const)
  );
  const items: CompanionProjectFile[] = [];
  const workspaceFiles = state.files.filter(
    file => file.projectId === projectId
  );
  const digestOf = (file: Record<string, unknown>) =>
    typeof file.sha256 === 'string' ? file.sha256.toLowerCase() : undefined;
  const uniqueMatch = (matches: Record<string, unknown>[]) =>
    matches.length === 1 ? matches[0] : undefined;
  for (const workspaceFile of workspaceFiles) {
    let discovery = remaining.get(workspaceFile.id);
    if (!discovery) {
      const digest = digestOf(workspaceFile);
      if (digest)
        discovery = uniqueMatch(
          [...remaining.values()].filter(
            candidate => digestOf(candidate) === digest
          )
        );
    }
    if (!discovery)
      discovery = uniqueMatch(
        [...remaining.values()].filter(
          candidate =>
            candidate.name === workspaceFile.name &&
            candidate.size === workspaceFile.size
        )
      );
    if (discovery) remaining.delete(discovery.id as string);
    const file: Record<string, unknown> = { id: workspaceFile.id };
    if (discovery) definedFileFields(file, discovery);
    definedFileFields(file, workspaceFile);
    file.id = workspaceFile.id;
    file.projectId = projectId;
    items.push({
      id: workspaceFile.id,
      file,
      ...(discovery ? { discoveryFile: discovery } : {}),
    });
  }
  for (const discovery of remaining.values()) {
    const file: Record<string, unknown> = { id: discovery.id };
    definedFileFields(file, discovery);
    file.id = discovery.id;
    file.projectId = projectId;
    items.push({
      id: discovery.id as string,
      file,
      discoveryFile: discovery,
    });
  }
  return items.sort((a, b) => {
    const first = typeof a.file.updatedAt === 'number' ? a.file.updatedAt : 0;
    const second = typeof b.file.updatedAt === 'number' ? b.file.updatedAt : 0;
    return second - first || a.id.localeCompare(b.id);
  });
}
function mediaFile(file: Record<string, unknown>) {
  const name = typeof file.name === 'string' ? file.name : '';
  return isRecordingName(name);
}
function recordingPreparationRows(
  project: WorkspaceRecord,
  files: Record<string, unknown>[]
) {
  const current = project.recordingPreparation;
  if (Array.isArray(current)) return current;
  if (!current || typeof current !== 'object') return [];
  const report = current as Record<string, unknown>;
  const gaps = Array.isArray(report.gaps)
    ? report.gaps.filter(
        gap => gap !== null && typeof gap === 'object' && !Array.isArray(gap)
      )
    : [];
  const gapIds = new Set(gaps.map(gap => gap.fileId));
  return files.filter(mediaFile).map(file => ({
    id: `recording-${String(file.id)}`,
    fileId: file.id,
    title: file.name,
    transcriptStatus: gapIds.has(file.id)
      ? 'partial'
      : file.textIndexed === true || file.sourceStatus === 'ready'
        ? 'indexed'
        : file.sourceStatus === 'partial'
          ? 'partial'
          : 'pending',
    ...(typeof report.updatedAt === 'number'
      ? { updatedAt: report.updatedAt }
      : {}),
  }));
}
export function projectFolderRecords(project: WorkspaceRecord) {
  return Array.isArray(project.exhibitFolders) && project.exhibitFolders.length
    ? project.exhibitFolders
    : Array.isArray(project.folders)
      ? project.folders
      : Array.isArray(project.exhibitFolders)
        ? project.exhibitFolders
        : [];
}
type CoverageBucket = { total: number; searchable: number };

function coverageSearchable(file: Record<string, unknown>) {
  return (
    file.sourceStatus === 'ready' ||
    file.sourceStatus === 'partial' ||
    file.textIndexed === true ||
    (typeof file.passageCount === 'number' && file.passageCount > 0)
  );
}

function coverageCategory(file: Record<string, unknown>) {
  if (file.sourceFormat === 'image') return 'scans';
  if (
    file.sourceFormat === 'spreadsheet' ||
    delimitedDelimiter(typeof file.name === 'string' ? file.name : '')
  )
    return 'spreadsheets';
  return 'documents';
}

/**
 * Aggregate case-coverage counts mirroring the desktop overview meters, so a
 * phone can render them without downloading every file record. Computed with
 * the same category and searchable rules as the renderer's CaseCoverage.
 */
export function coverageSummary(
  files: Record<string, unknown>[],
  preparationRows: Record<string, unknown>[]
) {
  const documents: CoverageBucket = { total: 0, searchable: 0 };
  const scans: CoverageBucket = { total: 0, searchable: 0 };
  const spreadsheets: CoverageBucket = { total: 0, searchable: 0 };
  const buckets: Record<string, CoverageBucket> = {
    documents,
    scans,
    spreadsheets,
  };
  let unreadable = 0;
  let unsearchable = 0;
  let incompletePdfs = 0;
  let recordingsTotal = 0;
  for (const file of files) {
    const name = typeof file.name === 'string' ? file.name : '';
    if (isRecordingName(name)) {
      recordingsTotal += 1;
      continue;
    }
    const bucket = buckets[coverageCategory(file)];
    bucket.total += 1;
    const pdfCoverage =
      file.pdfCoverage && typeof file.pdfCoverage === 'object'
        ? (file.pdfCoverage as Record<string, unknown>)
        : undefined;
    if (pdfCoverage) {
      const gaps = Array.isArray(pdfCoverage.gaps) ? pdfCoverage.gaps : [];
      const failedPages = Array.isArray(pdfCoverage.failedPages)
        ? pdfCoverage.failedPages
        : [];
      const pages = typeof pdfCoverage.pages === 'number' ? pdfCoverage.pages : null;
      const checked = typeof pdfCoverage.checked === 'number' ? pdfCoverage.checked : 0;
      const through = checked + failedPages.length;
      if (gaps.length || failedPages.length || (pages !== null && through < pages))
        incompletePdfs += 1;
    }
    if (coverageSearchable(file)) bucket.searchable += 1;
    else if (file.sourceStatus !== 'failed') unsearchable += 1;
    if (file.sourceStatus === 'failed' && pdfCoverage?.state !== 'indexing')
      unreadable += 1;
  }
  const recordingsPrepared = preparationRows.filter(
    row => row.transcriptStatus === 'indexed'
  ).length;
  return {
    documents,
    scans,
    spreadsheets,
    recordings: { total: recordingsTotal, prepared: recordingsPrepared },
    unreadable,
    unsearchable,
    incompletePdfs,
  };
}

/** Starter quick actions with the desktop's canonical expanded prompts. */
export function starterWorkflows(state: CompanionWorkspaceState) {
  return state.quickActions.slice(0, 100).map(name => ({
    name,
    prompt: starterPrompt(name),
  }));
}

function companionFindingSourceState(
  finding: Record<string, unknown>,
  files: Record<string, unknown>[]
) {
  if (
    finding.sourceState === 'changed' ||
    finding.sourceState === 'unavailable'
  )
    return finding.sourceState;
  const hasFile = (id: unknown) =>
    typeof id === 'string' && files.some(file => file.id === id);
  if (typeof finding.fileId === 'string' && finding.fileId)
    return finding.sourceState !== 'unlinked' &&
      hasFile(finding.fileId) &&
      (!finding.secondFileId || hasFile(finding.secondFileId))
      ? 'current'
      : 'unavailable';
  if (
    finding.sourceState === 'current' ||
    (!finding.sourceState &&
      typeof finding.locator === 'string' &&
      finding.locator.trim())
  )
    return 'unavailable';
  return 'unlinked';
}

/** Returns the project detail shape exposed to companion clients. */
export function projectDetail(
  project: WorkspaceRecord,
  files: Record<string, unknown>[] = []
) {
  const detail: WorkspaceRecord = { ...project };
  for (const key of [
    'findings',
    'productions',
    'statementPairs',
    'hearingExhibits',
    'pleaOffers',
    'clientSummaries',
    'teamAssignments',
    'savedQueries',
  ])
    detail[key] = Array.isArray(project[key]) ? project[key] : [];
  detail.findings = (detail.findings as Record<string, unknown>[]).map(
    finding => ({
      ...finding,
      sourceState: companionFindingSourceState(finding, files),
    })
  );
  const sourceFolders = projectFolderRecords(project);
  const folders = sourceFolders.filter(objectWithId).map(folder => {
    const fileIds = Array.isArray(folder.fileIds)
      ? folder.fileIds.filter(id => typeof id === 'string')
      : [];
    return {
      ...folder,
      fileIds,
      fileCount: fileIds.length,
    };
  });
  delete detail.exhibitFolders;
  detail.folders = folders;
  const rows = recordingPreparationRows(project, files);
  detail.recordingPreparation = rows;
  detail.coverage = coverageSummary(files, rows);
  return detail;
}

export function findProject(state: CompanionWorkspaceState, projectId: string) {
  return state.projects.find(row => row.id === projectId);
}
function messagePreview(thread: WorkspaceRecord) {
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  const last = messages[messages.length - 1] as
    | Record<string, unknown>
    | undefined;
  const text = typeof last?.text === 'string' ? last.text : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}
export function threadSummaries(
  state: CompanionWorkspaceState,
  projectId?: string
) {
  return sorted(
    state.threads.filter(thread =>
      projectId ? thread.projectId === projectId : true
    )
  ).map(thread => {
    const messages = Array.isArray(thread.messages) ? thread.messages : [];
    return {
      id: thread.id,
      title:
        typeof thread.title === 'string' && thread.title.trim()
          ? thread.title
          : 'Untitled conversation',
      projectId:
        typeof thread.projectId === 'string' ? thread.projectId : null,
      ...(typeof thread.botId === 'string' ? { botId: thread.botId } : {}),
      ...(typeof thread.updatedAt === 'number'
        ? { updatedAt: thread.updatedAt }
        : {}),
      messageCount: messages.length,
      lastMessagePreview: messagePreview(thread),
    };
  });
}
export function findThread(state: CompanionWorkspaceState, threadId: string) {
  return state.threads.find(row => row.id === threadId);
}
export function projectReviews(
  state: CompanionWorkspaceState,
  projectId: string
) {
  return sorted(state.reviews.filter(row => row.projectId === projectId));
}
export function findReview(state: CompanionWorkspaceState, reviewId: string) {
  return state.reviews.find(row => row.id === reviewId);
}
export function workflowSummaries(state: CompanionWorkspaceState) {
  return sorted(state.workflows).map(row => ({
    id: row.id,
    name: typeof row.name === 'string' ? row.name : 'Untitled workflow',
    ...(typeof row.prompt === 'string' ? { prompt: row.prompt } : {}),
    ...(typeof row.updatedAt === 'number' ? { updatedAt: row.updatedAt } : {}),
  }));
}
export function workspaceSummary(state: CompanionWorkspaceState) {
  return {
    counts: workspaceCounts(state),
    quickActions: state.quickActions.slice(0, 100),
    starters: starterWorkflows(state),
    workflows: workflowSummaries(state).map(
      ({ prompt: _prompt, ...row }) => row
    ),
    bots: state.bots.map(row => ({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : 'Research bot',
      ...(typeof row.provider === 'string' ? { provider: row.provider } : {}),
      ...(typeof row.jurisdiction === 'string'
        ? { jurisdiction: row.jurisdiction }
        : {}),
      ...(typeof row.instructions === 'string'
        ? { instructions: row.instructions }
        : {}),
    })),
  };
}
