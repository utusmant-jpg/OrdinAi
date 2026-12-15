import { randomUUID } from 'node:crypto';

import type { WorkspaceSnapshotStore } from '../workspace-store';
import {
  applySynchronousWorkspaceCommand,
  WorkspaceCommandError,
} from './workspace-commands';

export type CompanionCommand = Record<string, unknown> & { type: string };
export type CompanionCommandOutput = {
  revision: number;
  result: Record<string, unknown>;
};
export type CompanionCommandExecutionContext = {
  signal?: AbortSignal;
  progress?: (progress: {
    step: string;
    detail?: string;
    completed?: number;
    total?: number;
    partialText?: string;
    threadId?: string;
  }) => Promise<void> | void;
  approval?: (payload: unknown) => Promise<'share' | 'keep-local'>;
};
export interface CompanionCommandExecutor {
  execute(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput>;
}

export class CompanionCommandError extends Error {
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
function conflict(revision: number) {
  return new CompanionCommandError(
    409,
    'conflict',
    'The workspace changed after the phone loaded it. Refresh before retrying.',
    true,
    revision
  );
}
function commandBaseRevision(command: CompanionCommand, revision: number) {
  if (command.revisionCheckedAtAdmission === true) return;
  if (
    typeof command.baseRevision !== 'number' ||
    !Number.isInteger(command.baseRevision) ||
    command.baseRevision !== revision
  )
    throw conflict(revision);
}
function convertWorkspaceError(error: unknown): never {
  if (error instanceof WorkspaceCommandError)
    throw new CompanionCommandError(
      error.status,
      error.code,
      error.message,
      error.retryable
    );
  throw error;
}

/**
 * Durable-snapshot executor used by tests and as a fallback when no renderer
 * command bridge is configured. Production wires the renderer executor so
 * edits are applied against the live authoritative workspace rather than
 * replacing newer in-memory desktop state.
 */
export class SnapshotCompanionCommandExecutor implements CompanionCommandExecutor {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(protected readonly workspace: WorkspaceSnapshotStore) {}

  protected mutate<T>(operation: () => Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  execute(command: CompanionCommand): Promise<CompanionCommandOutput> {
    return this.mutate(async () => {
      if (
        ![
          'create-project',
          'update-project',
          'upsert-bot',
          'delete-bot',
          'upsert-workflow',
          'delete-workflow',
          'record-artifact',
          'create-thread',
          'patch-thread',
          'save-thread-prompt',
          'update-quick-actions',
          'delete-thread',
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
        throw new CompanionCommandError(
          503,
          'workspace_unavailable',
          'This companion command requires the desktop workspace window.',
          true
        );
      const stored = await this.workspace.load();
      const revision = stored?.revision ?? 0;
      commandBaseRevision(command, revision);
      const state: Record<string, unknown> = stored?.serialized
        ? JSON.parse(stored.serialized)
        : {};
      let applied;
      try {
        applied = applySynchronousWorkspaceCommand(state, command);
      } catch (error) {
        convertWorkspaceError(error);
      }
      const nextRevision = revision + 1;
      await this.workspace.save({
        revision: nextRevision,
        serialized: JSON.stringify(applied.state),
      });
      return { revision: nextRevision, result: applied.body };
    });
  }
}


function cloneState(serialized: string | undefined) {
  return (serialized ? JSON.parse(serialized) : {}) as Record<string, unknown>;
}
function records(state: Record<string, unknown>, key: string) {
  return Array.isArray(state[key])
    ? (state[key] as Record<string, unknown>[])
    : [];
}
function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(
        new CompanionCommandError(
          499,
          'cancelled',
          'The companion run was cancelled.'
        )
      );
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(
        new CompanionCommandError(
          499,
          'cancelled',
          'The companion run was cancelled.'
        )
      );
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
/**
 * Deterministic executor for portable contract runs. It exercises the same
 * HTTP, revision, idempotency, run-cancellation and workspace visibility
 * paths without depending on a renderer, a model account, publisher access or
 * presentation hardware. Production desktop windows use the renderer
 * executor; this class is explicitly opt-in for tests and fixture servers.
 */
type CannedPresentationState =
  | { state: 'closed' }
  | { state: 'blank' }
  | {
      state: 'open';
      projectId: string;
      fileId: string;
      locator?: string;
      kind?: 'pdf' | 'audio' | 'video';
      exhibitId?: string;
    };

export class CannedCompanionCommandExecutor extends SnapshotCompanionCommandExecutor {
  private presentation: CannedPresentationState = { state: 'closed' };
  presentationState(): CannedPresentationState {
    return { ...this.presentation };
  }
  override execute(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    if (
      [
        'create-project',
        'update-project',
        'upsert-bot',
        'delete-bot',
        'upsert-workflow',
        'delete-workflow',
        'record-artifact',
        'create-thread',
        'patch-thread',
        'save-thread-prompt',
        'update-quick-actions',
        'delete-thread',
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
      return super.execute(command);
    return this.mutate(() => this.executeCanned(command, context));
  }
  private async loadWorkspace() {
    const stored = await this.workspace.load();
    return {
      revision: stored?.revision ?? 0,
      state: cloneState(stored?.serialized),
    };
  }
  private async saveWorkspace(
    state: Record<string, unknown>,
    revision: number
  ): Promise<number> {
    const nextRevision = revision + 1;
    await this.workspace.save({
      revision: nextRevision,
      serialized: JSON.stringify(state),
    });
    return nextRevision;
  }
  private async executeCanned(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    if (command.type === 'research-run') {
      await context?.progress?.({
        step: 'research',
        detail: 'Using canned authorities',
      });
      await delay(500, context?.signal);
      const input =
        command.input && typeof command.input === 'object'
          ? (command.input as Record<string, unknown>)
          : {};
      const query = typeof input.query === 'string' ? input.query : '';
      const provider = typeof input.provider === 'string' ? input.provider : 'courtlistener';
      const current = await this.loadWorkspace();
      return {
        revision: current.revision,
        result: {
          provider,
          query,
          summary: 'Canned contract research completed on the desktop.',
          sources: query
            ? [
                {
                  title: 'Contract fixture authority',
                  url: 'https://www.courtlistener.com/example-authority/',
                  excerpt: `Authority matching ${query.slice(0, 160)}`,
                  citation: '123 F.3d 456',
                  court: 'Contract court',
                },
              ]
            : [],
          trace: [],
        },
      };
    }
    if (command.type === 'evidence-process') {
      const current = await this.loadWorkspace();
      commandBaseRevision(command, current.revision);
      await context?.progress?.({
        step: 'processing-evidence',
        detail: 'Preparing canned observation',
      });
      await delay(400, context?.signal);
      const input =
        command.input && typeof command.input === 'object'
          ? (command.input as Record<string, unknown>)
          : {};
      const mode = typeof input.mode === 'string' ? input.mode : 'image';
      const fileId = String(command.fileId ?? '');
      const projectId = String(command.projectId ?? '');
      const file = records(current.state, 'files').find(
        row => row.id === fileId && row.projectId === projectId
      );
      if (!file)
        throw new CompanionCommandError(
          404,
          'not_found',
          'The requested file was not found in this matter.'
        );
      const frameCount =
        mode === 'frame' && typeof input.frames === 'number'
          ? Math.max(1, Math.min(15, Math.trunc(input.frames)))
          : 1;
      const start = typeof input.start === 'number' ? input.start : 0;
      const timecode = (value: number) => {
        const totalMillis = Math.round(value * 1000);
        const minutes = Math.floor(totalMillis / 60000);
        const seconds = Math.floor((totalMillis % 60000) / 1000);
        const millis = totalMillis % 1000;
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
      };
      const observations = Array.from({ length: frameCount }, (_, index) => ({
        locator:
          mode === 'audio'
            ? 'Audio 00:00.000–00:20.000'
            : mode === 'frame'
              ? `Video frame ${timecode(start + index)}`
              : 'Image',
        text: 'Canned desktop evidence observation for contract verification.',
      }));
      const observation = observations[0];
      const updatedPassageCount =
        (typeof file.passageCount === 'number' ? file.passageCount : 0) +
        observations.length;
      // Mirror the renderer: processing updates the file record in the
      // workspace, so the revision bump surfaces the run and file in
      // /v2/changes and busts the bootstrap ETag.
      const now = Date.now();
      const state = current.state;
      const allFiles = records(state, 'files');
      if (allFiles.some(row => row.id === fileId && row.projectId === projectId)) {
        state.files = allFiles.map(row =>
          row.id === fileId && row.projectId === projectId
            ? {
                ...row,
                passageCount:
                  updatedPassageCount,
                updatedAt: now,
              }
            : row
        );
      } else {
        // Discovery-only exhibits have no workspace record yet; insert one so
        // the change feed emits the file notice.
        state.files = [
          ...allFiles,
          {
            id: fileId,
            projectId,
            name: file.name,
            size: file.size,
            updatedAt: now,
            sourceFormat: file.sourceFormat,
            sourceStatus: file.sourceStatus,
            passageCount: updatedPassageCount,
          },
        ];
      }
      const revision = await this.saveWorkspace(state, current.revision);
      return {
        revision,
        result: {
          file: {
            id: file.id,
            projectId: file.projectId,
            name: file.name,
            size: file.size,
            updatedAt: file.updatedAt,
            sourceFormat: file.sourceFormat,
            sourceStatus: file.sourceStatus,
            passageCount: updatedPassageCount,
          },
          observation,
          observations,
          processing: {
            mode,
            ...(typeof input.start === 'number' ? { start: input.start } : {}),
            ...(typeof input.seconds === 'number'
              ? { seconds: input.seconds }
              : {}),
            ...(typeof input.frames === 'number' ? { frames: input.frames } : {}),
            ...(typeof input.track === 'number' ? { track: input.track } : {}),
          },
        },
      };
    }
    if (command.type === 'workflow-run') return this.executeWorkflow(command, context);
    if (command.type === 'chat-message') return this.executeChat(command, context);
    if (command.type === 'binder-action') return this.executeBinder(command, context);
    throw new CompanionCommandError(
      503,
      'workspace_unavailable',
      'This companion command requires the desktop workspace window.',
      true
    );
  }
  private async executeChat(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext,
    promptOverride?: string,
    threadOverride?: string
  ): Promise<CompanionCommandOutput> {
    const initial = await this.loadWorkspace();
    commandBaseRevision(command, initial.revision);
    await context?.progress?.({
      step: 'chat',
      detail: 'Preparing canned reply',
    });
    await delay(900, context?.signal);
    const current = await this.loadWorkspace();
    commandBaseRevision(command, current.revision);
    const state = current.state;
    const threads = records(state, 'threads');
    const threadId = String(threadOverride ?? command.threadId ?? '');
    const thread = threads.find(row => row.id === threadId);
    if (!thread)
      throw new CompanionCommandError(
        404,
        'not_found',
        'The requested conversation was not found.'
      );
    const input =
      command.input && typeof command.input === 'object'
        ? (command.input as Record<string, unknown>)
        : {};
    const text = String(promptOverride ?? input.text ?? '').trim();
    if (!text)
      throw new CompanionCommandError(400, 'bad_request', 'text is required.');
    const now = Date.now();
    const userMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    const messages = Array.isArray(thread.messages) ? [...thread.messages] : [];
    const pendingAttachments = Array.isArray(thread.attachments)
      ? thread.attachments
          .filter(
            item => item && typeof item === 'object' && !Array.isArray(item)
          )
          .map(item => ({ ...(item as Record<string, unknown>) }))
      : [];
    messages.push(
      {
        id: userMessageId,
        role: 'user',
        text,
        attachments: pendingAttachments,
        createdAt: now,
      },
      {
        id: assistantMessageId,
        role: 'assistant',
        text: 'Canned desktop reply for contract verification.',
        attachments: [],
        createdAt: now + 1,
      }
    );
    Object.assign(thread, {
      messages,
      draft: '',
      attachments: [],
      updatedAt: now + 1,
    });
    const revision = await this.saveWorkspace(state, current.revision);
    return {
      revision,
      result: {
        threadId,
        userMessageId,
        assistantMessageId,
      },
    };
  }
  private async executeWorkflow(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    const initial = await this.loadWorkspace();
    commandBaseRevision(command, initial.revision);
    const workflow = records(initial.state, 'workflows').find(
      row => row.id === command.workflowId
    );
    if (!workflow)
      throw new CompanionCommandError(
        404,
        'not_found',
        'The requested workflow was not found.'
      );
    const input =
      command.input && typeof command.input === 'object'
        ? (command.input as Record<string, unknown>)
        : {};
    let threadId = typeof input.threadId === 'string' ? input.threadId : undefined;
    let revision = initial.revision;
    const shouldCreate =
      !threadId ||
      (input.createThreadIfMissing === true &&
        !records(initial.state, 'threads').some(row => row.id === threadId));
    if (shouldCreate) {
      threadId = threadId ?? randomUUID();
      const thread: Record<string, unknown> = {
        id: threadId,
        title: typeof workflow.name === 'string' ? workflow.name : 'Workflow',
        messages: [],
        draft: '',
        attachments: [],
        updatedAt: Date.now(),
      };
      if (typeof input.projectId === 'string') thread.projectId = input.projectId;
      if (typeof input.botId === 'string') thread.botId = input.botId;
      const threads = records(initial.state, 'threads');
      initial.state.threads = [thread, ...threads];
      revision = await this.saveWorkspace(initial.state, revision);
      await context?.progress?.({
        step: 'thread-created',
        detail: threadId,
        threadId,
      });
    }
    const chat = await this.executeChat(
      {
        ...command,
        type: 'chat-message',
        baseRevision: revision,
        threadId,
        input: {
          text: typeof workflow.prompt === 'string' ? workflow.prompt : 'Run workflow',
        },
      },
      context
    );
    return {
      revision: chat.revision,
      result: { ...chat.result, workflowId: workflow.id },
    };
  }
  private async executeBinder(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    const current = await this.loadWorkspace();
    commandBaseRevision(command, current.revision);
    const state = current.state;
    const project = records(state, 'projects').find(row => row.id === command.projectId);
    if (!project)
      throw new CompanionCommandError(
        404,
        'not_found',
        'The requested matter was not found.'
      );
    const action =
      command.action && typeof command.action === 'object'
        ? (command.action as Record<string, unknown>)
        : {};
    const type = String(action.type ?? '');
    await context?.progress?.({ step: 'binder', detail: type });
    await delay(250, context?.signal);
    const now = Date.now();
    const exhibits = Array.isArray(project.hearingExhibits)
      ? [...(project.hearingExhibits as Record<string, unknown>[])]
      : [];
    const presentation = (stateValue: string, exhibitId?: string, kind?: string) => ({
      revision: current.revision,
      result: {
        project,
        presentation: {
          state: stateValue,
          ...(exhibitId ? { exhibitId } : {}),
          ...(kind ? { kind } : {}),
        },
      },
    });
    if (type === 'blank-presentation') {
      if (this.presentation.state === 'open')
        this.presentation = { ...this.presentation, state: 'blank' };
      else this.presentation = { state: 'blank' };
      return presentation('blank');
    }
    if (type === 'close-presentation') {
      this.presentation = { state: 'closed' };
      return presentation('closed');
    }
    if (type === 'pin-hearing-exhibit' || type === 'verify-outline') {
      const fileId = String(action.fileId ?? 'contract-file');
      const locator = String(action.locator ?? 'contract locator');
      const exhibitId = `${fileId}|${locator}`;
      const addition = {
        id: exhibitId,
        fileId,
        locator,
        label: typeof action.label === 'string' ? action.label : 'Hearing exhibit',
        status: 'proposed',
        digest: typeof action.digest === 'string' ? action.digest : '0'.repeat(64),
        pinnedAt: now,
        updatedAt: now,
      };
      const existingIndex = exhibits.findIndex(row => row.id === exhibitId);
      if (existingIndex < 0) exhibits.push(addition);
      else
        exhibits[existingIndex] = {
          ...addition,
          status: exhibits[existingIndex].status ?? addition.status,
          pinnedAt: exhibits[existingIndex].pinnedAt ?? addition.pinnedAt,
        };
      project.hearingExhibits = exhibits;
      project.updatedAt = now;
      const revision = await this.saveWorkspace(state, current.revision);
      return {
        revision,
        result: {
          project,
          exhibitId,
          pinnedExhibitIds: [exhibitId],
        },
      };
    }
    if (type === 'reorder-hearing-exhibits') {
      const ids = Array.isArray(action.exhibitIds)
        ? action.exhibitIds.map(id => String(id))
        : [];
      const currentIds = exhibits.map(row => row.id);
      const sameSet =
        ids.length === currentIds.length &&
        new Set(ids).size === ids.length &&
        ids.every(id => currentIds.includes(id));
      if (!sameSet)
        throw new CompanionCommandError(
          400,
          'bad_request',
          'exhibitIds must be exactly the current exhibits in a new order.'
        );
      const byId = new Map(exhibits.map(row => [row.id, row] as const));
      project.hearingExhibits = ids
        .map(id => byId.get(id))
        .filter((row): row is (typeof exhibits)[number] => row !== undefined);
      project.updatedAt = now;
      const revision = await this.saveWorkspace(state, current.revision);
      return { revision, result: { project } };
    }
    const exhibitId = String(action.exhibitId ?? '');
    const index = exhibits.findIndex(row => row.id === exhibitId);
    if (index < 0)
      throw new CompanionCommandError(
        404,
        'not_found',
        'The requested hearing exhibit was not found.'
      );
    if (type === 'remove-hearing-exhibit') {
      exhibits.splice(index, 1);
      project.hearingExhibits = exhibits;
      project.updatedAt = now;
      const revision = await this.saveWorkspace(state, current.revision);
      if (
        this.presentation.state === 'open' &&
        this.presentation.exhibitId === exhibitId
      )
        this.presentation = { ...this.presentation, state: 'blank' };
      return { revision, result: { project } };
    }
    if (type === 'update-hearing-exhibit') {
      exhibits[index] = {
        ...exhibits[index],
        ...(typeof action.label === 'string' ? { label: action.label } : {}),
        ...(typeof action.status === 'string' ? { status: action.status } : {}),
        updatedAt: now,
      };
      project.hearingExhibits = exhibits;
      project.updatedAt = now;
      const revision = await this.saveWorkspace(state, current.revision);
      if (
        typeof action.status === 'string' &&
        action.status !== 'admitted' &&
        this.presentation.state === 'open' &&
        this.presentation.exhibitId === exhibitId
      )
        this.presentation = { ...this.presentation, state: 'blank' };
      return { revision, result: { project, exhibitId } };
    }
    if (type !== 'present-hearing-exhibit')
      throw new CompanionCommandError(
        400,
        'bad_request',
        'Unsupported binder action.'
      );
    const exhibit = exhibits[index];
    if (exhibit.status !== 'admitted')
      throw new CompanionCommandError(
        409,
        'conflict',
        'The exhibit is not admitted for public presentation.'
      );
    this.presentation = {
      state: 'open',
      projectId: String(command.projectId),
      fileId: String(exhibit.fileId ?? ''),
      ...(typeof exhibit.locator === 'string'
        ? { locator: exhibit.locator }
        : {}),
      kind: 'pdf',
      exhibitId,
    };
    return presentation('open', exhibitId, 'pdf');
  }
}
