import { contextBridge, ipcRenderer } from 'electron';

import type {
  CaseBrainBridge,
  CaseBrainStatus,
} from '../shared/ordin-case-brain';
import type { FileReadingBridge } from '../shared/ordin-file-reading';

if (process.isMainFrame) {
  const bridge: CaseBrainBridge = {
    page: (projectId, request) =>
      ipcRenderer.invoke('ordin-case-brain:page', projectId, request),
    renamePerson: (projectId, id, name) =>
      ipcRenderer.invoke('ordin-case-brain:rename-person', projectId, id, name),
    review: (projectId, id, state) =>
      ipcRenderer.invoke('ordin-case-brain:review', projectId, id, state),
    get: projectId => ipcRenderer.invoke('ordin-case-brain:get', projectId),
    status: (projectId, matterName) =>
      ipcRenderer.invoke('ordin-case-brain:status', projectId, matterName),
    digest: (projectId, question) =>
      ipcRenderer.invoke('ordin-case-brain:digest', projectId, question),
    onProgress: listener => {
      const handler = (_event: unknown, status: CaseBrainStatus) =>
        listener(status);
      ipcRenderer.on('ordin-case-brain:progress', handler);
      return () =>
        ipcRenderer.removeListener('ordin-case-brain:progress', handler);
    },
  };
  contextBridge.exposeInMainWorld('ordinCaseBrain', bridge);
  const reading: FileReadingBridge = {
    estimate: (projectId, fileIds) =>
      ipcRenderer.invoke('ordin-file-reading:estimate', projectId, fileIds),
    read: (projectId, fileId, requestId) =>
      ipcRenderer.invoke(
        'ordin-file-reading:read',
        projectId,
        fileId,
        requestId
      ),
    cancel: requestId =>
      ipcRenderer.invoke('ordin-file-reading:cancel', requestId),
  };
  contextBridge.exposeInMainWorld('ordinFileReading', reading);
}
