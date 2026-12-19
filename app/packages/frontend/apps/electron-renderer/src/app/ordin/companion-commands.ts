import type {
  CompanionWorkspaceCommand,
  CompanionWorkspaceCommandContext,
  CompanionWorkspaceCommandResult,
} from '@affine/electron/ordin-companion-commands';
import {
  applySynchronousWorkspaceCommand,
  WorkspaceCommandError,
} from '@affine/electron/ordin-companion-workspace-commands';
import {
  isProviderId,
  type ModelSelection,
  providerName,
} from '@affine/electron/ordin-models';

import {
  type CaseSelection,
  projectSourceCounts,
} from './assistant/case-retrieval';
import {
  sendThread,
  stopThread,
  threadRequest,
} from './assistant/conversation';
import {
  findingSourceState,
  type HearingExhibit,
} from './sections/defense-record';
import {
  approvedMedia,
  approvedPage,
  presentationKind,
} from './sections/presentation-rules';
import {
  type AssistantPageProps,
  type LibraryFile,
  type Project,
  type Thread,
  type WorkspaceState,
} from './workspace-state';

type Host = {
  state(): WorkspaceState;
  revision(): number;
  update: AssistantPageProps['update'];
  updatePersisted(
    change: (previous: WorkspaceState) => WorkspaceState,
    options?: { enablePersistence?: boolean }
  ): Promise<number>;
};
type CommandOutput = CompanionWorkspaceCommandResult;

class RendererCommandError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly currentRevision?: number
  ) {
    super(message);
  }
}
function badRequest(message: string): never {
  throw new RendererCommandError(400, 'bad_request', message);
}
function conflict(revision: number): never {
  throw new RendererCommandError(
    409,
    'conflict',
    'The workspace changed after the phone loaded it. Refresh before retrying.',
    true,
    revision
  );
}
function unavailable(message: string): never {
  throw new RendererCommandError(503, 'workspace_unavailable', message, true);
}
function providerUnavailable(message: string): never {
  throw new RendererCommandError(503, 'provider_unavailable', message, true);
}
function cancelled(): never {
  throw new RendererCommandError(
    499,
    'cancelled',
    'The companion run was cancelled.'
  );
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function inputOf(command: CompanionWorkspaceCommand) {
  return object(command.input);
}
function text(value: unknown, label: string, max: number, required = true) {
  if (
    typeof value !== 'string' ||
    (required && !value.trim()) ||
    value.length > max
  )
    badRequest(`${label} must be a string of at most ${max} characters.`);
  return required ? value.trim() : value;
}
function requireBase(host: Host, command: CompanionWorkspaceCommand) {
  if (command.revisionCheckedAtAdmission === true) return;
  const revision = host.revision();
  if (command.baseRevision !== revision) conflict(revision);
}
function convertWorkspaceError(error: unknown): never {
  if (error instanceof WorkspaceCommandError)
    throw new RendererCommandError(
      error.status,
      error.code,
      error.message,
      error.retryable
    );
  throw error;
}
async function executeSynchronous(
  host: Host,
  command: CompanionWorkspaceCommand
): Promise<CommandOutput> {
  requireBase(host, command);
  let applied;
  try {
    applied = applySynchronousWorkspaceCommand(
      host.state() as unknown as Record<string, unknown>,
      command
    );
  } catch (error) {
    convertWorkspaceError(error);
  }
  const revision = await host
    .updatePersisted(() => applied.state as unknown as WorkspaceState)
    .catch(error => {
      throw new RendererCommandError(
        503,
        'workspace_unavailable',
        error instanceof Error
          ? error.message
          : 'The desktop workspace could not persist the command.',
        true
      );
    });
  return { revision, result: applied.body };
}
function findThread(state: WorkspaceState, threadId: unknown) {
  const thread = state.threads.find(item => item.id === threadId);
  if (!thread)
    throw new RendererCommandError(
      404,
      'not_found',
      'The requested conversation was not found.'
    );
  return thread;
}
function findProject(state: WorkspaceState, projectId: unknown) {
  const project = state.projects.find(item => item.id === projectId);
  if (!project)
    throw new RendererCommandError(
      404,
      'not_found',
      'The requested matter was not found.'
    );
  return project;
}
function modelSelection(value: unknown): ModelSelection | undefined {
  if (value === undefined) return undefined;
  const row = object(value);
  if (
    !isProviderId(row.provider) ||
    typeof row.model !== 'string' ||
    !row.model
  )
    badRequest('model must name a configured desktop provider and model.');
  return { provider: row.provider, model: row.model };
}
function projectCounts(files: LibraryFile[]) {
  return projectSourceCounts(files);
}
async function configuredModel(
  explicit: ModelSelection | undefined,
  thread: Thread,
  caseSearch: boolean
) {
  const bridge = window.ordinModels;
  if (!bridge) {
    if (caseSearch && !explicit)
      return { selection: undefined, bridge: undefined };
    providerUnavailable('The desktop model bridge is unavailable.');
  }
  const settings = await bridge.getSettings().catch(() => undefined);
  if (!settings?.ok)
    providerUnavailable(
      settings?.error || 'Desktop model settings are unavailable.'
    );
  const valid = (selection: ModelSelection | undefined | null) => {
    if (!selection) return undefined;
    const provider = settings.value.providers[selection.provider];
    return provider?.connected && provider.models.includes(selection.model)
      ? selection
      : undefined;
  };
  if (explicit) {
    const selection = valid(explicit);
    if (!selection)
      providerUnavailable('That model is not configured on the desktop.');
    return { selection, bridge };
  }
  return {
    selection:
      valid(thread.modelOverride) ?? valid(settings.value.defaultModel),
    bridge,
  };
}
export function approvalPayload(caseSharing: {
  coverage: unknown;
  sources: {
    sourceId: string;
    sourceName: string;
    projectId: string;
    locator: string;
    text: string;
  }[];
  destination: Record<string, unknown> | unknown;
}) {
  const destination = caseSharing.destination as Record<string, unknown>;
  let destinationLabel = 'local case review';
  const request: Record<string, unknown> = {};
  let requestTruncated = false;
  if (destination && typeof destination === 'object') {
    if ('model' in destination) {
      const model = destination.model as ModelSelection;
      destinationLabel = providerName(model.provider) + ' · ' + model.model;
      request.model = { provider: model.provider, model: model.model };
      if (destination.originalRecheck === true) request.originalRecheck = true;
      const outgoing = Array.isArray(destination.messages)
        ? (destination.messages as { role?: unknown; content?: unknown }[])
        : [];
      request.messages = outgoing.slice(0, 20).map(message => ({
        role: typeof message.role === 'string' ? message.role : 'user',
        content:
          typeof message.content === 'string'
            ? message.content.slice(0, 8000)
            : '',
      }));
      requestTruncated =
        outgoing.length > 20 ||
        outgoing.some(
          message =>
            typeof message.content === 'string' && message.content.length > 8000
        );
    } else if ('inspection' in destination) {
      const inspection = destination.inspection as {
        fileName?: string;
        mode?: string;
        start?: number;
        seconds?: number;
        page?: number;
        model?: string;
      };
      destinationLabel =
        'original inspection · ' +
        (inspection.mode ?? 'media') +
        ' · ' +
        (inspection.fileName ?? 'case exhibit');
      request.inspection = {
        ...(inspection.fileName ? { fileName: inspection.fileName } : {}),
        ...(inspection.mode ? { mode: inspection.mode } : {}),
        ...(Number.isFinite(inspection.start)
          ? { start: inspection.start }
          : {}),
        ...(Number.isFinite(inspection.seconds)
          ? { seconds: inspection.seconds }
          : {}),
        ...(Number.isFinite(inspection.page) ? { page: inspection.page } : {}),
        ...(inspection.model ? { model: inspection.model } : {}),
      };
    } else if ('research' in destination) {
      destinationLabel =
        'legal research · ' + String(destination.research ?? '');
      request.research = {
        provider: String(destination.research ?? ''),
        query: typeof destination.query === 'string' ? destination.query : '',
      };
    }
  }
  const sources = caseSharing.sources.slice(0, 12).map(source => ({
    sourceId: source.sourceId,
    sourceName: source.sourceName,
    projectId: source.projectId,
    locator: source.locator,
    text: source.text.slice(0, 2000),
  }));
  return {
    kind: 'model-case-sharing',
    destination: destinationLabel.slice(0, 300),
    coverage: caseSharing.coverage,
    sources,
    ...(Object.keys(request).length ? { request } : {}),
    truncated:
      requestTruncated ||
      caseSharing.sources.length > sources.length ||
      caseSharing.sources.some(source => source.text.length > 2000),
  };
}
async function executeChat(
  host: Host,
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext,
  options: { text?: string } = {}
): Promise<CommandOutput> {
  requireBase(host, command);
  const input = inputOf(command);
  const initialState = host.state();
  const thread = findThread(initialState, command.threadId);
  if (thread.botId) providerUnavailable('This archived chat is read-only.');
  const existing = threadRequest(thread.id);
  if (existing && 'pending' in existing)
    throw new RendererCommandError(
      409,
      'conflict',
      'This conversation already has a desktop request in progress.',
      true,
      host.revision()
    );
  const prompt = text(options.text ?? input.text, 'text', 20000);
  const caseSelection = input.caseSelection as CaseSelection | undefined;
  const project = thread.projectId
    ? initialState.projects.find(item => item.id === thread.projectId)
    : undefined;
  const projectFiles = project
    ? initialState.files.filter(file => file.projectId === project.id)
    : [];
  const caseSearch = !!(
    caseSelection?.projectId &&
    (caseSelection.wholeCase || caseSelection.fileIds.length)
  );
  const explicit = modelSelection(input.model);
  const { selection, bridge } = await configuredModel(
    explicit,
    thread,
    caseSearch
  );
  if (!selection && !caseSearch)
    providerUnavailable(
      'No configured desktop model is available for this chat.'
    );
  const writes: Promise<number>[] = [];
  let latestRevision = host.revision();
  const commandUpdate: AssistantPageProps['update'] = (
    change,
    updateOptions
  ) => {
    const write = host.updatePersisted(change, updateOptions);
    writes.push(
      write.then(revision => {
        latestRevision = Math.max(latestRevision, revision);
        return revision;
      })
    );
  };
  const beforeCount = thread.messages.length;
  const approved = new WeakSet<object>();
  const monitor = window.setInterval(() => {
    const state = threadRequest(thread.id);
    if (!state || !('pending' in state)) return;
    context.progress({
      step: 'chat',
      detail: state.activity ?? 'Working on the reply',
    });
    if (state.caseSharing && !approved.has(state.caseSharing)) {
      approved.add(state.caseSharing);
      void context
        .approval(approvalPayload(state.caseSharing))
        .then(decision => {
          if (decision === 'share') state.caseSharing?.approve();
          else state.caseSharing?.keepLocal();
        })
        .catch(() => state.caseSharing?.keepLocal());
    }
  }, 150);
  const abort = () => {
    const state = threadRequest(thread.id);
    if (state && 'pending' in state) void state.cancel().catch(() => {});
  };
  context.signal.addEventListener('abort', abort, { once: true });
  try {
    await sendThread(
      { ...thread, draft: prompt },
      selection,
      bridge,
      commandUpdate,
      {
        projectId: thread.projectId,
        ...(input.includeProjectDraft === true && project?.draft
          ? { text: project.draft }
          : {}),
        ...(caseSelection ? { caseSelection } : {}),
        ...(project
          ? {
              project,
              projectFiles,
              projectSourceCounts: projectCounts(projectFiles),
            }
          : {}),
        ...(input.omitHistory === true ? { omitHistory: true as const } : {}),
        memory: {
          lessons: initialState.lessons,
          learningOff: !!initialState.learningOff,
        },
      }
    );
  } finally {
    window.clearInterval(monitor);
    context.signal.removeEventListener('abort', abort);
  }
  if (context.signal.aborted) cancelled();
  const requestState = threadRequest(thread.id);
  if (requestState && 'error' in requestState) {
    const message = requestState.error;
    throw new RendererCommandError(502, 'provider_unavailable', message, true);
  }
  if (requestState && 'stopped' in requestState) cancelled();
  try {
    await Promise.all(writes);
  } catch (error) {
    throw new RendererCommandError(
      503,
      'workspace_unavailable',
      error instanceof Error
        ? error.message
        : 'The reply could not be persisted on the desktop.',
      true
    );
  }
  const updated = findThread(host.state(), thread.id);
  if (updated.messages.length < beforeCount + 2)
    throw new RendererCommandError(
      502,
      'provider_unavailable',
      'The desktop did not produce a committed reply for this prompt.',
      true
    );
  const user = updated.messages.at(-2);
  const assistant = updated.messages.at(-1);
  if (user?.role !== 'user' || assistant?.role !== 'assistant')
    throw new RendererCommandError(
      502,
      'provider_unavailable',
      'The desktop reply did not complete in the expected thread state.',
      true
    );
  return {
    revision: latestRevision,
    result: {
      threadId: thread.id,
      userMessageId: user.id,
      assistantMessageId: assistant.id,
      ...(assistant.researchNotice ? { notice: assistant.researchNotice } : {}),
    },
  };
}
let presentationLease: string | undefined;
async function closePresentationLease() {
  const lease = presentationLease;
  presentationLease = undefined;
  if (lease)
    await window.ordinRecordings?.closePreview?.(lease).catch(() => {});
}
async function digest(projectId: string, fileId: string) {
  const result = await window.ordinDiscovery?.originalDigest?.(
    projectId,
    fileId
  );
  if (!result?.ok || !/^[\da-f]{64}$/.test(result.value))
    throw new RendererCommandError(
      409,
      'original_unavailable',
      'The original exhibit bytes could not be verified on the desktop.',
      true
    );
  return result.value;
}
function mutateProject(
  host: Host,
  projectId: string,
  change: (project: Project) => Project
) {
  return host.updatePersisted(previous => ({
    ...previous,
    projects: previous.projects.map(project =>
      project.id === projectId ? change(project) : project
    ),
  }));
}
async function executeBinder(
  host: Host,
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext
): Promise<CommandOutput> {
  requireBase(host, command);
  const projectId = text(command.projectId, 'projectId', 128);
  const action = object(command.action);
  const type = text(action.type, 'action.type', 80);
  const state = host.state();
  const project = findProject(state, projectId);
  const files = state.files.filter(file => file.projectId === projectId);
  const now = Date.now();
  const saveExhibits = async (
    change: (previous: HearingExhibit[]) => HearingExhibit[]
  ) => {
    const revision = await mutateProject(host, projectId, current => ({
      ...current,
      hearingExhibits: change(current.hearingExhibits ?? []),
      updatedAt: now,
    }));
    return revision;
  };
  if (type === 'blank-presentation' || type === 'close-presentation') {
    context.progress({
      step: 'presentation',
      detail: 'Updating audience window',
    });
    await closePresentationLease();
    const result =
      type === 'blank-presentation'
        ? await window.ordinPresentation?.blank()
        : await window.ordinPresentation?.close();
    if (result && !result.ok)
      throw new RendererCommandError(
        503,
        'workspace_unavailable',
        result.error,
        true
      );
    return {
      revision: host.revision(),
      result: {
        project,
        presentation: {
          state: type === 'blank-presentation' ? 'blank' : 'closed',
        },
      },
    };
  }
  if (type === 'pin-hearing-exhibit' || type === 'verify-outline') {
    const sources: { fileId: string; locator: string; label: string }[] = [];
    if (type === 'pin-hearing-exhibit') {
      sources.push({
        fileId: text(action.fileId, 'fileId', 128),
        locator: text(action.locator, 'locator', 240),
        label:
          typeof action.label === 'string' && action.label.trim()
            ? action.label.trim().slice(0, 120)
            : 'Hearing exhibit',
      });
    } else {
      const originals = files.filter(file => file.sourceStatus);
      const seen = new Set<string>();
      for (const pair of project.statementPairs ?? []) {
        if (pair.assessment !== 'contradiction') continue;
        for (const findingId of [pair.priorFindingId, pair.laterFindingId]) {
          const finding = (project.findings ?? []).find(
            row => row.id === findingId
          );
          const file = files.find(row => row.id === finding?.fileId);
          if (
            !finding ||
            !file ||
            findingSourceState(finding, originals) !== 'current'
          )
            continue;
          const key = file.id + '|' + finding.locator;
          if (seen.has(key) || finding.locator.length > 240) continue;
          seen.add(key);
          sources.push({
            fileId: file.id,
            locator: finding.locator,
            label: 'Outline exhibit ' + (seen.size + 1),
          });
        }
      }
    }
    context.progress({ step: 'verifying-originals', total: sources.length });
    const additions: HearingExhibit[] = [];
    let completed = 0;
    for (const source of sources) {
      if (context.signal.aborted) cancelled();
      additions.push({
        id: source.fileId + '|' + source.locator,
        fileId: source.fileId,
        locator: source.locator,
        label: source.label,
        status: 'proposed',
        digest: await digest(projectId, source.fileId),
        pinnedAt: now,
        updatedAt: now,
      });
      completed++;
      context.progress({
        step: 'verifying-originals',
        completed,
        total: sources.length,
      });
    }
    const revision = await saveExhibits(previous => {
      // Preserve the existing order: re-verified exhibits refresh in place,
      // only genuinely new pins append. Reordering is user-meaningful, so
      // verification must not reshuffle what the user arranged.
      const byId = new Map(
        additions.map(addition => [addition.id, addition] as const)
      );
      const merged = previous.map(item => {
        const addition = byId.get(item.id);
        return addition
          ? { ...addition, status: item.status, pinnedAt: item.pinnedAt }
          : item;
      });
      const existing = new Set(previous.map(item => item.id));
      return [
        ...merged,
        ...additions.filter(addition => !existing.has(addition.id)),
      ];
    });
    return {
      revision,
      result: {
        project: findProject(host.state(), projectId),
        ...(additions.length === 1 ? { exhibitId: additions[0].id } : {}),
        pinnedExhibitIds: additions.map(item => item.id),
      },
    };
  }
  if (type === 'update-hearing-exhibit' || type === 'remove-hearing-exhibit') {
    const exhibitId = text(action.exhibitId, 'exhibitId', 500);
    const exists = (project.hearingExhibits ?? []).some(
      item => item.id === exhibitId
    );
    if (!exists)
      throw new RendererCommandError(
        404,
        'not_found',
        'The requested hearing exhibit was not found.'
      );
    if (type === 'update-hearing-exhibit') {
      if (
        action.status !== undefined &&
        !['proposed', 'offered', 'admitted'].includes(String(action.status))
      )
        badRequest('status must be proposed, offered, or admitted.');
      if (action.label !== undefined && typeof action.label !== 'string')
        badRequest('label must be a string.');
    }
    const before = (project.hearingExhibits ?? []).find(
      item => item.id === exhibitId
    );
    const revision = await saveExhibits(previous =>
      type === 'remove-hearing-exhibit'
        ? previous.filter(item => item.id !== exhibitId)
        : previous.map(item =>
            item.id === exhibitId
              ? {
                  ...item,
                  ...(typeof action.label === 'string' && action.label.trim()
                    ? { label: action.label.trim().slice(0, 120) }
                    : {}),
                  ...(action.status !== undefined
                    ? { status: action.status as HearingExhibit['status'] }
                    : {}),
                  updatedAt: now,
                }
              : item
          )
    );
    if (
      before &&
      (type === 'remove-hearing-exhibit' ||
        (action.status !== undefined && action.status !== 'admitted'))
    ) {
      await closePresentationLease();
      await window.ordinPresentation
        ?.blank({
          projectId,
          fileId: before.fileId,
          locator: before.locator,
        })
        .catch(() => {});
    }
    return {
      revision,
      result: { project: findProject(host.state(), projectId) },
    };
  }
  if (type === 'reorder-hearing-exhibits') {
    if (!Array.isArray(action.exhibitIds) || action.exhibitIds.length > 500)
      badRequest('exhibitIds must be at most 500 ids.');
    const current = project.hearingExhibits ?? [];
    const ids = action.exhibitIds.map(id => text(id, 'exhibitIds[]', 500));
    const currentIds = current.map(item => item.id);
    const sameSet =
      ids.length === currentIds.length &&
      new Set(ids).size === ids.length &&
      ids.every(id => currentIds.includes(id));
    if (!sameSet)
      badRequest(
        'exhibitIds must be exactly the current exhibits in a new order.'
      );
    const revision = await saveExhibits(previous => {
      const byId = new Map(previous.map(item => [item.id, item] as const));
      return ids
        .map(id => byId.get(id))
        .filter((item): item is HearingExhibit => item !== undefined);
    });
    return {
      revision,
      result: { project: findProject(host.state(), projectId) },
    };
  }
  if (type !== 'present-hearing-exhibit')
    badRequest('Unsupported binder action.');
  const exhibitId = text(action.exhibitId, 'exhibitId', 500);
  const exhibit = (project.hearingExhibits ?? []).find(
    item => item.id === exhibitId
  );
  const file = exhibit
    ? files.find(item => item.id === exhibit.fileId)
    : undefined;
  if (!exhibit || !file)
    throw new RendererCommandError(
      404,
      'not_found',
      'The requested hearing exhibit was not found.'
    );
  if (exhibit.status !== 'admitted') {
    await window.ordinPresentation?.blank().catch(() => {});
    throw new RendererCommandError(
      409,
      'presentation_blocked',
      'The exhibit is not admitted for public presentation.'
    );
  }
  context.progress({ step: 'verifying-original', detail: file.name });
  if ((await digest(projectId, exhibit.fileId)) !== exhibit.digest)
    throw new RendererCommandError(
      409,
      'original_changed',
      'The exhibit no longer matches the verified original bytes.'
    );
  const kind = presentationKind(file.name);
  const request: {
    projectId: string;
    fileId: string;
    locator: string;
    kind: 'pdf' | 'audio' | 'video' | undefined;
    pdfPages?: number;
    lease?: string;
  } = {
    projectId,
    fileId: exhibit.fileId,
    locator: exhibit.locator,
    kind,
    pdfPages: file.pdfCoverage?.pages ?? undefined,
  };
  if (kind === 'pdf') {
    const page = approvedPage(exhibit.locator);
    if (!page)
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        'The citation has no approved page for presentation.'
      );
    const previewId = crypto.randomUUID();
    const approved = await window.ordinDiscovery?.pdfPage?.(
      projectId,
      file.id,
      page,
      'low',
      previewId
    );
    void window.ordinDiscovery?.cancelPreview?.(previewId).catch(() => {});
    if (!approved?.ok || approved.value.page !== page)
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        approved?.ok
          ? 'The approved PDF page could not be selected.'
          : approved?.error || 'The approved PDF page is unavailable.'
      );
  } else if (kind === 'audio' || kind === 'video') {
    const decision = approvedMedia(exhibit.locator, kind);
    if (!decision.approval)
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        decision.error || 'The approved media interval is not presentable.'
      );
    const playback = await window.ordinRecordings?.playback?.(
      projectId,
      file.id
    );
    if (!playback?.ok)
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        playback?.error || 'Recording metadata is unavailable.'
      );
    const approval = decision.approval;
    if (
      approval.start >= playback.value.duration ||
      (approval.track !== undefined &&
        !playback.value.tracks.some(track => track.index === approval.track)) ||
      (approval.mode === 'interval' &&
        (approval.end > playback.value.duration + 0.001 ||
          approval.end - approval.start > 45))
    )
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        'The approved media interval is outside the presentation limits.'
      );
    await closePresentationLease();
    const lease = await window.ordinRecordings?.openPreview?.({
      projectId,
      fileId: file.id,
      start: approval.start,
      end: approval.mode === 'interval' ? approval.end : undefined,
      frame: approval.mode === 'frame' ? true : undefined,
      track: approval.track,
    });
    if (!lease?.ok)
      throw new RendererCommandError(
        409,
        'presentation_blocked',
        lease?.error || 'The approved presentation media could not be prepared.'
      );
    presentationLease = lease.value;
    request.lease = lease.value;
  } else {
    throw new RendererCommandError(
      409,
      'presentation_blocked',
      'The exhibit is not a PDF, audio recording, or video recording approved for bounded presentation.'
    );
  }
  const currentExhibit = (
    findProject(host.state(), projectId).hearingExhibits ?? []
  ).find(item => item.id === exhibitId);
  if (currentExhibit?.status !== 'admitted') {
    await closePresentationLease();
    await window.ordinPresentation?.blank().catch(() => {});
    throw new RendererCommandError(
      409,
      'presentation_blocked',
      'The exhibit is no longer admitted for public presentation.'
    );
  }
  context.progress({ step: 'opening-presentation', detail: file.name });
  const opened = await window.ordinPresentation?.open(request);
  if (!opened?.ok) {
    await closePresentationLease();
    throw new RendererCommandError(
      503,
      'workspace_unavailable',
      opened?.error || 'The presentation window is unavailable.',
      true
    );
  }
  return {
    revision: host.revision(),
    result: {
      project,
      presentation: { state: 'open', exhibitId, kind },
    },
  };
}
async function executeEvidence(
  host: Host,
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext
): Promise<CommandOutput> {
  if (context.signal.aborted) cancelled();
  requireBase(host, command);
  const projectId = text(command.projectId, 'projectId', 128);
  const fileId = text(command.fileId, 'fileId', 128);
  const processingFileId =
    typeof command.discoveryFileId === 'string' && command.discoveryFileId
      ? command.discoveryFileId
      : fileId;
  findProject(host.state(), projectId);
  const workspaceFile = host
    .state()
    .files.find(file => file.projectId === projectId && file.id === fileId);
  const input = inputOf(command);
  const mode = text(input.mode, 'mode', 40);
  if (!['audio', 'frame', 'image'].includes(mode))
    badRequest('mode must be audio, frame, or image.');
  const frameCount =
    mode === 'frame'
      ? typeof input.frames === 'number'
        ? input.frames
        : 1
      : 1;
  if (
    !Number.isSafeInteger(frameCount) ||
    frameCount < 1 ||
    frameCount > 15 ||
    (mode !== 'frame' && input.frames !== undefined)
  )
    badRequest(
      'frames must be an integer from 1 through 15 for frame processing.'
    );
  if (
    input.track !== undefined &&
    (typeof input.track !== 'number' ||
      !Number.isSafeInteger(input.track) ||
      input.track < 0 ||
      input.track > 1024 ||
      mode === 'image')
  )
    badRequest(
      'track must be an integer from 0 through 1024 for audio or frame processing.'
    );
  const api = window.ordinEvidence;
  if (!api)
    unavailable('The desktop evidence processing bridge is unavailable.');
  if (mode !== 'image') {
    const playback = await window.ordinRecordings?.playback?.(
      projectId,
      processingFileId
    );
    if (!playback?.ok)
      throw new RendererCommandError(
        422,
        'unprocessable_entity',
        playback?.error ||
          'Recording metadata is unavailable for this original.'
      );
    const kind = mode === 'audio' ? 'audio' : 'video';
    const tracks = playback.value.tracks.filter(track => track.kind === kind);
    const chosen =
      typeof input.track === 'number'
        ? tracks.find(track => track.index === input.track)
        : tracks[0];
    if (!chosen)
      badRequest('track must select an existing ' + kind + ' stream.');
    const start = typeof input.start === 'number' ? input.start : 0;
    const seconds = typeof input.seconds === 'number' ? input.seconds : 20;
    const last = mode === 'audio' ? start + seconds : start + frameCount - 1;
    // Track times are rounded to microseconds by ffprobe; compare with the
    // same tolerance so decimal input such as 0.3 + 1 does not miss the
    // endpoint only through binary floating-point error. A frame exactly at
    // the track end is outside the playable range. Audio does not need the
    // same end check: the processor clips a longer requested interval at the
    // track end before decoding, and a single audio run has no partial batch.
    const epsilon = 0.000001;
    if (
      start + epsilon < chosen.start ||
      (mode === 'audio'
        ? start + epsilon >= chosen.end
        : last + epsilon >= chosen.end)
    )
      badRequest('The selected interval must stay within the selected track.');
  }
  let activeRequestId: string | undefined;
  const abort = () => {
    if (activeRequestId) void api.cancel(activeRequestId).catch(() => {});
  };
  context.signal.addEventListener('abort', abort, { once: true });
  try {
    type ProcessedEvidenceFile = Extract<
      Awaited<ReturnType<typeof api.process>>,
      { ok: true }
    >['value'];
    const observations: {
      locator: string;
      text: string;
      visualRegion?: unknown;
    }[] = [];
    let latest: ProcessedEvidenceFile | undefined;
    let revision = host.revision();
    const firstStart = typeof input.start === 'number' ? input.start : 0;
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      if (context.signal.aborted) cancelled();
      context.progress({
        step: 'processing-evidence',
        detail:
          mode === 'audio'
            ? 'Transcribing the selected audio interval'
            : mode === 'frame'
              ? frameCount === 1
                ? 'Inspecting the selected video frame'
                : 'Inspecting frame ' + (frameIndex + 1) + ' of ' + frameCount
              : 'Reading the selected image',
      });
      const frameRequestId = crypto.randomUUID();
      activeRequestId = frameRequestId;
      const request: {
        projectId: string;
        fileId: string;
        mode: 'audio' | 'frame' | 'image';
        start?: number;
        seconds?: number;
        track?: number;
        requestId: string;
      } = {
        projectId,
        fileId: processingFileId,
        mode: mode as 'audio' | 'frame' | 'image',
        requestId: frameRequestId,
      };
      if (typeof input.start === 'number' || mode === 'frame')
        request.start = firstStart + frameIndex;
      if (mode === 'frame') request.seconds = 1;
      else if (typeof input.seconds === 'number')
        request.seconds = input.seconds;
      if (typeof input.track === 'number') request.track = input.track;
      let out: Awaited<ReturnType<typeof api.process>>;
      try {
        out = await api.process(request);
      } finally {
        if (activeRequestId === frameRequestId) activeRequestId = undefined;
      }
      if (context.signal.aborted) cancelled();
      if (!out.ok)
        providerUnavailable(
          'The desktop evidence processor could not process this evidence. Check the desktop model connection and original availability, then try again.'
        );
      const updated = out.value;
      latest = updated;
      observations.push(
        ...(updated.observations ?? []).map(passage => ({
          locator: passage.locator,
          text: passage.text,
          ...(passage.visualRegion
            ? { visualRegion: passage.visualRegion }
            : {}),
        }))
      );
      // Evidence processing changes the file's passages and source status, so
      // the workspace mirrors them: each revision bump is what surfaces the run
      // and the file in /v2/changes and busts the bootstrap ETag. Multi-frame
      // inspection mirrors the desktop by saving each completed frame even if a
      // later frame fails or is cancelled.
      const inserted = {
        ...(updated as Record<string, unknown>),
        id: fileId,
        projectId,
        name: workspaceFile?.name ?? updated.name,
        size: workspaceFile?.size ?? updated.size,
        passageCount: updated.passageCount,
        sourceStatus: updated.sourceStatus,
        updatedAt:
          typeof updated.updatedAt === 'number'
            ? updated.updatedAt
            : Date.now(),
      } as LibraryFile;
      revision = await host.updatePersisted(previous => {
        const exists = previous.files.some(
          existing => existing.id === fileId && existing.projectId === projectId
        );
        return {
          ...previous,
          // Discovery-only exhibits have no workspace record yet; the processed
          // file must be inserted so the change feed emits its file notice.
          files: exists
            ? previous.files.map(existing =>
                existing.id === fileId && existing.projectId === projectId
                  ? {
                      ...existing,
                      passageCount:
                        updated.passageCount ?? existing.passageCount,
                      sourceStatus:
                        updated.sourceStatus ?? existing.sourceStatus,
                      updatedAt:
                        typeof updated.updatedAt === 'number'
                          ? updated.updatedAt
                          : Date.now(),
                    }
                  : existing
              )
            : [...previous.files, inserted],
        };
      });
    }
    if (!latest) cancelled();
    const updated = latest;
    const file = {
      id: fileId,
      projectId,
      name: workspaceFile?.name ?? updated.name,
      size: workspaceFile?.size ?? updated.size,
      updatedAt: updated.updatedAt,
      sourceFormat: updated.sourceFormat,
      sourceStatus: updated.sourceStatus,
      passageCount: updated.passageCount,
    };
    return {
      revision,
      result: {
        file,
        ...(observations[0] ? { observation: observations[0] } : {}),
        observations,
        processing: {
          mode,
          ...(input.start !== undefined ? { start: input.start } : {}),
          ...(mode === 'audio' && input.seconds !== undefined
            ? { seconds: input.seconds }
            : {}),
          ...(mode === 'frame' ? { frames: frameCount } : {}),
          ...(input.track !== undefined ? { track: input.track } : {}),
        },
      },
    };
  } finally {
    context.signal.removeEventListener('abort', abort);
  }
}
async function executeWorkflow(
  host: Host,
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext
): Promise<CommandOutput> {
  requireBase(host, command);
  const input = inputOf(command);
  const workflow = host
    .state()
    .workflows?.find(item => item.id === command.workflowId);
  if (!workflow)
    throw new RendererCommandError(
      404,
      'not_found',
      'The requested workflow was not found.'
    );
  let threadId =
    typeof input.threadId === 'string' ? input.threadId : undefined;
  const shouldCreate =
    !threadId ||
    (input.createThreadIfMissing === true &&
      !host.state().threads.some(thread => thread.id === threadId));
  if (shouldCreate) {
    const projectId =
      typeof input.projectId === 'string' && input.projectId
        ? input.projectId
        : undefined;
    if (projectId) findProject(host.state(), projectId);
    if (input.botId) providerUnavailable('This archived chat is read-only.');
    const thread: Thread = {
      id: threadId ?? crypto.randomUUID(),
      title: workflow.name,
      messages: [],
      draft: '',
      attachments: [],
      ...(projectId ? { projectId } : {}),

      updatedAt: Date.now(),
    };
    await host.updatePersisted(previous => ({
      ...previous,
      threads: [thread, ...previous.threads],
    }));
    threadId = thread.id;
    context.progress({
      step: 'thread-created',
      detail: thread.id,
      threadId: thread.id,
    });
  }
  const chat = await executeChat(
    host,
    {
      type: 'chat-message',
      baseRevision: host.revision(),
      revisionCheckedAtAdmission: true,
      threadId,
      input: {
        text: workflow.prompt,
        ...(input.caseSelection ? { caseSelection: input.caseSelection } : {}),
      },
    },
    context
  );
  return {
    revision: chat.revision,
    result: { ...chat.result, workflowId: workflow.id },
  };
}
async function executeCommand(
  host: Host,
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext
): Promise<CommandOutput> {
  if (command.type === 'delete-thread') {
    requireBase(host, command);
    const thread = findThread(host.state(), command.threadId);
    const active = threadRequest(thread.id);
    if (active && 'pending' in active) stopThread(thread.id, true);
    return executeSynchronous(host, command);
  }
  if (
    [
      'create-project',
      'update-project',
      'upsert-bot',
      'delete-bot',
      'record-artifact',
      'create-thread',
      'patch-thread',
      'save-thread-prompt',
      'update-quick-actions',
      'file-action',
      'patch-review',
      'create-review',
      'create-finding',
      'create-statement-pair',
      'review-statement-pair',
      'attach-finding-authority',
      'patch-finding',
      'patch-draft',
      'plea-offer-decision',
      'record-capture-import',
      'record-packet-audit',
    ].includes(command.type)
  )
    return executeSynchronous(host, command);
  if (command.type === 'chat-message')
    return executeChat(host, command, context);
  if (command.type === 'research-run')
    providerUnavailable('Only analysis of supplied case files is available.');
  if (command.type === 'binder-action')
    return executeBinder(host, command, context);
  if (command.type === 'evidence-process')
    return executeEvidence(host, command, context);
  if (command.type === 'workflow-run')
    return executeWorkflow(host, command, context);
  unavailable(
    'This companion command is not supported by the desktop workspace.'
  );
}

export function registerCompanionCommands(host: Host) {
  const bridge = window.ordinCompanionCommands;
  if (!bridge) return () => {};
  let queue: Promise<unknown> = Promise.resolve();
  return bridge.onExecute((command, context) => {
    const operation = queue.then(() => executeCommand(host, command, context));
    queue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  });
}
