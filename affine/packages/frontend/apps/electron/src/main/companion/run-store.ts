import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteTextDurable } from '../workspace-store';
import { CompanionCommandError } from './command-executor';

const terminalRetentionMs = 15 * 60 * 1000;
const maxRuns = 200;

export type CompanionRunStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type CompanionRunError = {
  code: string;
  message: string;
  retryable?: boolean;
};
export type CompanionRun = {
  id: string;
  kind: string;
  status: CompanionRunStatus;
  createdAt: number;
  startedAt?: number;
  updatedAt: number;
  finishedAt?: number;
  cancellable: boolean;
  progress?: {
    step: string;
    detail?: string;
    completed?: number;
    total?: number;
    partialText?: string;
    threadId?: string;
  };
  approval?: unknown;
  result?: unknown;
  error?: CompanionRunError;
  snapshot?: unknown;
};
type StoreFile = {
  version: 1;
  runs: CompanionRun[];
};
export class CompanionRunCancelled extends Error {
  constructor() {
    super('The companion run was cancelled.');
  }
}
export class CompanionRunFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false
  ) {
    super(message);
  }
}
export type CompanionRunExecutionContext = {
  id: string;
  signal: AbortSignal;
  progress(progress: CompanionRun['progress']): Promise<void>;
  approval(payload: unknown): Promise<'share' | 'keep-local'>;
};
type ActiveExecution = {
  controller: AbortController;
  activity?: Promise<void>;
  decision?: (decision: 'share' | 'keep-local') => void;
  threadId?: string;
  onFinished?: (run: CompanionRun) => void | Promise<void>;
};

function notifyRunFinished(
  callback: ((run: CompanionRun) => void | Promise<void>) | undefined,
  run: CompanionRun
) {
  if (!callback) return;
  try {
    void Promise.resolve(callback(run)).catch(error => {
      console.error('Companion run completion notice failed', error);
    });
  } catch (error) {
    console.error('Companion run completion notice failed', error);
  }
}

function terminal(status: CompanionRunStatus) {
  return (
    status === 'succeeded' || status === 'failed' || status === 'cancelled'
  );
}
function validError(value: unknown): value is CompanionRunError {
  const row = value as CompanionRunError;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.code === 'string' &&
    row.code.length <= 80 &&
    typeof row.message === 'string' &&
    row.message.length <= 2000 &&
    (row.retryable === undefined || typeof row.retryable === 'boolean')
  );
}
function validProgress(value: unknown): value is CompanionRun['progress'] {
  const row = value as NonNullable<CompanionRun['progress']>;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.step === 'string' &&
    row.step.length <= 120 &&
    (row.detail === undefined ||
      (typeof row.detail === 'string' && row.detail.length <= 500)) &&
    (row.completed === undefined || Number.isFinite(row.completed)) &&
    (row.total === undefined || Number.isFinite(row.total)) &&
    (row.partialText === undefined ||
      (typeof row.partialText === 'string' &&
        row.partialText.length <= 20000)) &&
    (row.threadId === undefined ||
      (typeof row.threadId === 'string' && row.threadId.length <= 128))
  );
}
function validRun(value: unknown): value is CompanionRun {
  const row = value as CompanionRun;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.id === 'string' &&
    row.id.length <= 128 &&
    typeof row.kind === 'string' &&
    row.kind.length <= 80 &&
    [
      'pending',
      'running',
      'waiting_approval',
      'succeeded',
      'failed',
      'cancelled',
    ].includes(String(row.status)) &&
    Number.isFinite(row.createdAt) &&
    (row.startedAt === undefined || Number.isFinite(row.startedAt)) &&
    Number.isFinite(row.updatedAt) &&
    (row.finishedAt === undefined || Number.isFinite(row.finishedAt)) &&
    typeof row.cancellable === 'boolean' &&
    (row.progress === undefined || validProgress(row.progress)) &&
    (row.error === undefined || validError(row.error))
  );
}
function publicRun(run: CompanionRun): CompanionRun {
  return JSON.parse(JSON.stringify(run)) as CompanionRun;
}
function errorShape(error: unknown): CompanionRunError {
  if (error instanceof CompanionCommandError)
    return {
      code: error.code,
      message: error.message,
      ...(error.retryable ? { retryable: true } : {}),
    };
  if (error instanceof CompanionRunFailure)
    return {
      code: error.code,
      message: error.message,
      ...(error.retryable ? { retryable: true } : {}),
    };
  return {
    code: 'server_error',
    message: 'The companion run failed.',
    retryable: true,
  };
}

export class CompanionRunStore {
  private runs = new Map<string, CompanionRun>();
  private readonly active = new Map<string, ActiveExecution>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  constructor(private readonly file: string) {}

  private write() {
    const stored: StoreFile = {
      version: 1,
      runs: [...this.runs.values()].sort((a, b) => a.createdAt - b.createdAt),
    };
    return atomicWriteTextDurable(this.file, JSON.stringify(stored));
  }
  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private prune(now = Date.now()) {
    for (const [id, run] of this.runs) {
      if (
        terminal(run.status) &&
        run.finishedAt !== undefined &&
        now - run.finishedAt > terminalRetentionMs
      )
        this.runs.delete(id);
    }
    const excess = this.runs.size - maxRuns;
    if (excess > 0) {
      const oldest = [...this.runs.values()].sort(
        (a, b) => a.createdAt - b.createdAt
      );
      for (const run of oldest.slice(0, excess)) this.runs.delete(run.id);
    }
  }
  async load() {
    if (this.loaded) return;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        this.loaded = true;
        return;
      }
      throw error;
    }
    const row = parsed as StoreFile;
    if (
      !row ||
      typeof row !== 'object' ||
      row.version !== 1 ||
      !Array.isArray(row.runs) ||
      !row.runs.every(validRun)
    )
      throw new Error('The companion run registry is damaged.');
    this.runs = new Map(row.runs.map(run => [run.id, run]));
    const now = Date.now();
    let recovered = false;
    for (const run of this.runs.values()) {
      if (!terminal(run.status)) {
        run.status = 'failed';
        run.cancellable = false;
        run.finishedAt = now;
        run.updatedAt = now;
        run.progress = undefined;
        run.approval = undefined;
        run.error = {
          code: 'server_restarted',
          message: 'The desktop restarted before this companion run finished.',
          retryable: true,
        };
        recovered = true;
      }
    }
    this.prune(now);
    this.loaded = true;
    if (recovered) await this.write();
  }
  private async save(run: CompanionRun) {
    run.updatedAt = Date.now();
    this.prune(run.updatedAt);
    await this.write();
  }
  async start(
    kind: string,
    execute: (
      context: CompanionRunExecutionContext
    ) => Promise<{ result?: unknown; snapshot?: unknown } | unknown>,
    initialProgress?: CompanionRun['progress'],
    onSucceeded?: (runId: string, result: unknown) => void | Promise<void>,
    activeMetadata?: { threadId?: string },
    onFinished?: (run: CompanionRun) => void | Promise<void>
  ) {
    await this.load();
    const now = Date.now();
    const run: CompanionRun = {
      id: randomUUID(),
      kind,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      cancellable: true,
      progress: { step: 'queued', ...initialProgress },
    };
    const controller = new AbortController();
    this.runs.set(run.id, run);
    this.active.set(run.id, {
      controller,
      ...(activeMetadata?.threadId
        ? { threadId: activeMetadata.threadId }
        : {}),
      ...(onFinished ? { onFinished } : {}),
    });
    await this.mutate(() => this.save(run));

    const finish = async (
      status: 'succeeded' | 'failed' | 'cancelled',
      outcome?: unknown,
      error?: unknown,
      snapshot?: unknown
    ) => {
      let finishedRun: CompanionRun | undefined;
      await this.mutate(async () => {
        const current = this.runs.get(run.id);
        if (!current || terminal(current.status)) return;
        current.status = status;
        current.cancellable = false;
        current.progress = undefined;
        current.approval = undefined;
        current.finishedAt = Date.now();
        if (outcome !== undefined) current.result = outcome;
        if (snapshot !== undefined) current.snapshot = snapshot;
        if (error !== undefined) current.error = errorShape(error);
        await this.save(current);
        finishedRun = publicRun(current);
        // Publish the barrier with the durable terminal state. The activity
        // writer may itself call the store, so never await it in this queue.
        const active = this.active.get(run.id);
        if (active && status === 'succeeded' && onSucceeded) {
          active.activity = Promise.resolve()
            .then(() => onSucceeded(run.id, outcome))
            .catch(error => {
              console.error('Companion run success follow-up failed', error);
            });
        }
      });
      const active = this.active.get(run.id);
      await active?.activity;
      this.active.delete(run.id);
      if (finishedRun) notifyRunFinished(active?.onFinished, finishedRun);
    };

    (async () => {
      await this.mutate(async () => {
        const current = this.runs.get(run.id);
        if (!current || terminal(current.status)) return;
        current.status = 'running';
        current.startedAt = Date.now();
        await this.save(current);
      });
      const context: CompanionRunExecutionContext = {
        id: run.id,
        signal: controller.signal,
        progress: async progress => {
          if (!validProgress(progress)) return;
          await this.mutate(async () => {
            const current = this.runs.get(run.id);
            if (!current || terminal(current.status)) return;
            if (current.status === 'waiting_approval') return;
            current.progress = progress ? { ...progress } : undefined;
            await this.save(current);
          });
        },
        approval: payload =>
          new Promise<'share' | 'keep-local'>((resolve, reject) => {
            this.mutate(async () => {
              const current = this.runs.get(run.id);
              const active = this.active.get(run.id);
              if (!current || terminal(current.status) || !active) {
                reject(new CompanionRunCancelled());
                return;
              }
              current.status = 'waiting_approval';
              current.approval = payload;
              current.progress = undefined;
              active.decision = decision => {
                active.decision = undefined;
                resolve(decision);
              };
              await this.save(current);
            }).catch(reject);
            controller.signal.addEventListener(
              'abort',
              () => reject(new CompanionRunCancelled()),
              { once: true }
            );
          }),
      };
      try {
        if (controller.signal.aborted) throw new CompanionRunCancelled();
        const outcome = await execute(context);
        if (controller.signal.aborted) throw new CompanionRunCancelled();
        const shaped =
          outcome && typeof outcome === 'object' && !Array.isArray(outcome)
            ? (outcome as { result?: unknown; snapshot?: unknown })
            : { result: outcome };
        await finish('succeeded', shaped.result, undefined, shaped.snapshot);
      } catch (error) {
        if (error instanceof CompanionRunCancelled || controller.signal.aborted)
          await finish('cancelled');
        else await finish('failed', undefined, error);
      }
    })().catch(error => {
      console.error('Companion run execution failed unexpectedly', error);
    });
    return publicRun(run);
  }
  /** Non-terminal runs keyed by their thread, for thread-list activity. */
  activeByThread() {
    const result = new Map<
      string,
      {
        id: string;
        status: CompanionRunStatus;
        kind: string;
        createdAt: number;
      }
    >();
    for (const [id, active] of this.active) {
      if (typeof active.threadId !== 'string') continue;
      const run = this.runs.get(id);
      if (!run || terminal(run.status)) continue;
      result.set(active.threadId, {
        id: run.id,
        status: run.status,
        kind: run.kind,
        createdAt: run.createdAt,
      });
    }
    return result;
  }

  get(id: string) {
    return this.mutate(async () => {
      await this.load();
      const run = this.runs.get(id);
      return run ? publicRun(run) : undefined;
    });
  }
  async poll(id: string) {
    const run = await this.get(id);
    if (run?.status === 'succeeded') await this.active.get(id)?.activity;
    return run;
  }
  async cancelForThread(threadId: string) {
    await this.load();
    const ids: string[] = [];
    for (const [id, active] of this.active) {
      const run = this.runs.get(id);
      if (
        active.threadId === threadId &&
        run &&
        !terminal(run.status) &&
        run.cancellable
      )
        ids.push(id);
    }
    for (const id of ids) await this.cancel(id);
    return ids.length;
  }
  cancel(id: string) {
    const operation = this.mutate(async () => {
      await this.load();
      const run = this.runs.get(id);
      if (!run)
        return {
          run: undefined,
          finishedRun: undefined,
          onFinished: undefined,
        };
      let finishedRun: CompanionRun | undefined;
      const onFinished = this.active.get(id)?.onFinished;
      if (!terminal(run.status) && run.cancellable) {
        run.status = 'cancelled';
        run.cancellable = false;
        run.progress = undefined;
        run.approval = undefined;
        run.finishedAt = Date.now();
        await this.save(run);
        finishedRun = publicRun(run);
        this.active.get(id)?.controller.abort();
      }
      return { run: publicRun(run), finishedRun, onFinished };
    });
    return operation.then(({ run, finishedRun, onFinished }) => {
      if (finishedRun) notifyRunFinished(onFinished, finishedRun);
      return run;
    });
  }
  decide(id: string, decision: 'share' | 'keep-local') {
    return this.mutate(async () => {
      await this.load();
      const run = this.runs.get(id);
      if (!run) return { missing: true as const };
      if (run.status !== 'waiting_approval') return { conflict: true as const };
      const active = this.active.get(id);
      if (!active?.decision) return { conflict: true as const };
      run.status = 'running';
      run.approval = undefined;
      run.progress = { step: 'continuing' };
      await this.save(run);
      active.decision(decision);
      return { conflict: false as const, run: publicRun(run) };
    });
  }
}
