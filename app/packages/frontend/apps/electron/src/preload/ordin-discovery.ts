import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type { DiscoveryBridge } from '../shared/ordin-discovery';
if (process.isMainFrame) {
  const bridge: DiscoveryBridge = {
    onFileUpdated: listener => {
      const receive = (_event: unknown, file: Parameters<typeof listener>[0]) =>
        listener(file);
      ipcRenderer.on('ordin-discovery:file-updated', receive);
      return () =>
        ipcRenderer.removeListener('ordin-discovery:file-updated', receive);
    },
    onImportProgress: listener => {
      const receive = (
        _event: unknown,
        progress: Parameters<typeof listener>[0]
      ) => listener(progress);
      ipcRenderer.on('ordin-discovery:import-progress', receive);
      return () =>
        ipcRenderer.removeListener('ordin-discovery:import-progress', receive);
    },
    reviewDocumentReading: (projectId, fileId, page, readingId, decision) =>
      ipcRenderer.invoke(
        'ordin-discovery:review-document-reading',
        projectId,
        fileId,
        page,
        readingId,
        decision
      ),
    readDocumentHistory: (projectId, fileId, page) =>
      ipcRenderer.invoke(
        'ordin-discovery:document-history',
        projectId,
        fileId,
        page
      ),
    retryPdf: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:retry-pdf', projectId, fileId),
    focus: projectId => ipcRenderer.invoke('ordin-discovery:focus', projectId),
    indexText: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:index-text', projectId, fileId),
    phoneMessages: (projectId, fileId, query) =>
      ipcRenderer.invoke(
        'ordin-discovery:phone-messages',
        projectId,
        fileId,
        query
      ),
    textPage: (projectId, fileId, target) =>
      ipcRenderer.invoke(
        'ordin-discovery:text-page',
        projectId,
        fileId,
        target
      ),
    copyTextCitation: (projectId, fileId, target) =>
      ipcRenderer.invoke(
        'ordin-discovery:copy-text-citation',
        projectId,
        fileId,
        target
      ),
    findText: (projectId, fileId, query, mode) =>
      ipcRenderer.invoke(
        'ordin-discovery:find-text',
        projectId,
        fileId,
        query,
        mode
      ),
    prepareRedactedPdf: (projectId, fileId, input) =>
      ipcRenderer.invoke(
        'ordin-discovery:prepare-redacted-pdf',
        projectId,
        fileId,
        input
      ),
    saveRedactedPdf: (projectId, fileId, previewId) =>
      ipcRenderer.invoke(
        'ordin-discovery:save-redacted-pdf',
        projectId,
        fileId,
        previewId
      ),
    listRedactedPdfs: (projectId, fileId) =>
      ipcRenderer.invoke(
        'ordin-discovery:list-redacted-pdfs',
        projectId,
        fileId
      ),
    cancelPreview: id =>
      ipcRenderer.invoke('ordin-discovery:cancel-preview', id),
    openPdf: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:open-pdf', projectId, fileId),
    pdfPage: (projectId, fileId, page, detail, requestId) =>
      ipcRenderer.invoke(
        'ordin-discovery:pdf-page',
        projectId,
        fileId,
        page,
        detail,
        requestId
      ),
    saveOriginal: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:save-original', projectId, fileId),
    exportHearing: (projectId, items, requestId) =>
      ipcRenderer.invoke(
        'ordin-discovery:export-hearing',
        projectId,
        items,
        requestId
      ),
    exportTeamPacket: request =>
      ipcRenderer.invoke('ordin-discovery:export-team-packet', request),
    deleteProject: projectId =>
      ipcRenderer.invoke('ordin-discovery:delete-project', projectId, ''),
    removeLink: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:remove-link', projectId, fileId),
    verifyOriginal: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:verify-original', projectId, fileId),
    verifyForQuery: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:verify-for-query', projectId, fileId),
    originalDigest: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:original-digest', projectId, fileId),
    saveText: (name, text) =>
      ipcRenderer.invoke('ordin-discovery:save-text', name, text),
    savePortableProject: (text, passphrase) =>
      ipcRenderer.invoke('ordin-discovery:save-portable', text, passphrase),
    preparePortableRestore: passphrase =>
      ipcRenderer.invoke('ordin-discovery:prepare-portable', passphrase),
    finishPortableRestore: (token, publish) =>
      ipcRenderer.invoke('ordin-discovery:finish-portable', token, publish),
    saveWorkspaceBackup: (name, text) =>
      ipcRenderer.invoke('ordin-discovery:save-workspace-backup', name, text),
    exportOriginalLink: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:export-link', projectId, fileId),
    restoreOriginalLink: (projectId, fileId, link) =>
      ipcRenderer.invoke(
        'ordin-discovery:restore-link',
        projectId,
        fileId,
        link
      ),
    relinkOriginal: (projectId, fileId) =>
      ipcRenderer.invoke('ordin-discovery:relink-original', projectId, fileId),
    importSelection: (projectId, files) => {
      const paths = files.map(file => webUtils.getPathForFile(file));
      if (!paths.length || paths.some(path => !path))
        return Promise.resolve({
          ok: false as const,
          error:
            'Choose the original files from your computer to keep them in this matter.',
        });
      return ipcRenderer.invoke(
        'ordin-discovery:import-selection',
        projectId,
        '',
        paths
      );
    },
    chooseFiles: (projectId, mode) =>
      ipcRenderer.invoke('ordin-discovery:choose', projectId, mode),
    list: projectId => ipcRenderer.invoke('ordin-discovery:list', projectId),
    read: (projectId, fileId, interval) =>
      interval === undefined
        ? ipcRenderer.invoke('ordin-discovery:read', projectId, fileId)
        : ipcRenderer.invoke(
            'ordin-discovery:read',
            projectId,
            fileId,
            undefined,
            undefined,
            undefined,
            interval
          ),
    readForQuery: (projectId, fileId, terms, exact, page) =>
      ipcRenderer.invoke(
        'ordin-discovery:read',
        projectId,
        fileId,
        terms,
        exact,
        page
      ),
  };
  contextBridge.exposeInMainWorld('ordinDiscovery', bridge);
}
