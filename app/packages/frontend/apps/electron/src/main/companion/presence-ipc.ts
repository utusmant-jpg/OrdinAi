import { ipcMain, type WebContents } from 'electron';

import { isModelCaller } from '../models/ipc';
import type { OrdinCompanionService } from './service';

/** Registers phone presence/pause IPC separately from companion network routing. */
export function registerCompanionPresenceIpc(
  service: OrdinCompanionService,
  owner: () => WebContents | undefined
) {
  const unauthorized = {
    ok: false as const,
    error: 'Open the Ordin workspace to manage phone access.',
  };
  ipcMain.handle('ordin-companion:phone-access', async event => {
    if (!isModelCaller(event, owner())) return unauthorized;
    try {
      return { ok: true, value: await service.phoneAccess() };
    } catch {
      return {
        ok: false,
        error: 'Phone access state is unavailable.',
      };
    }
  });
  ipcMain.handle(
    'ordin-companion:set-phone-access-paused',
    async (event, paused: unknown) => {
      if (!isModelCaller(event, owner())) return unauthorized;
      if (typeof paused !== 'boolean')
        return { ok: false, error: 'Choose a valid phone access state.' };
      try {
        return { ok: true, value: await service.setPhoneAccessPaused(paused) };
      } catch {
        return {
          ok: false,
          error: 'Phone access state could not be changed.',
        };
      }
    }
  );
}
