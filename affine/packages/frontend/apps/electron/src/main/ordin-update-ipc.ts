import { app, ipcMain, net, shell, type WebContents } from 'electron';

import type { UpdateAction } from '../shared/ordin-workspace';
import { isModelCaller } from './models/ipc';
import { OrdinUpdates } from './ordin-updates';

declare const ORDIN_RELEASE_PUBLIC_KEY: string;
declare const ORDIN_DOWNLOAD_KEY: string;

export function registerOrdinUpdates(owner: () => WebContents | undefined) {
  const arch = process.arch;
  const service =
    app.isPackaged &&
    process.platform === 'win32' &&
    (arch === 'arm64' || arch === 'x64') &&
    typeof ORDIN_DOWNLOAD_KEY === 'string' &&
    ORDIN_DOWNLOAD_KEY.length === 43
      ? new OrdinUpdates({
          current: app.getVersion(),
          arch,
          directory: app.getPath('downloads'),
          publicKey: ORDIN_RELEASE_PUBLIC_KEY,
          downloadKey: Buffer.from(ORDIN_DOWNLOAD_KEY, 'base64url'),
          transport: (url, options) => net.fetch(String(url), options),
          notify: status => {
            const win = owner();
            if (win && !win.isDestroyed())
              win.send('ordin-updates:status', status);
          },
          reveal: file => shell.showItemInFolder(file),
        })
      : undefined;
  ipcMain.handle('ordin-updates:action', (event, action: UpdateAction) => {
    if (
      !service ||
      !isModelCaller(event, owner()) ||
      !['status', 'check', 'download', 'cancel', 'show'].includes(action)
    )
      return null;
    return service.run(action);
  });
  if (!service) return;
  const check = () => {
    service.run('check').catch(() => console.warn('The update check failed.'));
  };
  const start = setTimeout(check, 5000);
  const interval = setInterval(check, 6 * 60 * 60 * 1000);
  app.once('before-quit', () => {
    clearTimeout(start);
    clearInterval(interval);
    service
      .run('cancel')
      .catch(() => console.warn('Update cancellation failed during shutdown.'));
  });
}
