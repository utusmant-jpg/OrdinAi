import path from 'node:path';

import { app, ipcMain, type WebContents } from 'electron';

import type { WorkspaceSnapshot } from '../shared/ordin-workspace';
import { getQuickStore } from './evidence/quick-store';
import { isModelCaller } from './models/ipc';
import {
  DamagedWorkspaceError,
  NewerWorkspaceError,
  WorkspaceSnapshotStore,
} from './workspace-store';

export function registerWorkspaceIpc(owner: () => WebContents | undefined) {
  const store = new WorkspaceSnapshotStore(
    path.join(app.getPath('userData'), 'ordin-workspace.json'),
    ids => getQuickStore().collect(ids)
  );
  ipcMain.handle('ordin-workspace:load', async event => {
    if (!isModelCaller(event, owner()))
      return { ok: false, error: 'Open the Ordin workspace to load work.' };
    try {
      return { ok: true, value: await store.load() };
    } catch (error) {
      if (
        error instanceof NewerWorkspaceError ||
        error instanceof DamagedWorkspaceError
      )
        return { ok: false, error: error.message };
      return { ok: false, error: 'The durable workspace could not be read.' };
    }
  });
  ipcMain.handle(
    'ordin-workspace:save',
    async (event, snapshot: WorkspaceSnapshot) => {
      if (!isModelCaller(event, owner()))
        return { ok: false, error: 'Open the Ordin workspace to save work.' };
      try {
        await store.save(snapshot);
        return { ok: true, value: true };
      } catch (error) {
        if (error instanceof NewerWorkspaceError)
          return { ok: false, error: error.message };
        return {
          ok: false,
          error: 'The durable workspace could not be saved.',
        };
      }
    }
  );
}
