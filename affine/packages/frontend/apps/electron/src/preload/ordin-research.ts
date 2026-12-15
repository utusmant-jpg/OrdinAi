import { contextBridge, ipcRenderer } from 'electron';

import type { ResearchBridge } from '../shared/ordin-research';

if (process.isMainFrame) {
  const bridge: ResearchBridge = {
    search: (bot, query, id, allowArchiveFallback, deepRead) =>
      ipcRenderer.invoke(
        'ordin-research:search',
        bot,
        query,
        id,
        allowArchiveFallback,
        deepRead
      ),
    verify: (provider, url, id, issue) =>
      ipcRenderer.invoke('ordin-research:verify', provider, url, id, issue),
    webSearch: (query, id, scope) =>
      ipcRenderer.invoke('ordin-research:web-search', query, id, scope),
    webRead: (url, id) =>
      ipcRenderer.invoke('ordin-research:web-read', url, id),
    openWeb: url => ipcRenderer.invoke('ordin-research:web-open', url),
    cancel: id => ipcRenderer.invoke('ordin-research:cancel', id),
    open: bot => ipcRenderer.invoke('ordin-research:open', bot),
    openSource: url => ipcRenderer.invoke('ordin-research:source', url),
    clearSession: provider =>
      ipcRenderer.invoke('ordin-research:clear', provider),
    providerSessionStatus: provider =>
      ipcRenderer.invoke('ordin-research:provider-session', provider),
    recoverProviderSession: provider =>
      ipcRenderer.invoke('ordin-research:recover-provider', provider),
    finishProviderSignIn: provider =>
      ipcRenderer.invoke('ordin-research:finish-sign-in', provider),
    westlawSessionStatus: () =>
      ipcRenderer.invoke('ordin-research:westlaw-session'),
    openWestlawInBrowser: () =>
      ipcRenderer.invoke('ordin-research:westlaw-default-browser'),
    hasLegacyWestlawLogin: () =>
      ipcRenderer.invoke('ordin-research:legacy-westlaw-login'),
    forgetLegacyWestlawLogin: () =>
      ipcRenderer.invoke('ordin-research:forget-legacy-westlaw-login'),
  };
  contextBridge.exposeInMainWorld('ordinResearch', bridge);
}
