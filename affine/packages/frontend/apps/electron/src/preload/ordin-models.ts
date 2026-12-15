import './ordin-discovery';
import './ordin-evidence';
import './ordin-case';
import './ordin-companion';
import './ordin-companion-commands';
import './ordin-presentation';
import './ordin-workspace';
import './ordin-work';

import { contextBridge, ipcRenderer } from 'electron';

import type { ModelBridge } from '../shared/ordin-models';

if (process.isMainFrame) {
  const bridge: ModelBridge = {
    getSettings: () => ipcRenderer.invoke('ordin-models:settings'),
    connect: (provider, key) =>
      ipcRenderer.invoke('ordin-models:connect', provider, key),
    refresh: provider => ipcRenderer.invoke('ordin-models:refresh', provider),
    disconnect: provider =>
      ipcRenderer.invoke('ordin-models:disconnect', provider),
    setPaused: (provider, paused) =>
      ipcRenderer.invoke('ordin-models:pause', provider, paused),
    setClaudeEffort: effort =>
      ipcRenderer.invoke('ordin-models:claude-effort', effort),
    setDefault: selection =>
      ipcRenderer.invoke('ordin-models:default', selection),
    setBotModel: selection =>
      ipcRenderer.invoke('ordin-models:bot-default', selection),
    send: (selection, messages, requestId, options) =>
      ipcRenderer.invoke(
        'ordin-models:send',
        selection,
        messages,
        requestId,
        options
      ),
    cancel: requestId => ipcRenderer.invoke('ordin-models:cancel', requestId),
    signInOpenRouter: () =>
      ipcRenderer.invoke('ordin-models:openrouter-sign-in'),
    cancelSignIn: () => ipcRenderer.invoke('ordin-models:cancel-sign-in'),
    signInChatGpt: () => ipcRenderer.invoke('ordin-models:chatgpt-sign-in'),
  };
  contextBridge.exposeInMainWorld('ordinModels', bridge);
}
