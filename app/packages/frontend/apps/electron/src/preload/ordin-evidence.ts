import './ordin-case-brain';
import './ordin-usage';
import './ordin-recordings';

import { contextBridge, ipcRenderer } from 'electron';

import type { EvidenceBridge, QuickProgress } from '../shared/ordin-evidence';

if (process.isMainFrame) {
  const bridge: EvidenceBridge = {
    quickBegin: (id, name, size) =>
      ipcRenderer.invoke('ordin-quick:begin', id, name, size),
    quickAppend: (id, offset, bytes) =>
      ipcRenderer.invoke('ordin-quick:append', id, offset, bytes),
    quickFinish: id => ipcRenderer.invoke('ordin-quick:finish', id),
    quickAbort: id => ipcRenderer.invoke('ordin-quick:abort', id),
    quickNote: id => ipcRenderer.invoke('ordin-quick:note', id),
    quickNoteChunk: (id, offset, length) =>
      ipcRenderer.invoke('ordin-quick:note-chunk', id, offset, length),
    quickPdf: (id, page) => ipcRenderer.invoke('ordin-quick:pdf', id, page),
    quickSave: id => ipcRenderer.invoke('ordin-quick:save', id),
    onQuickProgress(listener) {
      const forward = (_: Electron.IpcRendererEvent, event: QuickProgress) =>
        listener(event);
      ipcRenderer.on('ordin-quick:progress', forward);
      return () => {
        ipcRenderer.removeListener('ordin-quick:progress', forward);
      };
    },
    getSettings: () => ipcRenderer.invoke('ordin-evidence:settings'),
    saveSettings: preferences =>
      ipcRenderer.invoke('ordin-evidence:save-settings', preferences),
    cancel: id => ipcRenderer.invoke('ordin-evidence:cancel', id),
    readAttachment: (id, name, bytes, remaining) =>
      ipcRenderer.invoke(
        'ordin-evidence:attachment',
        id,
        name,
        bytes,
        remaining
      ),
    process: request => ipcRenderer.invoke('ordin-evidence:process', request),
  };
  contextBridge.exposeInMainWorld('ordinEvidence', bridge);
}
