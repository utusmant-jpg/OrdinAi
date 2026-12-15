import { contextBridge, ipcRenderer } from 'electron';

import type { CompanionBridge } from '../shared/ordin-companion';

if (process.isMainFrame) {
  const bridge: CompanionBridge = {
    status: () => ipcRenderer.invoke('ordin-companion:status'),
    setEnabled: enabled =>
      ipcRenderer.invoke('ordin-companion:set-enabled', enabled),
    beginPairing: () => ipcRenderer.invoke('ordin-companion:begin-pairing'),
    cancelPairing: pairingId =>
      ipcRenderer.invoke('ordin-companion:cancel-pairing', pairingId),
    listDevices: () => ipcRenderer.invoke('ordin-companion:list-devices'),
    revokeDevice: deviceId =>
      ipcRenderer.invoke('ordin-companion:revoke-device', deviceId),
    listActivity: () => ipcRenderer.invoke('ordin-companion:list-activity'),
    phoneAccess: () => ipcRenderer.invoke('ordin-companion:phone-access'),
    setPhoneAccessPaused: paused =>
      ipcRenderer.invoke('ordin-companion:set-phone-access-paused', paused),
  };
  contextBridge.exposeInMainWorld('ordinCompanion', bridge);
}
