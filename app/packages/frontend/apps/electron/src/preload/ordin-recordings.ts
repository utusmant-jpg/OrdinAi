import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type {
  MatterPreparationStatus,
  RecordingBridge,
  RecordingToolsBridge,
} from '../shared/ordin-recordings';
if (process.isMainFrame) {
  const bridge: RecordingBridge = {
    matchSounds: (p, id, peer, request) =>
      ipcRenderer.invoke('ordin-recordings:match-sounds', p, id, peer, request),
    stopMatching: request =>
      ipcRenderer.invoke('ordin-recordings:stop-matching', request),
    exportClip: request =>
      ipcRenderer.invoke('ordin-recordings:export-clip', request),
    playback: (p, id) => ipcRenderer.invoke('ordin-recordings:playback', p, id),
    caseMemory: p => ipcRenderer.invoke('ordin-recordings:case-memory', p),
    remember: (p, findings) =>
      ipcRenderer.invoke('ordin-recordings:remember', p, findings),
    rememberResearch: (p, authorities) =>
      ipcRenderer.invoke('ordin-recordings:remember-research', p, authorities),
    openPreview: request =>
      ipcRenderer.invoke('ordin-recordings:open-preview', request),
    closePreview: lease =>
      ipcRenderer.invoke('ordin-recordings:close-preview', lease),
    readPreview: lease =>
      ipcRenderer.invoke('ordin-recordings:read-preview', lease),
    state: (p, id, detail) =>
      ipcRenderer.invoke('ordin-recordings:state', p, id, detail),
    inspect: (p, id) => ipcRenderer.invoke('ordin-recordings:prepare', p, id),
    start: (p, id, mode) =>
      ipcRenderer.invoke('ordin-recordings:start', p, id, mode),
    stop: (p, id) => ipcRenderer.invoke('ordin-recordings:stop', p, id),
    matterStart: (p, retry) =>
      ipcRenderer.invoke('ordin-recordings:matter-start', p, retry),
    matterStatus: p => ipcRenderer.invoke('ordin-recordings:matter-status', p),
    matterStop: p => ipcRenderer.invoke('ordin-recordings:matter-stop', p),
    matterFirst: p => ipcRenderer.invoke('ordin-recordings:matter-first', p),
    onMatterProgress: listener => {
      const handler = (_event: unknown, status: MatterPreparationStatus) =>
        listener(status);
      ipcRenderer.on('ordin-recordings:matter-progress', handler);
      return () =>
        ipcRenderer.removeListener('ordin-recordings:matter-progress', handler);
    },
  };
  contextBridge.exposeInMainWorld('ordinRecordings', bridge);

  const tools: RecordingToolsBridge = {
    recovered: () => ipcRenderer.invoke('ordin-tools:recovered'),
    list: refresh => ipcRenderer.invoke('ordin-tools:list', refresh),
    saveMany: ids => ipcRenderer.invoke('ordin-tools:save-many', ids),
    choose: kind => ipcRenderer.invoke('ordin-tools:choose', kind),
    add: (kind, files) =>
      ipcRenderer.invoke(
        'ordin-tools:add',
        kind,
        files.map(file => webUtils.getPathForFile(file))
      ),
    action: (id, action) =>
      ipcRenderer.invoke('ordin-tools:action', id, action),
  };
  contextBridge.exposeInMainWorld('ordinTools', tools);
}
