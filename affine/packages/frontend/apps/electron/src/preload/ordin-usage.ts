import { contextBridge, ipcRenderer } from 'electron';

import type { UsageBridge } from '../shared/ordin-usage';

if (process.isMainFrame) {
  const bridge: UsageBridge = {
    setPreparationLimit: amount =>
      ipcRenderer.invoke('ordin-usage:limit', amount),
    summary: projectId => ipcRenderer.invoke('ordin-usage:summary', projectId),
    onChange: listener => {
      const handler = (_event: unknown, projectId: string) =>
        listener(projectId);
      ipcRenderer.on('ordin-usage:changed', handler);
      return () => ipcRenderer.removeListener('ordin-usage:changed', handler);
    },
  };
  contextBridge.exposeInMainWorld('ordinUsage', bridge);
}
