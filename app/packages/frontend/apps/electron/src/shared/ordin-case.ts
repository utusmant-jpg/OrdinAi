import type { DiscoveryFile, DiscoveryResult } from './ordin-discovery';
export type PriorFinding = {
  id: string;
  charge: string;
  element: string;
  observation: string;
  correction: string;
  witness: string;
  question?: string;
  nextStep: string;
  direction: 'supports' | 'undermines' | 'unresolved';
  status: 'proposed' | 'confirmed' | 'disputed';
  privateNote: boolean;
  sourceState?: 'current' | 'changed' | 'unavailable' | 'unlinked';
  fileId?: string;
  locator: string;
};
export type PriorMessage = {
  id: string;
  role: 'assistant' | 'user';
  text: string;
  attachments: never[];
  sources?: {
    sourceId: string;
    sourceName: string;
    projectId: string;
    locator: string;
    text: string;
  }[];
  displayEvidence?: true;
  displayRequest?: string;
  contextProjectId?: string;
};
export type ImportedCase = {
  project: {
    id: string;
    name: string;
    updatedAt: number;
    findings: PriorFinding[];
  };
  files: DiscoveryFile[];
  skipped: string[];
  threads: {
    id: string;
    title: string;
    messages: PriorMessage[];
    projectId: string;
    updatedAt: number;
    draft: string;
    attachments: never[];
  }[];
};
export type CaseBridge = {
  importManifest: (file: File) => Promise<DiscoveryResult<ImportedCase>>;
};
declare global {
  interface Window {
    ordinCase?: CaseBridge;
  }
}
