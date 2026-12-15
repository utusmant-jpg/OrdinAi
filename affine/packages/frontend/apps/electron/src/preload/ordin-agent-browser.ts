import { contextBridge, ipcRenderer } from 'electron';

import type { AgentBrowserBridge } from '../shared/ordin-agent-browser';

if (process.isMainFrame) {
  const bridge: AgentBrowserBridge = {
    request: (scope, command) =>
      ipcRenderer.invoke('ordin-agent-browser', scope, command),
  };
  contextBridge.exposeInMainWorld('ordinAgentBrowser', bridge);
}
