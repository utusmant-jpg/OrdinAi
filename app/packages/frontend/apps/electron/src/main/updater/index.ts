import { app, type IpcMainInvokeEvent } from 'electron';

import type { NamespaceHandlers } from '../type';
import type { UpdaterConfig } from './electron-updater';

// Keep the desktop settings IPC contract. Ordin has no signed release feed.
export const updaterHandlers = {
  currentVersion: async () => app.getVersion(),
  checkForUpdates: async (): Promise<{ version: string } | null> => null,
  downloadUpdate: async () => {},
  quitAndInstall: async () => {},
  getConfig: async (): Promise<UpdaterConfig> => ({
    autoCheckUpdate: false,
    autoDownloadUpdate: false,
  }),
  setConfig: async (
    _event: IpcMainInvokeEvent,
    _config: Partial<UpdaterConfig>
  ) => {},
} satisfies NamespaceHandlers;
