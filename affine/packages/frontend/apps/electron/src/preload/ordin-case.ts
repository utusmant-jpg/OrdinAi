import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type { CaseBridge } from '../shared/ordin-case';
if (process.isMainFrame) {
  const bridge: CaseBridge = {
    importManifest: file =>
      ipcRenderer.invoke('ordin-case:import', webUtils.getPathForFile(file)),
  };
  contextBridge.exposeInMainWorld('ordinCase', bridge);
}
