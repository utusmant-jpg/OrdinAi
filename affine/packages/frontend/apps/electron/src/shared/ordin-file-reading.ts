import type { CaseBrainCitation } from './ordin-case-brain';
import type { ModelResult } from './ordin-models';

/** One file read on its own: a short summary and what happens in order. */
export type FileReading = {
  fileId: string;
  name: string;
  /** provider:model that read it. */
  model: string;
  summary: string;
  points: { when?: string; text: string; citations: CaseBrainCitation[] }[];
  readAt: number;
  /** The file had no saved text to read. */
  empty?: true;
  /** Returned from an earlier reading; nothing was sent. */
  kept?: true;
};
/** What reading these files would cost, worked out without sending them. */
export type FileReadingEstimate = {
  /** The model that would read them, as "Provider · model". */
  model: string;
  files: number;
  /** Files already read by this model at their current version. */
  kept: number;
  /** Characters of saved text still to read. */
  characters: number;
  /** Estimated US dollars; undefined when the model's price is unknown. */
  cost?: number;
};
export type FileReadingBridge = {
  estimate(
    projectId: string,
    fileIds: string[]
  ): Promise<ModelResult<FileReadingEstimate>>;
  read(
    projectId: string,
    fileId: string,
    requestId: string
  ): Promise<ModelResult<FileReading>>;
  cancel(requestId: string): Promise<ModelResult<boolean>>;
};
declare global {
  interface Window {
    ordinFileReading?: FileReadingBridge;
  }
}
