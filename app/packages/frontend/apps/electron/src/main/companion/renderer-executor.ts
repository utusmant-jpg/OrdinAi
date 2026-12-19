import { randomUUID } from 'node:crypto';

import { ipcMain, type IpcMainEvent, type WebContents } from 'electron';

import {
  type CompanionCommand,
  CompanionCommandError,
  type CompanionCommandExecutionContext,
  type CompanionCommandExecutor,
  type CompanionCommandOutput,
} from './command-executor';

const executeChannel = 'ordin-companion-command:execute';
const cancelChannel = 'ordin-companion-command:cancel';
const resultChannel = 'ordin-companion-command:result';
const progressChannel = 'ordin-companion-command:progress';
const approvalChannel = 'ordin-companion-command:approval';
const approvalDecisionChannel = 'ordin-companion-command:approval-decision';
const commandTimeoutMs = 30 * 60 * 1000;

type PendingExecution = {
  contents: WebContents;
  context?: CompanionCommandExecutionContext;
  resolve: (value: CompanionCommandOutput) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
};
function unavailable() {
  return new CompanionCommandError(
    503,
    'workspace_unavailable',
    'The desktop workspace window is unavailable for this companion command.',
    true
  );
}
function mainFrameSender(event: IpcMainEvent, contents: WebContents) {
  const frame = event.senderFrame;
  return (
    event.sender === contents &&
    !!frame &&
    frame === contents.mainFrame &&
    !contents.isDestroyed()
  );
}
function validOutput(value: unknown): value is CompanionCommandOutput {
  const row = value as CompanionCommandOutput;
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isSafeInteger(row.revision) &&
    row.revision >= 0 &&
    !!row.result &&
    typeof row.result === 'object' &&
    !Array.isArray(row.result)
  );
}

export class RendererCompanionCommandExecutor implements CompanionCommandExecutor {
  private readonly pending = new Map<string, PendingExecution>();
  constructor(private readonly owner: () => WebContents | undefined) {
    ipcMain.on(
      resultChannel,
      (event, executionId: unknown, response: unknown) => {
        if (typeof executionId !== 'string') return;
        const pending = this.pending.get(executionId);
        if (!pending || !mainFrameSender(event, pending.contents)) return;
        clearTimeout(pending.timer);
        this.pending.delete(executionId);
        const row = response as Record<string, unknown>;
        if (row?.ok === true && validOutput(row.value)) {
          pending.resolve(row.value);
          return;
        }
        const status = Number(row?.status);
        const code = typeof row?.code === 'string' ? row.code : undefined;
        const message =
          typeof row?.error === 'string' && row.error
            ? row.error
            : 'The desktop workspace could not complete the companion command.';
        if (
          code &&
          Number.isSafeInteger(status) &&
          status >= 400 &&
          status <= 599
        ) {
          pending.reject(
            new CompanionCommandError(
              status,
              code,
              message,
              row.retryable === true,
              typeof row.currentRevision === 'number'
                ? row.currentRevision
                : undefined
            )
          );
        } else {
          pending.reject(new Error(message));
        }
      }
    );
    ipcMain.on(
      progressChannel,
      (event, executionId: unknown, progress: unknown) => {
        if (typeof executionId !== 'string') return;
        const pending = this.pending.get(executionId);
        if (!pending || !mainFrameSender(event, pending.contents)) return;
        Promise.resolve()
          .then(() =>
            pending.context?.progress?.(
              progress as Parameters<
                NonNullable<CompanionCommandExecutionContext['progress']>
              >[0]
            )
          )
          .catch(() => console.warn('Could not send companion progress.'));
      }
    );
    const approve = async (
      event: IpcMainEvent,
      executionId: unknown,
      payload: unknown
    ) => {
      if (typeof executionId !== 'string') return;
      const pending = this.pending.get(executionId);
      if (!pending || !mainFrameSender(event, pending.contents)) return;
      try {
        const decision = pending.context?.approval
          ? await pending.context.approval(payload)
          : 'keep-local';
        if (!pending.contents.isDestroyed())
          pending.contents.send(approvalDecisionChannel, executionId, decision);
      } catch {
        if (!pending.contents.isDestroyed())
          pending.contents.send(cancelChannel, executionId);
      }
    };
    ipcMain.on(approvalChannel, (event, id, payload) => {
      approve(event, id, payload).catch(() =>
        console.warn('The companion approval channel closed.')
      );
    });
  }
  available() {
    const contents = this.owner();
    return !!contents && !contents.isDestroyed();
  }
  execute(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    const contents = this.owner();
    if (!contents || contents.isDestroyed())
      return Promise.reject(unavailable());
    const executionId = randomUUID();
    return new Promise<CompanionCommandOutput>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(executionId);
        if (!contents.isDestroyed()) contents.send(cancelChannel, executionId);
        reject(
          new CompanionCommandError(
            503,
            'workspace_unavailable',
            'The desktop workspace did not finish the companion command in time.',
            true
          )
        );
      }, commandTimeoutMs);
      this.pending.set(executionId, {
        contents,
        context,
        resolve,
        reject,
        timer,
      });
      context?.signal?.addEventListener(
        'abort',
        () => {
          if (!contents.isDestroyed())
            contents.send(cancelChannel, executionId);
        },
        { once: true }
      );
      contents.send(executeChannel, executionId, command);
    });
  }
}
