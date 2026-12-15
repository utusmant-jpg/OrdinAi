import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import { isModelCaller } from '../models/ipc';
import {
  BackupError,
  cleanInterruptedRestores,
  exportPortableProject,
  stagePortableProject,
} from './portable-backup';
import type { DiscoveryStore } from './store';

function portableErrorMessage(error: unknown) {
  if (error instanceof BackupError) return error.message;
  // OS error strings often contain confidential paths.
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'EDQUOT':
    case 'ENOSPC':
      return 'The drive is full. Free space and try again.';
    case 'EROFS':
    case 'EACCES':
    case 'EPERM':
      return 'Access denied. Check folder permissions and try a writable local drive.';
    case 'ENOENT':
      return 'A required file or folder is missing. Reconnect the drive and check that the project and backup are available.';
    case 'EFBIG':
    case 'ENOTSUP':
    case 'EOPNOTSUPP':
      return 'This drive does not support the backup operation. Try a different local drive.';
    case 'EBUSY':
      return 'A file is in use. Close other apps using the project or backup and try again.';
    default:
      return 'The project backup could not be verified. Check the files, permissions and available space.';
  }
}

export function registerPortableBackups(
  store: DiscoveryStore,
  owner: () => WebContents | undefined
) {
  void cleanInterruptedRestores(
    path.join(app.getPath('userData'), 'discovery')
  ).catch(() => {});
  type Stage = Awaited<ReturnType<typeof stagePortableProject>>;
  let pending:
    | { token: string; stage: Stage; timer: NodeJS.Timeout }
    | undefined;
  let busy = false;
  async function guarded(
    event: IpcMainInvokeEvent,
    operation: (parent: BrowserWindow) => Promise<unknown>
  ) {
    const contents = owner();
    if (!contents || !isModelCaller(event, contents))
      return { ok: false, error: 'Open the Ordin workspace first.' };
    const parent = BrowserWindow.fromWebContents(contents);
    if (!parent || busy)
      return {
        ok: false,
        error: 'Wait for the current backup operation to finish.',
      };
    busy = true;
    try {
      return { ok: true, value: await operation(parent) };
    } catch (error) {
      return { ok: false, error: portableErrorMessage(error) };
    } finally {
      busy = false;
    }
  }
  ipcMain.handle(
    'ordin-discovery:save-portable',
    (event, text: string, passphrase: string) =>
      guarded(event, async parent => {
        const destination = await dialog.showSaveDialog(parent, {
          title: 'Save encrypted project with original exhibits',
          defaultPath: path.join(
            app.getPath('downloads'),
            'Ordin project ' +
              new Date().toISOString().slice(0, 10) +
              '.ordinproject'
          ),
          filters: [
            { name: 'Ordin encrypted project', extensions: ['ordinproject'] },
          ],
        });
        if (destination.canceled || !destination.filePath) return false;
        return exportPortableProject(
          store,
          destination.filePath,
          text,
          passphrase
        );
      })
  );
  const discard = async () => {
    if (!pending) return;
    const { stage, timer } = pending;
    pending = undefined;
    clearTimeout(timer);
    await stage.cancel();
  };
  app.once('will-quit', () => {
    void discard().catch(() => {});
  });
  ipcMain.handle(
    'ordin-discovery:prepare-portable',
    (event, passphrase: string) =>
      guarded(event, async parent => {
        await discard();
        const selected = await dialog.showOpenDialog(parent, {
          title: 'Restore encrypted project',
          properties: ['openFile'],
          filters: [
            { name: 'Ordin encrypted project', extensions: ['ordinproject'] },
          ],
        });
        if (selected.canceled || !selected.filePaths.length) return false;
        const stage = await stagePortableProject(
          store,
          selected.filePaths[0],
          passphrase
        );
        const token = randomUUID();
        const timer = setTimeout(() => {
          // Expire idle restores only. Hashing large recordings before
          // publication can exceed the timeout even on a local drive.
          if (pending?.token !== token) return;
          if (busy) {
            pending.timer.refresh();
            return;
          }
          void discard().catch(() => {});
        }, 120000);
        timer.unref();
        pending = { token, stage, timer };
        return { token, text: stage.text, report: stage.report };
      })
  );
  ipcMain.handle(
    'ordin-discovery:finish-portable',
    (event, token: string, publish: boolean | 'confirm') =>
      guarded(event, async () => {
        if (!pending || pending.token !== token)
          throw new BackupError(
            'Restore expired. Choose the project backup again.'
          );
        if (publish === true) {
          await pending.stage.publish();
          pending.timer.refresh();
          return true;
        }
        try {
          if (publish === 'confirm') await pending.stage.confirm();
          return publish === 'confirm';
        } finally {
          await discard();
        }
      })
  );
}
