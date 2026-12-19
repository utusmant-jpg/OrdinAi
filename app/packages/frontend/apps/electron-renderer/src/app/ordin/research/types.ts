import type {
  ResearchKeyCite,
  ResearchProvider,
  ResearchSource,
} from '@affine/electron/ordin-research';

import type { Validity, ValidityStatus } from './validity';

/** One question the research answers, with the searches that cover it. */
export type ResearchIssue = {
  id: string;
  title: string;
  /** Searches run on every source turned on, in several wordings. */
  queries: string[];
  /** Statutes and court rules to look up for this issue. */
  statutes: string[];
  /** Authorities the planner expects to matter; each is looked up and checked. */
  suggested: string[];
  /** Searches for authority against counsel's position. */
  adverse: string[];
  /** General web searches for background and leads. */
  web?: string[];
};
export type ResearchPlan = {
  question: string;
  /** "support": find authority for one sentence of a draft. */
  mode: 'question' | 'support';
  issues: ResearchIssue[];
  /** CourtListener court ids for public searches. */
  courts: string[];
  sources: ResearchProvider[];
  jurisdiction?: string;
  playbook?: { name: string; instructions?: string };
  /** Also search the open web for background and leads. */
  web?: boolean;
};
/** How far a web page can be trusted, by the kind of source it is. */
export type WebReliability =
  | 'official'
  | 'scholarly'
  | 'established'
  | 'commentary';
/** One web page web research found: background, never authority. */
export type WebFinding = {
  /** W1, W2… for the memo. */
  id: string;
  url: string;
  title: string;
  site: string;
  date?: string;
  issue: string;
  reliability: WebReliability;
  docket?: boolean;
  /** Short original text, distinct from any summary or search snippet. */
  excerpt?: string;
  summary?: string;
  excerptKind?: ResearchSource['excerptKind'];
  /** Identified separate writing in this same official report. */
  opinionPart?: string;
  incomplete?: boolean;
  pdfPages?: number;
  citation?: string;
  /** Authorities the page's text names; each was looked up separately. */
  cites: string[];
  concerns: string[];
  /** Judged relevant and reliable, so shown as background. */
  used: boolean;
  /** A model read and judged it. */
  reviewed: boolean;
  /** Why it was not used. */
  reason?: string;
};
export type AuthorityKind = 'case' | 'statute' | 'rule';
export type AuthorityWeight = 'binding' | 'same-state' | 'persuasive';
export type AuthorityPosture = 'supporting' | 'adverse' | 'neutral';
/** One case, statute or rule research found for the matter. */
export type Authority = {
  key: string;
  kind: AuthorityKind;
  title: string;
  citation?: string;
  court?: string;
  date?: string;
  url: string;
  providers: ResearchProvider[];
  /** A merged item retains its original publisher and each portal URL. */
  links?: { provider: ResearchProvider; url: string; publisher?: string }[];
  publisher?: string;
  edition?: string;
  incomplete?: boolean;
  excerptKind?: ResearchSource['excerptKind'];
  pinpoints?: ResearchSource['pinpoints'];
  excerpt?: string;
  holding?: string;
  /** Issue titles it bears on. */
  issues: string[];
  posture: AuthorityPosture;
  weight: AuthorityWeight;
  /** How it was found: a search, the planner, a citing opinion, an adverse search. */
  origin: ('search' | 'suggested' | 'cited' | 'adverse' | 'web')[];
  /** One line on how it bears on the issue, from the memo. */
  use?: string;
  validity: Validity;
  checkedAt?: number;
  keyCite?: ResearchKeyCite;
  /** The KeyCite flag the result list showed, to compare with the page. */
  listFlag?: string;
  treatment?: string;
  /** Read in full, so its cited authorities were followed. */
  read?: true;
  /** How many other authorities found cite it. */
  citedBy?: number;
  /** Counsel checked it themselves. */
  confirmed?: true;
  /** Re-checked on the matter's schedule. */
  watch?: true;
  /** The status before the last re-check, when it changed. */
  changedFrom?: ValidityStatus;
  changedAt?: number;
};
export type ResearchStep = {
  id: string;
  label: string;
  status: 'running' | 'done' | 'empty' | 'failed' | 'skipped';
  detail?: string;
};
export type ResearchRun = {
  id: string;
  createdAt: number;
  plan: ResearchPlan;
  steps: ResearchStep[];
  /** Keys of the authorities this run found. */
  found: string[];
  memo?: string;
  /** Secondary sources from the web, used and not used. */
  background?: WebFinding[];
  /** What could not be searched, found or checked, said plainly. */
  gaps: string[];
  status: 'done' | 'stopped' | 'failed';
  error?: string;
};
export type ResearchLibrary = {
  runs: ResearchRun[];
  authorities: Authority[];
  /** Re-check watched authorities once a week. */
  weekly?: true;
  lastCheckedAt?: number;
};
