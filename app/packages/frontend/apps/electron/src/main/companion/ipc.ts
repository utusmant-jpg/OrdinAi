import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { isModelCaller } from '../models/ipc';
import type { OrdinCompanionService } from './service';

function errorMessage(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : 'The companion server could not complete the operation.';
}
export function registerCompanionIpc(
  service: OrdinCompanionService,
  owner: () => WebContents | undefined
) {
  const allowed = (event: IpcMainInvokeEvent) => isModelCaller(event, owner());
  const unauthorized = {
    ok: false as const,
    error: 'Open the Ordin workspace to manage companion access.',
  };
  const handle = (
    channel: string,
    run: (...args: unknown[]) => Promise<unknown> | unknown,
    validate: (...args: unknown[]) => boolean = () => true
  ) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!allowed(event)) return unauthorized;
      if (!validate(...args))
        return { ok: false, error: 'Choose valid companion settings.' };
      try {
        return { ok: true, value: await run(...args) };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  };
  handle('ordin-companion:status', () => service.status());
  handle(
    'ordin-companion:set-enabled',
    enabled => service.setEnabled(enabled === true),
    enabled => typeof enabled === 'boolean'
  );
  handle('ordin-companion:begin-pairing', () => service.beginPairing());
  handle(
    'ordin-companion:cancel-pairing',
    pairingId => service.cancelPairing(String(pairingId)),
    pairingId => typeof pairingId === 'string' && pairingId.length <= 128
  );
  handle('ordin-companion:list-devices', () => service.listDevices());
  handle(
    'ordin-companion:revoke-device',
    deviceId => service.revokeDevice(String(deviceId)),
    deviceId => typeof deviceId === 'string' && deviceId.length <= 128
  );
}
