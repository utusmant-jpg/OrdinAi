/**
 * The case brain: a living, source-grounded overview of one matter. Every
 * entry carries at least one citation whose quote was checked against the
 * saved passage text before it was stored.
 */
export type CaseBrainCitation = {
  /** Discovery file id. */
  sourceId: string;
  sourceName: string;
  projectId: string;
  /** Exact locator of the cited passage, such as "Page 3". */
  locator: string;
  /** Short verbatim text from the passage. */
  quote: string;
  /** Immutable original and saved reading, when supplied by the importer. */
  originalHash?: string;
  readingHash?: string;
};
export const caseBrainRoles = [
  'defendant',
  'victim',
  'witness',
  'officer',
  'attorney',
  'expert',
  'other',
] as const;
export type CaseBrainRole = (typeof caseBrainRoles)[number];
export const caseBrainRoleLabel: Record<CaseBrainRole, string> = {
  defendant: 'Defendant',
  victim: 'Alleged victim',
  witness: 'Witness',
  officer: 'Officer',
  attorney: 'Attorney',
  expert: 'Expert',
  other: 'Other',
};
type Cited = { id: string; citations: CaseBrainCitation[] };
export type CaseBrainPerson = Cited & {
  originalName?: string;
  possibleMentions?: CaseBrainCitation[];
  joinedSources?: { id: string; source: string }[];
  name: string;
  role: CaseBrainRole;
  aliases: string[];
  /** One short line on who they are in this case. */
  note?: string;
};
export type CaseBrainEvent = Cited & {
  /** The time or date as precisely as the source states it. */
  when: string;
  /** Sortable form (YYYY-MM-DD, optionally THH:MM), when the source allows. */
  sortKey?: string;
  clock?: CaseClock;
  until?: string;
  zone?: string;
  offset?: string;
  disputed?: boolean;
  text: string;
};
export const caseClocks = [
  'event',
  'report',
  'receipt',
  'publication',
  'recording',
  'spoken',
  'unknown',
] as const;
export type CaseClock = (typeof caseClocks)[number];
export const leadKinds = [
  'favorable',
  'adverse',
  'credibility',
  'procedure',
  'gap',
  'follow-up',
] as const;
export type CaseLeadKind = (typeof leadKinds)[number];
export const discrepancyKinds = [
  'direct',
  'changed statement',
  'timing',
  'omission',
  'reading difference',
] as const;
export type Discrepancy = (typeof discrepancyKinds)[number];
export type CaseBrainFact = Cited & {
  basis?: 'observation' | 'reported' | 'inference' | 'unknown';
  text: string;
  /** An asserted relationship, with both endpoints and predicate in a quote. */
  link?: { subject: string; relation: string; object: string };
};
export type CaseBrainContradiction = Cited & {
  verification?: 'pending' | 'supported' | 'dismissed';
  text: string;
  kind?: Discrepancy;
};
export type CaseBrainQuestion = Cited & {
  text: string;
  kind?: CaseLeadKind;
  limitation?: string;
  counter?: CaseBrainCitation[];
};
export type CaseBrain = {
  projectId: string;
  updatedAt: number;
  people: CaseBrainPerson[];
  timeline: CaseBrainEvent[];
  facts: CaseBrainFact[];
  contradictions: CaseBrainContradiction[];
  questions: CaseBrainQuestion[];
};
export const overviewSections = [
  'people',
  'timeline',
  'facts',
  'contradictions',
  'questions',
  'review',
] as const;
export type OverviewSection = (typeof overviewSections)[number];
export const reviewStates = [
  'pending',
  'resolved',
  'deferred',
  'joined',
] as const;
export type ReviewState = (typeof reviewStates)[number];
export type ReviewItem = Cited & {
  text: string;
  category:
    | 'Failed read'
    | 'Uncertain read'
    | 'Identity'
    | 'Conflict'
    | 'Missing item'
    | 'Unverified quote'
    | 'Lead';
  state: ReviewState;
  automatic?: boolean;
  identities?: [string, string];
  reference?: string;
};
export type ReviewFocus = {
  view: 'brief' | 'timeline' | 'people' | 'all';
  mode?: string;
  filter?: string;
  id?: string;
  offset?: number;
  size?: number;
  query?: string;
};
export type ReviewRow = {
  id: string;
  title: string;
  text: string;
  label: string;
  citations: CaseBrainCitation[];
  related?: CaseBrainCitation[];
  conflicts?: CaseBrainContradiction[];
  count?: number;
  detail?: string;
  person?: CaseBrainPerson;
  event?: CaseBrainEvent;
  tags?: string[];
};
export type ReviewResult = {
  rows: ReviewRow[];
  total: number;
  summary?: string;
  citations?: CaseBrainCitation[];
  changeCount?: number;
  changes?: ReviewRow[];
};
export type OverviewRequest = {
  focus?: ReviewFocus;
  section: OverviewSection;
  query?: string;
  offset?: number;
  size?: number;
  state?: ReviewState | 'all';
};
export type OverviewPage = {
  focus?: ReviewResult;
  data: CaseBrain;
  review: ReviewItem[];
  totals: Record<OverviewSection, number>;
  offset: number;
  size: number;
  matched: number;
  empty: boolean;
};
export type CaseBrainStatus = {
  projectId: string;
  /**
   * off: cloud processing is turned off in Settings → Evidence, so nothing is
   * read or sent. paused: the worker was paused by the app.
   */
  state: 'idle' | 'queued' | 'running' | 'paused' | 'off';
  /** Files with passages that are not yet in the overview. */
  pendingFiles: number;
  reviewPending?: number;
  comparison?: { checked: number; pending: number };
  /**
   * Why reading is waiting, in plain words, when it cannot continue on its
   * own right now (the model account reached its spending limit).
   */
  notice?: string;
  /** Changes whenever the stored overview changes. */
  revision: number;
  updatedAt: number;
};
/** A citation in the chat's CaseCitation shape, plus the verbatim quote. */
export type CaseBrainDigestCitation = CaseBrainCitation & { text: string };
export type CaseBrainDigest = {
  /** Compact overview for a chat prompt; [n] refers to citations[n - 1]. */
  text: string;
  citations: CaseBrainDigestCitation[];
};
/**
 * Separate review leads from independently supported conflicts. Two views
 * may reflect the same object moved between photos, or different crops of
 * a recording. Keep both originals accessible without asserting a conflict.
 */
export function isReadingMismatch(entry: {
  text: string;
  citations: CaseBrainCitation[];
}) {
  if (
    'kind' in entry &&
    (entry.kind === 'reading difference' || entry.kind === 'omission')
  )
    return true;
  const { citations } = entry;
  if (
    citations.length > 1 &&
    citations.every(
      (c) => c.originalHash && c.originalHash === citations[0].originalHash
    )
  )
    return true;
  if (!citations.length) return false;
  // A single legacy citation does not provide two machine readings to compare.
  // Such entries are excluded by the store when it loads the overview.
  if (
    citations.length > 1 &&
    new Set(citations.map((c) => c.sourceId)).size === 1 &&
    (citations.every((c) => /^(?:OCR|AI) page /i.test(c.locator)) ||
      /\bOCR\b/i.test(entry.text))
  )
    return true;
  if (
    citations.every(
      (c) =>
        /^(?:Frame at |Image\b|Photo\b)/i.test(c.locator) ||
        /\.(?:jpe?g|png|webp)$/i.test(c.sourceName) ||
        (/\.pdf$/i.test(c.sourceName) &&
          /\b(?:photos?|photographs?|images?|pictures?|stills?|screenshots?)\b/i.test(
            c.sourceName
          ))
    )
  )
    return true;
  return /\b(?:may (?:be|refer to) different|possibly different|cannot (?:tell|confirm|determine)|different (?:moments|angles)|unclear whether)\b/i.test(
    entry.text
  );
}
export function emptyCaseBrain(projectId: string): CaseBrain {
  return {
    projectId,
    updatedAt: 0,
    people: [],
    timeline: [],
    facts: [],
    contradictions: [],
    questions: [],
  };
}
/**
 * Never rejects: an unavailable overview is returned empty, so callers need
 * no error handling.
 */
export interface CaseBrainBridge {
  get(projectId: string): Promise<CaseBrain>;
  page?(projectId: string, request: OverviewRequest): Promise<OverviewPage>;
  renamePerson?(projectId: string, id: string, name: string): Promise<boolean>;
  review?(projectId: string, id: string, state: ReviewState): Promise<boolean>;
  /** matterName, when given, is remembered so roles follow this case. */
  status(projectId: string, matterName?: string): Promise<CaseBrainStatus>;
  onProgress(listener: (status: CaseBrainStatus) => void): () => void;
  digest(projectId: string, question?: string): Promise<CaseBrainDigest>;
}
declare global {
  interface Window {
    ordinCaseBrain?: CaseBrainBridge;
  }
}
