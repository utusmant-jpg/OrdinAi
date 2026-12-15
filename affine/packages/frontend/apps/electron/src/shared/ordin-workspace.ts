import type { ModelResult } from './ordin-models';

export type WorkspaceSnapshot = {
  revision: number;
  serialized: string;
  writtenAt?: number;
};

export type WorkspaceBridge = {
  load(): Promise<ModelResult<WorkspaceSnapshot | null>>;
  save(snapshot: WorkspaceSnapshot): Promise<ModelResult<boolean>>;
  // Recolors the window frame and its caption buttons for the appearance.
  setChrome?(theme: 'light' | 'dark'): Promise<ModelResult<boolean>>;
};

declare global {
  interface Window {
    ordinWorkspace?: WorkspaceBridge;
  }
}

export type UpdateStatus = {
  current: string;
  phase:
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'error';
  version?: string;
  size?: number;
  percent?: number;
  message?: string;
};
export type UpdateAction = 'status' | 'check' | 'download' | 'cancel' | 'show';
export interface UpdateBridge {
  run(action: UpdateAction): Promise<UpdateStatus | null>;
  subscribe(listener: (status: UpdateStatus) => void): () => void;
}
declare global {
  interface Window {
    ordinUpdates?: UpdateBridge;
  }
}
