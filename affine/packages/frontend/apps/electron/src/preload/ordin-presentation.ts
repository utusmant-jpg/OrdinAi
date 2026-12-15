import { contextBridge, ipcRenderer } from 'electron';

import type { PresentationBridge } from '../shared/ordin-presentation';

if (process.isMainFrame) {
  const bridge: PresentationBridge = {
    open: request => ipcRenderer.invoke('ordin-presentation:open', request),
    close: () => ipcRenderer.invoke('ordin-presentation:close'),
    blank: match => ipcRenderer.invoke('ordin-presentation:blank', match),
  };
  contextBridge.exposeInMainWorld('ordinPresentation', bridge);
}
