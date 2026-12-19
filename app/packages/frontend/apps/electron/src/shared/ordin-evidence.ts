import type {
  DiscoveryFile,
  DiscoveryPassage,
  PdfPreview,
} from './ordin-discovery';
import type { ModelResult } from './ordin-models';

export type EvidenceRequest = {
  projectId: string;
  fileId: string;
  mode: 'audio' | 'frame' | 'image' | 'pdf-page';
  start?: number;
  seconds?: number;
  page?: number;
  requestId?: string;
  localSilenceOnly?: boolean;
  track?: number;
  /** Bounded question about the original. The answer belongs to chat only. */
  chatQuestion?: string;
};
export type EvidencePreferences = {
  // Derived from the provider connection; retained for settings-file compatibility.
  cloudEnabled: boolean;
  visualModel: string;
  transcriptionModel: string;
  /**
   * The model that reads every file to keep the case overview current. Empty
   * or missing: the pictures and video model.
   */
  overviewModel?: string;
  /**
   * The model that reads each file on its own when a question asks about
   * every video, recording or report. Empty or missing: the case overview
   * model.
   */
  fileModel?: string;
  /** Legacy profile field. Ignored when scheduling automatic work. */
  matterLimit?: number;
};
/** Supported values from older clients. */
export const MATTER_LIMITS = [0, 5, 10, 25, 50, 100] as const;

export type EvidenceSettings = {
  preferences: EvidencePreferences;
  connected: boolean;
  catalogComplete: boolean;
  visualModels: string[];
  transcriptionModels: string[];
  /** The models Ordin picks by default, labelled as recommended in menus. */
  recommendedVisualModel?: string;
  recommendedTranscriptionModel?: string;
  /** The strongest picture model, offered as the best-quality choice. */
  bestVisualModel?: string;
};
// Only the extracted text is saved with an agent message. Keep renderer
// validation and IPC bounds aligned with the persisted attachment schema.
export const agentNoteLimit = 48_000;
export const agentBinaryLimit = 40 * 1024 * 1024;
export const agentRecordingLimit = 96 * 1024 * 1024;

export type QuickProgress = {
  id: string;
  done: number;
  total: number;
  stage: string;
};
export type QuickReading = { note: string; noteBytes: number };

export type EvidenceBridge = {
  quickBegin?(
    id: string,
    name: string,
    size: number
  ): Promise<ModelResult<boolean>>;
  quickAppend?(
    id: string,
    offset: number,
    bytes: Uint8Array
  ): Promise<ModelResult<boolean>>;
  quickFinish?(id: string): Promise<ModelResult<QuickReading>>;
  quickAbort?(id: string): Promise<ModelResult<boolean>>;
  quickNote?(id: string): Promise<ModelResult<string>>;
  quickNoteChunk?(
    id: string,
    offset: number,
    length: number
  ): Promise<ModelResult<string>>;
  quickPdf?(id: string, page: number): Promise<ModelResult<PdfPreview>>;
  quickSave?(id: string): Promise<ModelResult<boolean>>;
  onQuickProgress?(listener: (event: QuickProgress) => void): () => void;
  readAttachment?(
    requestId: string,
    name: string,
    bytes: Uint8Array,
    remaining: number
  ): Promise<ModelResult<string>>;
  getSettings(): Promise<ModelResult<EvidenceSettings>>;
  saveSettings(
    preferences: EvidencePreferences
  ): Promise<ModelResult<EvidenceSettings>>;
  cancel(requestId: string): Promise<ModelResult<boolean>>;
  process(request: EvidenceRequest): Promise<
    ModelResult<
      DiscoveryFile & {
        observation?: DiscoveryPassage;
        observations?: DiscoveryPassage[];
      }
    >
  >;
};

declare global {
  interface Window {
    ordinEvidence?: EvidenceBridge;
  }
}
