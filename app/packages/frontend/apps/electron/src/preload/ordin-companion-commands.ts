import { contextBridge, ipcRenderer } from 'electron';

import type {
  CompanionCommandBridge,
  CompanionCommandHandler,
} from '../shared/ordin-companion-commands';

const executeChannel = 'ordin-companion-command:execute';
const cancelChannel = 'ordin-companion-command:cancel';
const resultChannel = 'ordin-companion-command:result';
const progressChannel = 'ordin-companion-command:progress';
const approvalChannel = 'ordin-companion-command:approval';
const approvalDecisionChannel = 'ordin-companion-command:approval-decision';

if (process.isMainFrame) {
  let handler: CompanionCommandHandler | undefined;
  const controllers = new Map<string, AbortController>();
  const approvals = new Map<
    string,
    (decision: 'share' | 'keep-local') => void
  >();

  ipcRenderer.on(cancelChannel, (_event, executionId: unknown) => {
    if (typeof executionId === 'string') controllers.get(executionId)?.abort();
  });
  ipcRenderer.on(
    approvalDecisionChannel,
    (_event, executionId: unknown, decision: unknown) => {
      if (
        typeof executionId === 'string' &&
        (decision === 'share' || decision === 'keep-local')
      )
        approvals.get(executionId)?.(decision);
    }
  );
  const execute = async (executionId: unknown, command: unknown) => {
    if (
      typeof executionId !== 'string' ||
      !command ||
      typeof command !== 'object' ||
      !handler
    )
      return;
    const controller = new AbortController();
    controllers.set(executionId, controller);
    const abortListeners = new Map<
      EventListenerOrEventListenerObject,
      () => void
    >();
    let signalAborted = false;
    controller.signal.addEventListener(
      'abort',
      () => {
        signalAborted = true;
        const listeners = [...abortListeners.values()];
        for (const listener of listeners) listener();
        abortListeners.clear();
      },
      { once: true }
    );
    // Native AbortSignal methods do not survive Electron's context bridge.
    // This small facade keeps the renderer contract callable while the real
    // controller remains inside the preload isolated world.
    const signal = {
      get aborted() {
        return signalAborted;
      },
      addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: { once?: boolean }
      ) {
        if (type !== 'abort') return;
        const invoke = () => {
          if (options?.once) abortListeners.delete(listener);
          if (typeof listener === 'function') listener(new Event('abort'));
          else listener.handleEvent(new Event('abort'));
        };
        abortListeners.set(listener, invoke);
      },
      removeEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject
      ) {
        if (type === 'abort') abortListeners.delete(listener);
      },
    } as AbortSignal;
    const finish = (response: Record<string, unknown>) => {
      controllers.delete(executionId);
      approvals.delete(executionId);
      ipcRenderer.send(resultChannel, executionId, response);
    };
    try {
      const value = await handler(
        command as Parameters<CompanionCommandHandler>[0],
        {
          signal,
          progress: progress =>
            ipcRenderer.send(progressChannel, executionId, progress),
          approval: payload =>
            new Promise<'share' | 'keep-local'>((resolve, reject) => {
              if (controller.signal.aborted) {
                reject(new Error('The companion command was cancelled.'));
                return;
              }
              approvals.set(executionId, resolve);
              controller.signal.addEventListener(
                'abort',
                () => {
                  approvals.delete(executionId);
                  reject(new Error('The companion command was cancelled.'));
                },
                { once: true }
              );
              ipcRenderer.send(approvalChannel, executionId, payload);
            }),
        }
      );
      finish({ ok: true, value });
    } catch (error) {
      finish({
        ok: false,
        error:
          error instanceof Error && error.message
            ? error.message.slice(0, 1000)
            : 'The companion command failed.',
        ...(error && typeof error === 'object' ? error : {}),
      });
    }
  };
  ipcRenderer.on(executeChannel, (_event, id, command) => {
    execute(id, command).catch(() =>
      console.warn('The companion result channel closed.')
    );
  });

  const bridge: CompanionCommandBridge = {
    onExecute: listener => {
      handler = listener;
      return () => {
        if (handler === listener) handler = undefined;
      };
    },
  };
  contextBridge.exposeInMainWorld('ordinCompanionCommands', bridge);
}
