export type PresentationRequest = {
  projectId: string;
  fileId: string;
  locator?: string;
  lease?: string;
  kind?: 'pdf' | 'audio' | 'video';
  pdfPages?: number;
};
export type PresentationResult = { ok: true } | { ok: false; error: string };
export type PresentationWindowState =
  | { state: 'closed' }
  | { state: 'blank' }
  | {
      state: 'open';
      projectId: string;
      fileId: string;
      locator?: string;
      kind?: 'pdf' | 'audio' | 'video';
    };
export type PresentationMatch = {
  projectId: string;
  fileId: string;
  locator?: string;
};
export interface PresentationBridge {
  open(request: PresentationRequest): Promise<PresentationResult>;
  close(): Promise<PresentationResult>;
  blank(match?: PresentationMatch): Promise<PresentationResult>;
}
declare global {
  interface Window {
    ordinPresentation?: PresentationBridge;
  }
}
