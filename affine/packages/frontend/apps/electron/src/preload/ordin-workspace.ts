import { contextBridge, ipcRenderer } from 'electron';

import type {
  UpdateBridge,
  UpdateStatus,
  WorkspaceBridge,
} from '../shared/ordin-workspace';

if (process.isMainFrame) {
  const bridge: WorkspaceBridge = {
    load: () => ipcRenderer.invoke('ordin-workspace:load'),
    save: snapshot => ipcRenderer.invoke('ordin-workspace:save', snapshot),
    setChrome: theme => ipcRenderer.invoke('ordin-workspace:chrome', theme),
  };
  contextBridge.exposeInMainWorld('ordinWorkspace', bridge);
}

if (process.isMainFrame) {
  const updates: UpdateBridge = {
    run: action => ipcRenderer.invoke('ordin-updates:action', action),
    subscribe(listener) {
      const send = (_event: Electron.IpcRendererEvent, value: UpdateStatus) =>
        listener(value);
      ipcRenderer.on('ordin-updates:status', send);
      return () => ipcRenderer.off('ordin-updates:status', send);
    },
  };
  contextBridge.exposeInMainWorld('ordinUpdates', updates);
}
