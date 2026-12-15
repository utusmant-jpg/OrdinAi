/** The kinds of cloud work Ordin counts separately. */
export type UsageJob =
  | 'pictures'
  | 'recordings'
  | 'overview'
  | 'files'
  | 'chat'
  | 'research'
  | 'other';
export type UsageLine = {
  job: UsageJob;
  provider: string;
  model: string;
  requests: number;
  unpriced?: number;
  input?: number;
  cachedInput?: number;
  cacheWrite?: number;
  output?: number;
  audioSeconds?: number;
  /** Estimated US dollars; undefined when the model's price is unknown. */
  cost?: number;
};
export type UsageSummary = {
  /** When counting started (ISO date). */
  since: string;
  lines: UsageLine[];
  /** Estimated US dollars for every priced line. */
  cost: number;
  /** Requests to models without a known price, left out of `cost`. */
  unpriced: number;
  /** Estimated dollars pending provider confirmation, including interrupted requests. */
  reserved?: number;
  preparationLimit?: number;
  unreadable?: boolean;
};
/** Never rejects: an unreadable meter reads as nothing spent. */
export interface UsageBridge {
  summary(projectId?: string): Promise<UsageSummary>;
  setPreparationLimit(amount: number): Promise<boolean>;
  onChange(listener: (projectId: string) => void): () => void;
}
declare global {
  interface Window {
    ordinUsage?: UsageBridge;
  }
}
