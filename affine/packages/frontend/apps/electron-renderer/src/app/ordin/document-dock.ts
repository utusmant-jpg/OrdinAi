import { createContext, useContext } from 'react';

import type { HearingExhibit } from './sections/defense-record';
import type {
  Attachment,
  LibraryFile,
  WorkProductRef,
} from './workspace-state';

export type DocumentQuote = {
  excerpt: string;
  label?: string;
  provenance?: string;
  wording?: { quote: string; result: string }[];
  pinpointQuotes?: string[];
  /** Start playing a recording at the location (the chat's "show me"). */
  autoplay?: boolean;
};
export type DocumentDockActions = {
  /** Retained Quick chat sources are scoped to the active conversation. */
  openQuick?: (
    file: Attachment,
    at?: number,
    playback?: 'play' | 'pause',
    until?: number
  ) => void;
  closeQuick?: (id?: string) => void;
  activeQuickId?: string;
  activeQuickTime?: () => number | undefined;
  addHearingExhibits?: (projectId: string, exhibits: HearingExhibit[]) => void;
  openDocument: (
    file: LibraryFile,
    locator?: string,
    quote?: DocumentQuote,
    returnTo?: HTMLElement
  ) => void;
  /** Show the matter's case overview in the dock, beside the conversation. */
  openOverview?: (returnTo?: HTMLElement) => void;
  /** Show a work product Ordin made, page by page, beside the conversation. */
  openWork?: (work: WorkProductRef, returnTo?: HTMLElement) => void;
};
export const DocumentDockContext = createContext<DocumentDockActions | null>(
  null
);
export const useDocumentDock = () => useContext(DocumentDockContext);
