import { ipcMain, type WebContents } from 'electron';

import { isModelCaller } from '../models/ipc';
import type { OrdinCompanionService } from './service';

/** Registers phone-activity IPC separately from companion network routing. */
export function registerCompanionActivityIpc(
  service: OrdinCompanionService,
  owner: () => WebContents | undefined
) {
  ipcMain.handle('ordin-companion:list-activity', async event => {
    if (!isModelCaller(event, owner()))
      return {
        ok: false,
        error: 'Open the Ordin workspace to view phone activity.',
      };
    try {
      return { ok: true, value: await service.listActivity() };
    } catch {
      return {
        ok: false,
        error: 'Companion phone activity records are unavailable.',
      };
    }
  });
}
