import { createContext } from 'react';

export type FileView = {
  fileId: string;
  projectId: string;
  page?: number;
  seconds?: number;
  locator?: string;
};

// Each inspector owns its view, including when two tabs are side by side.
// Snapshot the playhead when Send is pressed, never when a request resolves.
export const FileViewContext = createContext<(() => FileView) | undefined>(
  undefined
);
