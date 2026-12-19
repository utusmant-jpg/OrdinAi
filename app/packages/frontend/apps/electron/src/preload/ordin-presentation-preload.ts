import { contextBridge, ipcRenderer } from 'electron';

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('ordinDiscovery', {
    pdfPage: (
      projectId: string,
      fileId: string,
      page: number,
      detail: 'low' | 'high',
      requestId?: string
    ) =>
      ipcRenderer.invoke(
        'ordin-discovery:pdf-page',
        projectId,
        fileId,
        page,
        detail,
        requestId
      ),
    verifyOriginal: (projectId: string, fileId: string) =>
      ipcRenderer.invoke('ordin-discovery:verify-original', projectId, fileId),
  });
  contextBridge.exposeInMainWorld('ordinRecordings', {
    readPreview: (lease: string) =>
      ipcRenderer.invoke('ordin-recordings:read-preview', lease),
  });
}
