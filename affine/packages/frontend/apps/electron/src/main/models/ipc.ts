import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  app,
  ipcMain,
  type IpcMainInvokeEvent,
  safeStorage,
  type WebContents,
} from 'electron';

import type { ModelBridge } from '../../shared/ordin-models';
import { systemFetch } from '../network';
import { openExternalSafely } from '../security/open-external';
import {
  configureUsage,
  flushUsage,
  onUsage,
  setPreparationLimit,
  usageSummary,
  withUsage,
} from '../usage/meter';
import { newHostId, signInWithChatGpt } from './chatgpt';
import { createModelService } from './connections';
import { signInWithOpenRouter } from './openrouter-sign-in';
import { ModelError } from './provider';

export function isModelCaller(
  event: IpcMainInvokeEvent,
  owner: WebContents | undefined
) {
  const frame = event.senderFrame;
  return (
    !!owner &&
    !owner.isDestroyed() &&
    event.sender === owner &&
    !!frame &&
    frame === owner.mainFrame &&
    frame.url.split('#')[0] === 'ordin-shell://workspace/index.html'
  );
}

/**
 * This installation's stable identity as a ChatGPT agent host. It is chosen
 * once, before the first sign-in, and is not a credential.
 */
export function chatGptHostId(userDataDirectory: string) {
  const file = path.join(userDataDirectory, 'chatgpt-host.json');
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (
      typeof saved.hostId === 'string' &&
      /^urn:uuid:[0-9a-f-]{36}$/i.test(saved.hostId)
    )
      return saved.hostId as string;
  } catch {
    // First sign-in on this computer.
  }
  const hostId = newHostId();
  writeFileSync(file, JSON.stringify({ hostId }), { mode: 0o600 });
  return hostId;
}

export function createOrdinModelService(userDataDirectory: string) {
  return createModelService(
    path.join(userDataDirectory, 'ordin-model-connections.json'),
    {
      isEncryptionAvailable: () =>
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' ||
          safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encryptString: value => safeStorage.encryptString(value),
      decryptString: value => safeStorage.decryptString(value),
    },
    systemFetch
  );
}

export function registerModelIpc(
  owner: () => WebContents | undefined,
  service = createOrdinModelService(app.getPath('userData'))
) {
  configureUsage(path.join(app.getPath('userData'), 'ordin-usage.json'));
  app.on('before-quit', flushUsage);
  // Tell the workspace a matter's spending changed, at most once a second.
  const changed = new Set<string>();
  let notify: ReturnType<typeof setTimeout> | undefined;
  onUsage(projectId => {
    changed.add(projectId);
    notify ??= setTimeout(() => {
      notify = undefined;
      const target = owner();
      for (const id of changed)
        if (target && !target.isDestroyed())
          target.send('ordin-usage:changed', id);
      changed.clear();
    }, 1000);
  });
  ipcMain.handle(
    'ordin-usage:limit',
    (event, amount: unknown) =>
      isModelCaller(event, owner()) && setPreparationLimit(amount)
  );
  ipcMain.handle('ordin-usage:summary', (event, projectId: unknown) => {
    const empty = {
      since: new Date().toISOString(),
      lines: [],
      cost: 0,
      unpriced: 0,
    };
    if (!isModelCaller(event, owner())) return empty;
    try {
      return usageSummary(
        typeof projectId === 'string' && projectId.length <= 200
          ? projectId
          : undefined
      );
    } catch {
      return empty;
    }
  });
  function handle<K extends keyof ModelBridge>(
    channel: string,
    handler: ModelBridge[K]
  ) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isModelCaller(event, owner()))
        return {
          ok: false,
          error: 'Open the Ordin workspace to use model settings.',
        };
      if (!handler)
        return { ok: false, error: 'This account setting is unavailable.' };
      return (handler as (...args: unknown[]) => unknown)(...args);
    });
  }
  handle('ordin-models:settings', service.getSettings);
  handle('ordin-models:connect', service.connect);
  handle('ordin-models:refresh', service.refresh);
  handle('ordin-models:disconnect', service.disconnect);
  handle('ordin-models:pause', service.setPaused);
  handle('ordin-models:claude-effort', service.setClaudeEffort);
  handle('ordin-models:default', service.setDefault);
  handle('ordin-models:bot-default', service.setBotModel);
  handle('ordin-models:send', ((selection, input, requestId, options) =>
    withUsage(
      {
        projectId:
          typeof options?.projectId === 'string'
            ? options.projectId
            : undefined,
        job: options?.researchBot ? 'research' : 'chat',
      },
      () => service.send(selection, input, requestId, options)
    )) as ModelBridge['send']);
  handle('ordin-models:cancel', service.cancel);
  // One sign-in at a time; a second request stops the first.
  let signIn: AbortController | undefined;
  handle('ordin-models:openrouter-sign-in', (async () => {
    signIn?.abort();
    const controller = new AbortController();
    signIn = controller;
    let key: string;
    try {
      key = await signInWithOpenRouter({
        openExternal: url => openExternalSafely(url),
        transport: systemFetch,
        signal: controller.signal,
      });
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof ModelError
            ? error.message
            : 'OpenRouter sign-in did not finish. Try again.',
      };
    } finally {
      if (signIn === controller) signIn = undefined;
    }
    return service.connect('openrouter', key);
  }) as NonNullable<ModelBridge['signInOpenRouter']>);
  handle('ordin-models:chatgpt-sign-in', (async () => {
    signIn?.abort();
    const controller = new AbortController();
    signIn = controller;
    try {
      const credential = await signInWithChatGpt({
        openExternal: url => openExternalSafely(url),
        transport: systemFetch,
        signal: controller.signal,
        hostId: chatGptHostId(app.getPath('userData')),
        saved: service.chatGptRegistration(),
      });
      return await service.connectChatGpt(credential);
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof ModelError
            ? error.message
            : 'ChatGPT sign-in did not finish. Try again.',
      };
    } finally {
      if (signIn === controller) signIn = undefined;
    }
  }) as NonNullable<ModelBridge['signInChatGpt']>);
  handle('ordin-models:cancel-sign-in', (async () => {
    const running = !!signIn;
    signIn?.abort();
    return { ok: true, value: running };
  }) as NonNullable<ModelBridge['cancelSignIn']>);
  return () => {
    signIn?.abort();
    service.cancelAll();
  };
}
