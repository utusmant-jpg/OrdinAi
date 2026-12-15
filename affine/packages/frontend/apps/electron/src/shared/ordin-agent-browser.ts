import type { ModelResult } from './ordin-models';

export type BrowserScope = { agentId: string; projectId?: string };
export type BrowserControl = {
  id: number;
  kind: 'link' | 'button' | 'search';
  label: string;
};
export type BrowserReading = {
  title: string;
  url: string;
  text: string;
  controls: BrowserControl[];
};
export type BrowserRequest =
  | { type: 'open'; url?: string }
  | { type: 'clear' }
  | { type: 'begin'; id: string; model: string; url?: string }
  | { type: 'act'; id: string; control: number; query?: string }
  | { type: 'end'; id: string };
export type AgentBrowserBridge = {
  request(
    scope: BrowserScope,
    command: BrowserRequest
  ): Promise<ModelResult<BrowserReading | null>>;
};
declare global {
  interface Window {
    ordinAgentBrowser?: AgentBrowserBridge;
  }
}
