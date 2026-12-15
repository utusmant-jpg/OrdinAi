import { contextBridge, ipcRenderer } from 'electron';

import type { WorkBridge } from '../shared/ordin-work';

if (process.isMainFrame) {
  const bridge: WorkBridge = {
    indexedDocument: request =>
      ipcRenderer.invoke('ordin-work:indexed-document', request),
    create: (projectId, kind, title, display) =>
      ipcRenderer.invoke('ordin-work:create', projectId, kind, title, display),
    list: projectId => ipcRenderer.invoke('ordin-work:list', projectId),
    get: (projectId, workId) =>
      ipcRenderer.invoke('ordin-work:get', projectId, workId),
    office: request => ipcRenderer.invoke('ordin-work:office', request),
    draw: request => ipcRenderer.invoke('ordin-work:draw', request),
    drawWork: (projectId, workId, html, page) =>
      ipcRenderer.invoke('ordin-work:draw-work', projectId, workId, html, page),
    frame: request => ipcRenderer.invoke('ordin-work:frame', request),
    route: request => ipcRenderer.invoke('ordin-work:route', request),
    locate: request => ipcRenderer.invoke('ordin-work:locate', request),
    visual: request => ipcRenderer.invoke('ordin-work:visual', request),
    inspect: (projectId, workId) =>
      ipcRenderer.invoke('ordin-work:inspect', projectId, workId),
    text: (projectId, workId) =>
      ipcRenderer.invoke('ordin-work:text', projectId, workId),
    deliver: (projectId, workId, citations, check) =>
      ipcRenderer.invoke(
        'ordin-work:deliver',
        projectId,
        workId,
        citations,
        check
      ),
    editVisual: (projectId, workId, updatedAt, edit) =>
      ipcRenderer.invoke(
        'ordin-work:edit-visual',
        projectId,
        workId,
        updatedAt,
        edit
      ),
    saveAs: (projectId, workId, pdf) =>
      ipcRenderer.invoke('ordin-work:save-as', projectId, workId, pdf),
    openExternally: (projectId, workId) =>
      ipcRenderer.invoke('ordin-work:open', projectId, workId),
    remove: (projectId, workId) =>
      ipcRenderer.invoke('ordin-work:remove', projectId, workId),
  };
  contextBridge.exposeInMainWorld('ordinWork', bridge);
}
