import type { CaseBrainCitation } from '@affine/electron/ordin-case-brain';
import {
  type EvidenceRegion,
  type ImageOcrStatus,
  type PdfCoverage,
  type ProductionBatch,
  type RedactedPdfReference,
  type SourceFormat,
  sourceFormats,
  type SourceStatus,
  validEvidenceRegion,
} from '@affine/electron/ordin-discovery';
import {
  isProviderId,
  type ModelSelection,
} from '@affine/electron/ordin-models';
import type {
  ResearchProvider,
  ResearchSource,
  ResearchTraceStep,
} from '@affine/electron/ordin-research';

import {
  type LearnedNote,
  type Lesson,
  MAX_LESSONS,
  validLearnedNote,
  validLesson,
} from './assistant/counsel-memory';
import type { PlaybackSelection } from './recording-range';
import {
  MAX_EXPERIENCES,
  type ResearchExperience,
  validExperience,
} from './research/memory-schema';
import type { ResearchLibrary } from './research/types';
import {
  type DefenseFinding,
  type HearingExhibit,
  validFinding,
  validHearingExhibit,
  validStatementPair,
  type WitnessStatementPair,
} from './sections/defense-record';

export const MAX_CASE_SOURCES = 1000;
export const SECTIONS = [
  'assistant',
  'projects',
  'library',
  'tabular',
  'workflows',
] as const;
export type WorkspaceSection = (typeof SECTIONS)[number];
export type Section =
  | 'tools'
  | 'agents'
  | WorkspaceSection
  | 'settings'
  | 'presentation';
export type ShellRoute = {
  section: Section;
  id?: string;
  projectId?: string;
  botId?: string;
  prompt?: string;
  locator?: string;
  lease?: string;
  presentationKind?: 'pdf' | 'audio' | 'video';
  pdfPages?: number;
  details?: true;
  /** The tab a page opens on, such as Review's Timeline. */
  tab?: string;
  resumeFileId?: string;
  reviewPublic?: true;
};
export type Attachment = {
  /** A Quick chat copy and full extraction kept in this profile under id. */
  original?: true;
  noteBytes?: number;
  /** Legacy extracted note or a bounded preview of a saved extraction. */
  note?: string;
  id: string;
  name: string;
  size: number;
};
export type CaseCitation = {
  // Stable row-backed evidence key used by chat-generated defense drafts.
  citationId?: string;
  visualRegion?: EvidenceRegion;
  sourceId: string;
  sourceName: string;
  projectId: string;
  locator: string;
  text: string;
  unconfirmedSpeech?: true;
  coverageSample?: true;
  filenameMatch?: true;
  sourceSha256?: string;
  counselSpeaker?: string;
  suggestedVoice?: string;
  readingId?: string;
  readingState?: 'machine' | 'uncertain' | 'conflict' | 'confirmed';
};
export type ProjectSourceCounts = {
  imported: number;
  searchable: number;
  partial: number;
  notSearchable: number;
};
export type SourceCoverage = {
  searchedFiles: number;
  representedFiles: number;
  wholeCase?: true;
  caseReview?: true;
  filesWithPassages?: number;
  matchingFiles?: number;
  limitedFiles?: {
    id: string;
    name: string;
    limitation:
      | 'unreadable'
      | 'changed'
      | 'unavailable'
      | 'no-text'
      | 'unexamined'
      | 'partial'
      | 'unprepared'
      | 'processing';
    notes?: string[];
  }[];
  project?: ProjectSourceCounts;
  pdfs?: { fileId: string; name: string; coverage: PdfCoverage }[];
};
export type SuggestedResearch = {
  id: string;
  label: string;
  issue: string;
  jurisdiction?: string;
  targetBot: ResearchProvider;
  botId?: string;
};
export type Message = {
  recordingSuggestion?: true;
  playback?: PlaybackSelection;
  pinnedAt?: number;
  taskThreadId?: string;
  sources?: CaseCitation[];
  sourceCoverage?: SourceCoverage;
  researchSources?: ResearchSource[];
  researchNotice?: string;
  agentResearch?: true;
  researchSupport?: { ref: number; text: string; quote: string }[];
  /**
   * A provider account limit hit by work this answer started (reading a
   * frame, a recording or each file), naming the account and model to fix.
   */
  serviceNotice?: string;
  researchTrace?: ResearchTraceStep[];
  suggestedResearch?: SuggestedResearch[];
  id: string;
  text: string;
  attachments: Attachment[];
  // Earlier local-only prompts have no role and stay out of API requests.
  role?: 'user' | 'assistant';
  model?: string;
  transcriptFiles?: true;
  /** All recordings in a checked export, independent of the visible link count. */
  transcriptSelection?: { id: string; sha256?: string }[];
  displayEvidence?: true;
  displayRequest?: string;
  includedProjectDraft?: boolean;
  contextProjectId?: string;
  appliedToProjectId?: string;
  /** Files Ordin made for counsel in this reply. */
  workProducts?: WorkProductRef[];
  /** What Ordin remembered from the question this reply answers. */
  learned?: LearnedNote[];
};
/** What a reply keeps about a work product; the file stays with the matter. */
export type WorkProductRef = {
  indexed?: true;
  id: string;
  title: string;
  kind: 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'png';
  fileName: string;
  previews: number;
  updatedAt: number;
  citations: number;
  unconfirmed: number;
  quoteMismatches: string[];
  issues: string[];
  /** Shown in the reply as a picture rather than as a file. */
  inline?: true;
};
export type Thread = {
  taskFrom?: string;
  /** Position in the parent while the assignment runs, independent of completion order. */
  taskPosition?: number;
  taskSequence?: number;
  id: string;
  title: string;
  messages: Message[];
  draft: string;
  attachments: Attachment[];
  projectId?: string;
  botId?: string;
  agentMode?: 'chat' | 'search';
  modelOverride?: ModelSelection;
  /** A chat started from one file answers from that file unless widened. */
  focusFileIds?: string[];
  /** The main chat a side-pane chat about one file was started from. */
  contextThreadId?: string;
  updatedAt: number;
};
export type EvidenceMark = {
  id: string;
  fileId: string;
  locator: string;
  note: string;
  createdAt: number;
  updatedAt: number;
};
export type ClientInstruction =
  | 'undecided'
  | 'accept'
  | 'reject'
  | 'counter'
  | 'questions';
export type OfferDecision = {
  instruction: ClientInstruction;
  offerRevision: number;
  recordedAt: number;
  recordedBy?: string;
  note?: string;
};
export type PleaOffer = {
  id: string;
  title: string;
  charges: string;
  custody: string;
  supervision: string;
  financial: string;
  conditions: string;
  expiresAt?: string;
  assumptions: string;
  assumptionsConfirmedAt?: number;
  clientInstruction?: ClientInstruction;
  revision?: number;
  decisionRevision?: number;
  decisionBy?: string;
  decisionAt?: number;
  decisionNote?: string;
  decisionHistory?: OfferDecision[];
  createdAt: number;
  updatedAt: number;
};
export type ClientSummaryApproval = {
  id: string;
  body: string;
  reviewedBy: string;
  approvedAt: number;
  sharedAt?: number;
};
export type ClientSummary = {
  id: string;
  title: string;
  body: string;
  interpreterFriendly?: boolean;
  status: 'draft' | 'approved' | 'shared-local';
  reviewedBy?: string;
  approvedAt?: number;
  sharedAt?: number;
  approvalHistory?: ClientSummaryApproval[];
  createdAt: number;
  updatedAt: number;
};
export type AssignmentHandoffApproval = {
  id: string;
  scopeKey: string;
  assignee: string;
  role: string;
  task: string;
  files: {
    id: string;
    name: string;
    sha256: string;
    redactedPdf?: RedactedPdfReference;
  }[];
  summary?: { id: string; title: string; body: string };
  reviewedBy: string;
  approvedAt: number;
  exportedAt?: number;
};
export type TeamAssignment = {
  id: string;
  assignee: string;
  role: 'attorney' | 'staff' | 'investigator' | 'expert' | 'client';
  task: string;
  dueDate?: string;
  fileIds: string[];
  summaryId?: string;
  status: 'assigned' | 'in-progress' | 'complete';
  outcome?: string;
  revision?: number;
  handoffApprovals?: AssignmentHandoffApproval[];
  createdAt: number;
  updatedAt: number;
};
export type RecordingPreparationGap = {
  fileId: string;
  name: string;
  gap: string;
  recordedAt: number;
};
export type RecordingPreparationReport = {
  status:
    | 'started'
    | 'completed'
    | 'completed-with-gaps'
    | 'completed-with-issues';
  startedAt: number;
  updatedAt: number;
  totalRecordings: number;
  completedRecordings: number;
  gaps: RecordingPreparationGap[];
  intervalIssues?: number;
};
/** A user-selected snapshot. Never implicitly add generated text to a packet. */
export type ReviewBookmark = {
  id: string;
  text: string;
  citations: CaseBrainCitation[];
  savedAt: number;
};
export type Project = {
  id: string;
  name: string;
  updatedAt: number;
  jurisdiction?: string;
  draft?: string;
  hearingTitle?: string;
  hearingDate?: string;
  reviewedExhibitIds?: string[];
  lastExhibit?: {
    fileId: string;
    locator?: string;
    threadId?: string;
    scrollTop?: number;
    updatedAt: number;
  };
  evidenceMarks?: EvidenceMark[];
  reviewBookmarks?: ReviewBookmark[];
  motionDraft?: string;
  findings?: DefenseFinding[];
  productions?: ProductionBatch[];
  statementPairs?: WitnessStatementPair[];
  hearingExhibits?: HearingExhibit[];
  exhibitFolders?: ExhibitFolder[];
  pleaOffers?: PleaOffer[];
  clientSummaries?: ClientSummary[];
  teamAssignments?: TeamAssignment[];
  savedQueries?: SavedQuery[];
  recordingPreparation?: RecordingPreparationReport;
  /**
   * Counsel allowed the chat to share matching passages (and bounded looks at
   * originals) with the chosen AI provider without asking before each answer.
   */
  alwaysShareWithAssistant?: true;
  /** Legal research for this matter: runs, memos and the authorities found. */
  research?: ResearchLibrary;
};
export type SavedQuery = { query: string; savedAt: string };
export type ExhibitFolder = { id: string; name: string; fileIds: string[] };
export type Bot = {
  color?: number;
  shape?: number;
  kind?: 'agent' | 'research';
  id: string;
  name: string;
  provider?: 'westlaw' | 'courtlistener' | 'lexis';
  jurisdiction?: string;
  instructions?: string;
  /** Turned off in Settings: never offered in chat. */
  off?: true;
};
export type LibraryFile = Attachment & {
  imageOcr?: ImageOcrStatus;
  pdfCoverage?: PdfCoverage;
  sourceFormat?: SourceFormat;
  sourceStatus?: SourceStatus;
  passageCount?: number;
  originalStorage?: 'linked';
  sha256?: string;
  bates?: string;
  productionPath?: string;
  productionId?: string;
  productionName?: string;
  receivedAt?: number;
  replacesFileId?: string;
  textIndexed?: true;
  recordingProgress?: { done: number; total: number };
  coverageNotes?: string[];
  updatedAt: number;
  projectId?: string;
};
export type ReviewColumn = { id: string; question: string };
export type ReviewRow = { id: string; name: string };
export type ReviewCell = {
  fileId: string;
  columnId: string;
  question: string;
  text: string;
  model: string;
  sources: CaseCitation[];
};
export type Review = {
  columns?: ReviewColumn[];
  rows?: ReviewRow[];
  cells?: ReviewCell[];
  id: string;
  name: string;
  updatedAt: number;
  projectId?: string;
};
export type WorkspaceState = {
  workflows?: Workflow[];
  projects: Project[];
  files: LibraryFile[];
  reviews: Review[];
  bots: Bot[];
  /**
   * Legal research turned off in Settings: chat offers no research bot,
   * suggestion or button, as if the feature were not installed.
   */
  researchOff?: true;
  /** Research does not search the open web for background and leads. */
  webResearchOff?: true;
  /** Built-in research bots counsel deleted, so they are not added back. */
  removedBots?: string[];
  threads: Thread[];
  /** Recoverable conversations excluded from active chat and agent context. */
  deletedThreads?: Thread[];
  quickActions: string[];
  auditLog?: AuditEvent[];
  /** What Ordin learned from counsel about how work should be done. */
  lessons?: Lesson[];
  /** Local ranking hints only. Never use past results as authority. */
  researchMemory?: ResearchExperience[];
  researchMemoryOff?: true;
  /** Counsel turned learning off; known lessons still apply. */
  learningOff?: true;
};
/** The research bots chat may offer: none when research is turned off. */
export function activeBots(
  state: Pick<WorkspaceState, 'bots' | 'researchOff'>
) {
  return state.researchOff
    ? []
    : state.bots.filter(bot => !bot.off && !bot.kind);
}
export type Workflow = { id: string; name: string; prompt: string };
export type AuditEvent = {
  id: string;
  at: number;
  action:
    | 'packet-previewed'
    | 'packet-exported'
    | 'workspace-backup-exported'
    | 'workspace-backup-restored'
    | 'redacted-pdf-previewed'
    | 'redacted-pdf-save-completed'
    | 'redacted-pdf-save-canceled'
    | 'redacted-pdf-save-failed';
  subject: string;
  digest: string;
  previousDigest: string;
  projectId?: string;
  contentDigest?: string;
};
export type AssistantPageProps = {
  state: WorkspaceState;
  update: (
    change: (previous: WorkspaceState) => WorkspaceState,
    options?: { enablePersistence?: boolean }
  ) => void;
  route: ShellRoute;
  navigate: (route: ShellRoute) => void;
};
export type SectionPageProps = AssistantPageProps & {
  requestMatterRemoval?: (matter: Project) => void;
};

export const DISCOVERY_STARTERS = [
  'Discovery chronology',
  'Compare witness accounts',
  'Identify evidence gaps',
  'Build an exhibit index',
];
const previousDefaultActions = [
  'Proofread',
  'Discovery chronology',
  'Compare Documents',
  'Charging document review',
  'Extract Key Terms',
  'Suppression hearing preparation',
  'Draft from Template',
  'Plea agreement review',
  'Sentencing memorandum outline',
  'Criminal appeal issue review',
];
export const QUICK_ACTIONS = [
  ...DISCOVERY_STARTERS,
  ...previousDefaultActions.filter(
    action => !DISCOVERY_STARTERS.includes(action)
  ),
];

export function emptyWorkspace(): WorkspaceState {
  return {
    projects: [],
    files: [],
    reviews: [],
    threads: [],
    quickActions: [...QUICK_ACTIONS],
    bots: [],
  };
}

// Scoped to the single local legal workspace. The previous editor profile has
// its own storage and may contain documents that its owner wants to recover.
export const STORAGE_KEY = 'ordin.legal-workspace.v1';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
const text = (v: unknown) => typeof v === 'string';
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const optionalText = (v: unknown) => v === undefined || text(v);
const list = (v: unknown, check: (item: unknown) => boolean) =>
  Array.isArray(v) && v.every(check);
const named = (v: unknown) => record(v) && text(v.id) && text(v.name);
const attachment = (v: unknown) =>
  named(v) &&
  record(v) &&
  num(v.size) &&
  ((v.original === undefined && v.noteBytes === undefined) ||
    (v.original === true &&
      typeof v.id === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        v.id
      ) &&
      nonnegativeInteger(v.size) &&
      v.size > 0 &&
      (v.noteBytes === undefined || nonnegativeInteger(v.noteBytes)))) &&
  (v.note === undefined ||
    (typeof v.note === 'string' && v.note.length <= 48000));
const dated = (v: unknown) =>
  named(v) && record(v) && num(v.updatedAt) && optionalText(v.projectId);
const shortText = (v: unknown, limit: number) =>
  typeof v === 'string' && v.length <= limit;
const caseCitation = (v: unknown) =>
  record(v) &&
  (v.citationId === undefined ||
    (typeof v.citationId === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9-]{0,100}$/.test(v.citationId))) &&
  (v.suggestedVoice === undefined || shortText(v.suggestedVoice, 120)) &&
  (v.counselSpeaker === undefined || shortText(v.counselSpeaker, 120)) &&
  (v.sourceSha256 === undefined ||
    (typeof v.sourceSha256 === 'string' &&
      /^[0-9a-f]{64}$/i.test(v.sourceSha256))) &&
  (v.readingId === undefined || shortText(v.readingId, 128)) &&
  (v.readingState === undefined ||
    v.readingState === 'uncertain' ||
    v.readingState === 'conflict' ||
    v.readingState === 'machine' ||
    v.readingState === 'confirmed') &&
  shortText(v.sourceId, 128) &&
  shortText(v.sourceName, 4096) &&
  shortText(v.projectId, 128) &&
  shortText(v.locator, 240) &&
  shortText(v.text, 12000) &&
  (v.visualRegion === undefined || validEvidenceRegion(v.visualRegion));
const researchPinpoint = (v: unknown) =>
  record(v) &&
  ['reporter-page', 'paragraph', 'statute-subsection'].includes(
    String(v.kind)
  ) &&
  [
    'majority',
    'lead',
    'plurality',
    'per_curiam',
    'concurrence',
    'dissent',
    'statute',
    'unverified',
  ].includes(String(v.part)) &&
  shortText(v.label, 160) &&
  shortText(v.text, 6000) &&
  (v.fragment === undefined || shortText(v.fragment, 160));
const researchPinpoints = (v: unknown) =>
  v === undefined ||
  (Array.isArray(v) &&
    v.length <= 80 &&
    v.every(researchPinpoint) &&
    v.reduce(
      (total, row) =>
        total +
        (record(row) && typeof row.text === 'string' ? row.text.length : 0),
      0
    ) <= 60000);
export const researchSource = (v: unknown) => {
  if (
    !record(v) ||
    (v.referenceId !== undefined &&
      (typeof v.referenceId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9-]{0,119}$/.test(v.referenceId))) ||
    !shortText(v.title, 4096) ||
    (v.publisher !== undefined && !shortText(v.publisher, 160)) ||
    (v.edition !== undefined && !shortText(v.edition, 160)) ||
    (v.incomplete !== undefined && typeof v.incomplete !== 'boolean') ||
    (v.pdfPages !== undefined && !nonnegativeInteger(v.pdfPages)) ||
    (v.excerptKind !== undefined &&
      v.excerptKind !== 'opinion' &&
      v.excerptKind !== 'search-snippet' &&
      v.excerptKind !== 'statute') ||
    typeof v.url !== 'string' ||
    v.url.length > 4096 ||
    ![v.excerpt, v.citation, v.court, v.date, v.treatment, v.holding].every(
      t => t === undefined || shortText(t, 12000)
    ) ||
    (v.weight !== undefined &&
      !['controlling', 'persuasive', 'unverified'].includes(
        String(v.weight)
      )) ||
    (v.posture !== undefined &&
      !['supporting', 'adverse', 'neutral', 'unverified'].includes(
        String(v.posture)
      )) ||
    !researchPinpoints(v.pinpoints) ||
    (v.nameOnly !== undefined && !shortText(v.nameOnly, 160))
  )
    return false;
  try {
    const url = new URL(v.url);
    const testLoopback =
      url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    return (
      (url.protocol === 'https:' || testLoopback) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};
const file = (v: unknown) =>
  dated(v) &&
  attachment(v) &&
  record(v) &&
  (v.sourceStatus === undefined ||
    ['ready', 'partial', 'no-text', 'unsupported', 'failed'].includes(
      String(v.sourceStatus)
    )) &&
  (v.sourceFormat === undefined ||
    sourceFormats.some(format => format === v.sourceFormat)) &&
  (v.originalStorage === undefined || v.originalStorage === 'linked') &&
  (v.sha256 === undefined ||
    (typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(v.sha256))) &&
  (v.bates === undefined || shortText(v.bates, 160)) &&
  (v.productionPath === undefined || shortText(v.productionPath, 1024)) &&
  (v.productionId === undefined || shortText(v.productionId, 128)) &&
  (v.productionName === undefined || shortText(v.productionName, 180)) &&
  (v.receivedAt === undefined || num(v.receivedAt)) &&
  (v.replacesFileId === undefined || shortText(v.replacesFileId, 128)) &&
  (v.passageCount === undefined ||
    (typeof v.passageCount === 'number' &&
      Number.isSafeInteger(v.passageCount) &&
      v.passageCount >= 0)) &&
  (v.textIndexed === undefined ||
    (v.textIndexed === true && v.sourceFormat === 'text')) &&
  (v.coverageNotes === undefined || list(v.coverageNotes, text));
const nonnegativeInteger = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function validPdfCoverage(v: unknown) {
  if (!record(v) || !nonnegativeInteger(v.checked)) return false;
  const through =
    v.checked + (Array.isArray(v.failedPages) ? v.failedPages.length : 0);
  return (
    ['indexing', 'complete', 'stopped'].includes(String(v.state)) &&
    nonnegativeInteger(v.searchable) &&
    v.searchable <= v.checked &&
    (v.pages === null || (nonnegativeInteger(v.pages) && v.pages >= through)) &&
    (v.failedPages === undefined ||
      list(
        v.failedPages,
        page => nonnegativeInteger(page) && page > 0 && page <= through
      )) &&
    list(
      v.gaps,
      gap =>
        Array.isArray(gap) &&
        gap.length === 2 &&
        nonnegativeInteger(gap[0]) &&
        nonnegativeInteger(gap[1]) &&
        gap[0] >= 1 &&
        gap[0] <= gap[1] &&
        gap[1] <= through
    )
  );
}
const validSourceCounts = (v: unknown) =>
  record(v) &&
  nonnegativeInteger(v.imported) &&
  nonnegativeInteger(v.searchable) &&
  nonnegativeInteger(v.partial) &&
  nonnegativeInteger(v.notSearchable) &&
  v.imported === v.searchable + v.partial + v.notSearchable;
const auditEvent = (v: unknown) =>
  record(v) &&
  shortText(v.id, 128) &&
  num(v.at) &&
  [
    'packet-previewed',
    'packet-exported',
    'workspace-backup-exported',
    'workspace-backup-restored',
    'redacted-pdf-previewed',
    'redacted-pdf-save-completed',
    'redacted-pdf-save-canceled',
    'redacted-pdf-save-failed',
  ].includes(String(v.action)) &&
  shortText(v.subject, 500) &&
  typeof v.digest === 'string' &&
  /^[\da-f]{64}$/.test(v.digest) &&
  typeof v.previousDigest === 'string' &&
  (v.previousDigest === 'genesis' || /^[\da-f]{64}$/.test(v.previousDigest)) &&
  optionalText(v.projectId) &&
  (v.contentDigest === undefined ||
    (typeof v.contentDigest === 'string' &&
      /^[\da-f]{64}$/.test(v.contentDigest)));

const researchTraceStep = (v: unknown) =>
  record(v) &&
  [
    'decompose',
    'jurisdiction',
    'statutes',
    'initial-search',
    'refined-search',
    'statute-lookup',
    'treatment-check',
    'citation-snowball',
    'coverage',
    'synthesis',
  ].includes(String(v.step)) &&
  shortText(v.label, 240) &&
  (v.detail === undefined || shortText(v.detail, 1024)) &&
  ['done', 'empty', 'skipped', 'failed'].includes(String(v.status)) &&
  (v.results === undefined || nonnegativeInteger(v.results));
const researchTrace = (v: unknown) =>
  v === undefined ||
  (Array.isArray(v) && v.length <= 30 && v.every(researchTraceStep));

const suggestedResearch = (v: unknown) =>
  record(v) &&
  shortText(v.id, 128) &&
  shortText(v.label, 160) &&
  shortText(v.issue, 1024) &&
  (v.jurisdiction === undefined || shortText(v.jurisdiction, 160)) &&
  ['westlaw', 'lexis', 'courtlistener'].includes(String(v.targetBot)) &&
  (v.botId === undefined || shortText(v.botId, 128));

const message = (v: unknown) =>
  record(v) &&
  text(v.id) &&
  text(v.text) &&
  list(v.attachments, attachment) &&
  (v.role === undefined || v.role === 'user' || v.role === 'assistant') &&
  (v.sources === undefined ||
    (Array.isArray(v.sources) &&
      v.sources.length <= 40 &&
      v.sources.every(caseCitation))) &&
  (v.researchSources === undefined ||
    (Array.isArray(v.researchSources) &&
      v.researchSources.length <= 40 &&
      v.researchSources.every(researchSource))) &&
  (v.researchSupport === undefined ||
    (Array.isArray(v.researchSupport) &&
      v.researchSupport.length <= 10 &&
      v.researchSupport.every(claim => {
        if (
          !record(claim) ||
          !Array.isArray(v.researchSources) ||
          !nonnegativeInteger(claim.ref) ||
          !(Number(claim.ref) > 0) ||
          !shortText(claim.text, 1500) ||
          !shortText(claim.quote, 1200)
        )
          return false;
        const source = v.researchSources[Number(claim.ref) - 1];
        return (
          typeof source?.excerpt === 'string' &&
          source.excerpt
            .replace(/\s+/g, ' ')
            .includes(String(claim.quote).replace(/\s+/g, ' '))
        );
      }))) &&
  researchTrace(v.researchTrace) &&
  (v.suggestedResearch === undefined ||
    (Array.isArray(v.suggestedResearch) &&
      v.suggestedResearch.length <= 3 &&
      v.suggestedResearch.every(suggestedResearch))) &&
  (v.sourceCoverage === undefined ||
    (record(v.sourceCoverage) &&
      Number.isInteger(v.sourceCoverage.searchedFiles) &&
      Number.isInteger(v.sourceCoverage.representedFiles) &&
      typeof v.sourceCoverage.searchedFiles === 'number' &&
      typeof v.sourceCoverage.representedFiles === 'number' &&
      v.sourceCoverage.representedFiles >= 0 &&
      v.sourceCoverage.representedFiles <= v.sourceCoverage.searchedFiles &&
      (v.sourceCoverage.wholeCase === undefined ||
        v.sourceCoverage.wholeCase === true) &&
      (v.sourceCoverage.caseReview === undefined ||
        (v.sourceCoverage.caseReview === true &&
          v.sourceCoverage.wholeCase === true)) &&
      (v.sourceCoverage.filesWithPassages === undefined ||
        (nonnegativeInteger(v.sourceCoverage.filesWithPassages) &&
          v.sourceCoverage.filesWithPassages <=
            v.sourceCoverage.searchedFiles)) &&
      (v.sourceCoverage.matchingFiles === undefined ||
        (nonnegativeInteger(v.sourceCoverage.matchingFiles) &&
          v.sourceCoverage.matchingFiles <= v.sourceCoverage.searchedFiles)) &&
      (v.sourceCoverage.limitedFiles === undefined ||
        list(
          v.sourceCoverage.limitedFiles,
          file =>
            named(file) &&
            record(file) &&
            [
              'unreadable',
              'changed',
              'unavailable',
              'no-text',
              'unexamined',
              'partial',
              'unprepared',
              'processing',
            ].includes(String(file.limitation)) &&
            (file.notes === undefined ||
              list(file.notes, note => shortText(note, 1024)))
        )) &&
      (v.sourceCoverage.project === undefined ||
        validSourceCounts(v.sourceCoverage.project)) &&
      (v.sourceCoverage.pdfs === undefined ||
        list(
          v.sourceCoverage.pdfs,
          pdf =>
            record(pdf) &&
            text(pdf.fileId) &&
            text(pdf.name) &&
            validPdfCoverage(pdf.coverage)
        )))) &&
  (v.pinnedAt === undefined || num(v.pinnedAt)) &&
  optionalText(v.taskThreadId) &&
  (v.agentResearch === undefined || v.agentResearch === true) &&
  (v.researchNotice === undefined || shortText(v.researchNotice, 1024)) &&
  (v.serviceNotice === undefined || shortText(v.serviceNotice, 2000)) &&
  optionalText(v.model) &&
  (v.recordingSuggestion === undefined ||
    (v.recordingSuggestion === true && v.role === 'assistant' && !v.model)) &&
  (v.playback === undefined ||
    (v.role === 'assistant' &&
      !v.model &&
      record(v.playback) &&
      text(v.playback.fileId) &&
      optionalText(v.playback.projectId) &&
      optionalText(v.playback.sha256) &&
      (v.playback.track === undefined ||
        (typeof v.playback.track === 'number' &&
          Number.isSafeInteger(v.playback.track) &&
          v.playback.track >= 0)) &&
      typeof v.playback.start === 'number' &&
      Number.isFinite(v.playback.start) &&
      v.playback.start >= 0 &&
      typeof v.playback.end === 'number' &&
      Number.isFinite(v.playback.end) &&
      v.playback.end > v.playback.start)) &&
  (v.transcriptSelection === undefined ||
    list(
      v.transcriptSelection,
      f => record(f) && text(f.id) && optionalText(f.sha256)
    )) &&
  (v.transcriptFiles === undefined || v.transcriptFiles === true) &&
  (v.displayEvidence === undefined || v.displayEvidence === true) &&
  (v.displayRequest === undefined || shortText(v.displayRequest, 1000)) &&
  optionalText(v.appliedToProjectId) &&
  optionalText(v.contextProjectId) &&
  (v.includedProjectDraft === undefined ||
    typeof v.includedProjectDraft === 'boolean') &&
  (v.workProducts === undefined ||
    (Array.isArray(v.workProducts) &&
      v.workProducts.length <= 12 &&
      v.workProducts.every(workProductRef))) &&
  (v.learned === undefined ||
    (Array.isArray(v.learned) &&
      v.learned.length <= 6 &&
      v.learned.every(validLearnedNote)));
const workProductRef = (v: unknown) =>
  record(v) &&
  (v.indexed === undefined || v.indexed === true) &&
  text(v.id) &&
  text(v.title) &&
  text(v.fileName) &&
  ['docx', 'pptx', 'xlsx', 'pdf', 'png'].includes(String(v.kind)) &&
  nonnegativeInteger(v.previews) &&
  typeof v.updatedAt === 'number' &&
  nonnegativeInteger(v.citations) &&
  nonnegativeInteger(v.unconfirmed) &&
  list(v.quoteMismatches, item => shortText(item, 400)) &&
  list(v.issues, item => shortText(item, 4000)) &&
  (v.inline === undefined || v.inline === true);
const thread = (v: unknown) =>
  record(v) &&
  text(v.id) &&
  text(v.title) &&
  text(v.draft) &&
  list(v.attachments, attachment) &&
  list(v.messages, message) &&
  num(v.updatedAt) &&
  optionalText(v.projectId) &&
  optionalText(v.botId) &&
  optionalText(v.taskFrom) &&
  (v.taskPosition === undefined ||
    (typeof v.taskPosition === 'number' &&
      Number.isSafeInteger(v.taskPosition) &&
      v.taskPosition >= 0)) &&
  (v.taskSequence === undefined || num(v.taskSequence)) &&
  (v.agentMode === undefined ||
    v.agentMode === 'chat' ||
    v.agentMode === 'search') &&
  (v.focusFileIds === undefined || list(v.focusFileIds, text)) &&
  optionalText(v.contextThreadId) &&
  (v.modelOverride === undefined ||
    (record(v.modelOverride) &&
      isProviderId(v.modelOverride.provider) &&
      text(v.modelOverride.model)));

function validProduction(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.name, 180) &&
    num(value.receivedAt) &&
    list(
      value.items,
      item =>
        record(item) &&
        shortText(item.name, 512) &&
        ['new', 'duplicate', 'replacement', 'missing', 'ambiguous'].includes(
          String(item.status)
        ) &&
        (item.sha256 === undefined ||
          (typeof item.sha256 === 'string' &&
            /^[0-9a-f]{64}$/i.test(item.sha256))) &&
        (item.expectedSha256 === undefined ||
          (typeof item.expectedSha256 === 'string' &&
            /^[0-9a-f]{64}$/i.test(item.expectedSha256))) &&
        (item.bates === undefined || shortText(item.bates, 160)) &&
        (item.productionPath === undefined ||
          shortText(item.productionPath, 1024)) &&
        (item.fileId === undefined || shortText(item.fileId, 128)) &&
        (item.duplicateOfFileId === undefined ||
          shortText(item.duplicateOfFileId, 128)) &&
        (item.replacesFileId === undefined ||
          shortText(item.replacesFileId, 128)) &&
        (item.unresolvedExpectation === undefined ||
          item.unresolvedExpectation === true)
    )
  );
}
function validFolders(value: unknown) {
  if (!Array.isArray(value)) return false;
  const folderIds = new Set<string>(),
    assigned = new Set<string>();
  for (const folder of value) {
    if (
      !record(folder) ||
      typeof folder.id !== 'string' ||
      !/^[-\w]{1,128}$/.test(folder.id) ||
      typeof folder.name !== 'string' ||
      !folder.name.trim() ||
      folder.name.length > 120 ||
      !Array.isArray(folder.fileIds) ||
      folderIds.has(folder.id)
    )
      return false;
    folderIds.add(folder.id);
    for (const id of folder.fileIds) {
      if (typeof id !== 'string' || !id || assigned.has(id)) return false;
      assigned.add(id);
    }
  }
  return true;
}
function validOfferDecision(value: unknown) {
  return (
    record(value) &&
    ['undecided', 'accept', 'reject', 'counter', 'questions'].includes(
      String(value.instruction)
    ) &&
    num(value.offerRevision) &&
    num(value.recordedAt) &&
    (value.recordedBy === undefined || shortText(value.recordedBy, 180)) &&
    (value.note === undefined || shortText(value.note, 2000))
  );
}
function validPleaOffer(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.title, 180) &&
    shortText(value.charges, 1200) &&
    shortText(value.custody, 1200) &&
    shortText(value.supervision, 1200) &&
    shortText(value.financial, 1200) &&
    shortText(value.conditions, 2400) &&
    shortText(value.assumptions, 4000) &&
    optionalText(value.expiresAt) &&
    (value.assumptionsConfirmedAt === undefined ||
      num(value.assumptionsConfirmedAt)) &&
    (value.clientInstruction === undefined ||
      ['undecided', 'accept', 'reject', 'counter', 'questions'].includes(
        String(value.clientInstruction)
      )) &&
    (value.revision === undefined || num(value.revision)) &&
    (value.decisionRevision === undefined || num(value.decisionRevision)) &&
    (value.decisionBy === undefined || shortText(value.decisionBy, 180)) &&
    (value.decisionAt === undefined || num(value.decisionAt)) &&
    (value.decisionNote === undefined || shortText(value.decisionNote, 2000)) &&
    (value.decisionHistory === undefined ||
      list(value.decisionHistory, validOfferDecision)) &&
    num(value.createdAt) &&
    num(value.updatedAt)
  );
}
function validSummaryApproval(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.body, 12000) &&
    shortText(value.reviewedBy, 180) &&
    num(value.approvedAt) &&
    (value.sharedAt === undefined || num(value.sharedAt))
  );
}
function validClientSummary(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.title, 180) &&
    shortText(value.body, 12000) &&
    ['draft', 'approved', 'shared-local'].includes(String(value.status)) &&
    (value.interpreterFriendly === undefined ||
      typeof value.interpreterFriendly === 'boolean') &&
    optionalText(value.reviewedBy) &&
    (value.approvedAt === undefined || num(value.approvedAt)) &&
    (value.sharedAt === undefined || num(value.sharedAt)) &&
    (value.approvalHistory === undefined ||
      list(value.approvalHistory, validSummaryApproval)) &&
    num(value.createdAt) &&
    num(value.updatedAt)
  );
}
function validRedactedPdfReference(
  value: unknown
): value is RedactedPdfReference {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.sourceFileId, 128) &&
    shortText(value.fileName, 512) &&
    typeof value.sha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(value.sha256) &&
    typeof value.originalSha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(value.originalSha256) &&
    num(value.bytes) &&
    list(
      value.includedPages,
      page =>
        typeof page === 'number' && Number.isSafeInteger(page) && page >= 1
    )
  );
}
function validAssignmentApproval(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.scopeKey, 200000) &&
    shortText(value.assignee, 180) &&
    shortText(value.role, 40) &&
    shortText(value.task, 4000) &&
    list(
      value.files,
      item =>
        record(item) &&
        shortText(item.id, 128) &&
        shortText(item.name, 4096) &&
        typeof item.sha256 === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.sha256) &&
        (item.redactedPdf === undefined ||
          validRedactedPdfReference(item.redactedPdf))
    ) &&
    (value.summary === undefined ||
      (record(value.summary) &&
        shortText(value.summary.id, 128) &&
        shortText(value.summary.title, 180) &&
        shortText(value.summary.body, 12000))) &&
    shortText(value.reviewedBy, 180) &&
    num(value.approvedAt) &&
    (value.exportedAt === undefined || num(value.exportedAt))
  );
}
function validTeamAssignment(value: unknown) {
  return (
    record(value) &&
    shortText(value.id, 128) &&
    shortText(value.assignee, 180) &&
    ['attorney', 'staff', 'investigator', 'expert', 'client'].includes(
      String(value.role)
    ) &&
    shortText(value.task, 4000) &&
    optionalText(value.dueDate) &&
    list(value.fileIds, id => shortText(id, 128)) &&
    optionalText(value.summaryId) &&
    ['assigned', 'in-progress', 'complete'].includes(String(value.status)) &&
    optionalText(value.outcome) &&
    (value.revision === undefined || num(value.revision)) &&
    (value.handoffApprovals === undefined ||
      list(value.handoffApprovals, validAssignmentApproval)) &&
    num(value.createdAt) &&
    num(value.updatedAt)
  );
}
function validRecordingPreparation(value: unknown) {
  return (
    record(value) &&
    [
      'started',
      'completed',
      'completed-with-gaps',
      'completed-with-issues',
    ].includes(String(value.status)) &&
    num(value.startedAt) &&
    num(value.updatedAt) &&
    num(value.totalRecordings) &&
    num(value.completedRecordings) &&
    (value.intervalIssues === undefined || num(value.intervalIssues)) &&
    list(
      value.gaps,
      gap =>
        record(gap) &&
        shortText(gap.fileId, 128) &&
        shortText(gap.name, 4096) &&
        shortText(gap.gap, 4000) &&
        num(gap.recordedAt)
    )
  );
}
function validReview(value: unknown) {
  if (!record(value) || !dated(value)) return false;
  return (
    (value.columns === undefined ||
      list(
        value.columns,
        col => record(col) && text(col.id) && text(col.question)
      )) &&
    (value.rows === undefined || list(value.rows, named)) &&
    (value.cells === undefined ||
      list(
        value.cells,
        cell =>
          record(cell) &&
          text(cell.fileId) &&
          text(cell.columnId) &&
          text(cell.question) &&
          text(cell.text) &&
          text(cell.model) &&
          list(
            cell.sources,
            source =>
              record(source) &&
              caseCitation(source) &&
              source.projectId === value.projectId &&
              source.sourceId === cell.fileId
          )
      ))
  );
}

function validBookmark(value: unknown, projectId: unknown) {
  return (
    record(value) &&
    text(value.id) &&
    text(value.text) &&
    num(value.savedAt) &&
    Array.isArray(value.citations) &&
    value.citations.length > 0 &&
    value.citations.every(
      c =>
        record(c) &&
        c.projectId === projectId &&
        text(c.sourceId) &&
        text(c.sourceName) &&
        text(c.locator) &&
        text(c.quote) &&
        optionalText(c.originalHash) &&
        optionalText(c.readingHash)
    )
  );
}
const validProject = (p: unknown) =>
  dated(p) &&
  record(p) &&
  optionalText(p.draft) &&
  optionalText(p.hearingTitle) &&
  optionalText(p.hearingDate) &&
  (p.reviewedExhibitIds === undefined || list(p.reviewedExhibitIds, text)) &&
  (p.lastExhibit === undefined ||
    (record(p.lastExhibit) &&
      text(p.lastExhibit.fileId) &&
      optionalText(p.lastExhibit.locator) &&
      optionalText(p.lastExhibit.threadId) &&
      (p.lastExhibit.scrollTop === undefined || num(p.lastExhibit.scrollTop)) &&
      num(p.lastExhibit.updatedAt))) &&
  (p.reviewBookmarks === undefined ||
    list(p.reviewBookmarks, b => validBookmark(b, p.id))) &&
  (p.evidenceMarks === undefined ||
    list(
      p.evidenceMarks,
      mark =>
        record(mark) &&
        text(mark.id) &&
        text(mark.fileId) &&
        text(mark.locator) &&
        text(mark.note) &&
        num(mark.createdAt) &&
        num(mark.updatedAt)
    )) &&
  optionalText(p.jurisdiction) &&
  optionalText(p.motionDraft) &&
  (p.exhibitFolders === undefined || validFolders(p.exhibitFolders)) &&
  (p.findings === undefined || list(p.findings, validFinding)) &&
  (p.productions === undefined || list(p.productions, validProduction)) &&
  (p.statementPairs === undefined ||
    list(p.statementPairs, validStatementPair)) &&
  (p.hearingExhibits === undefined ||
    list(p.hearingExhibits, validHearingExhibit)) &&
  (p.pleaOffers === undefined || list(p.pleaOffers, validPleaOffer)) &&
  (p.clientSummaries === undefined ||
    list(p.clientSummaries, validClientSummary)) &&
  (p.teamAssignments === undefined ||
    list(p.teamAssignments, validTeamAssignment)) &&
  (p.savedQueries === undefined ||
    list(
      p.savedQueries,
      entry =>
        record(entry) && shortText(entry.query, 128) && text(entry.savedAt)
    )) &&
  (p.recordingPreparation === undefined ||
    validRecordingPreparation(p.recordingPreparation)) &&
  (p.alwaysShareWithAssistant === undefined ||
    p.alwaysShareWithAssistant === true) &&
  (p.research === undefined || validResearchLibrary(p.research));
/** The shape of a matter's research library, kept small enough to save. */
const validResearchLibrary = (v: unknown) =>
  record(v) &&
  Array.isArray(v.runs) &&
  v.runs.length <= 60 &&
  v.runs.every(
    run =>
      record(run) &&
      text(run.id) &&
      typeof run.createdAt === 'number' &&
      record(run.plan) &&
      Array.isArray(run.found) &&
      Array.isArray(run.gaps) &&
      Array.isArray(run.steps) &&
      (run.memo === undefined ||
        (typeof run.memo === 'string' && run.memo.length <= 60000)) &&
      (run.background === undefined ||
        (Array.isArray(run.background) &&
          run.background.length <= 200 &&
          run.background.every(
            item =>
              record(item) &&
              typeof item.url === 'string' &&
              typeof item.title === 'string' &&
              typeof item.used === 'boolean'
          )))
  ) &&
  Array.isArray(v.authorities) &&
  v.authorities.length <= 1500 &&
  v.authorities.every(
    item =>
      record(item) &&
      text(item.key) &&
      text(item.title) &&
      typeof item.url === 'string' &&
      record(item.validity) &&
      Array.isArray(item.issues)
  ) &&
  (v.weekly === undefined || v.weekly === true) &&
  (v.lastCheckedAt === undefined || typeof v.lastCheckedAt === 'number');
const validBot = (b: unknown) =>
  named(b) &&
  record(b) &&
  (b.kind === undefined || b.kind === 'agent' || b.kind === 'research') &&
  (b.provider === undefined ||
    ['westlaw', 'courtlistener', 'lexis'].includes(String(b.provider))) &&
  optionalText(b.jurisdiction) &&
  optionalText(b.instructions) &&
  (b.color === undefined || nonnegativeInteger(b.color)) &&
  (b.shape === undefined || nonnegativeInteger(b.shape)) &&
  (b.off === undefined || b.off === true);
const validWorkflow = (w: unknown) =>
  record(w) &&
  shortText(w.id, 128) &&
  shortText(w.name, 180) &&
  shortText(w.prompt, 12000);
function validWorkspace(v: unknown): v is WorkspaceState {
  return (
    record(v) &&
    list(v.projects, validProject) &&
    list(v.files, file) &&
    list(v.reviews, validReview) &&
    list(v.bots, validBot) &&
    (v.researchOff === undefined || v.researchOff === true) &&
    (v.webResearchOff === undefined || v.webResearchOff === true) &&
    (v.removedBots === undefined || list(v.removedBots, text)) &&
    list(v.threads, thread) &&
    (v.deletedThreads === undefined || list(v.deletedThreads, thread)) &&
    (v.workflows === undefined || list(v.workflows, validWorkflow)) &&
    (v.lessons === undefined ||
      (Array.isArray(v.lessons) &&
        v.lessons.length <= MAX_LESSONS &&
        list(v.lessons, validLesson))) &&
    (v.researchMemoryOff === undefined || v.researchMemoryOff === true) &&
    (v.researchMemory === undefined ||
      (Array.isArray(v.researchMemory) &&
        v.researchMemory.length <= MAX_EXPERIENCES &&
        v.researchMemory.every(validExperience))) &&
    (v.learningOff === undefined || v.learningOff === true) &&
    list(v.quickActions, text) &&
    (v.auditLog === undefined ||
      (Array.isArray(v.auditLog) &&
        v.auditLog.length <= 1000 &&
        list(v.auditLog, auditEvent)))
  );
}
/** What was left out of a saved workspace that could only be read in part. */
export type SetAside = { label: string; count: number }[];
/**
 * Keeps every saved item that can still be read when a few cannot, instead
 * of refusing the whole workspace. Returns undefined if even that fails.
 */
function salvageWorkspace(v: unknown) {
  if (
    !record(v) ||
    Array.isArray(v) ||
    !Array.isArray(v.projects) ||
    !Array.isArray(v.files) ||
    !Array.isArray(v.threads)
  )
    return undefined;
  const setAside: SetAside = [];
  const keep = (
    value: unknown,
    check: (item: unknown) => boolean,
    label: string
  ) => {
    if (!Array.isArray(value)) return [];
    const kept = value.filter(check);
    if (kept.length < value.length)
      setAside.push({ label, count: value.length - kept.length });
    return kept;
  };
  const candidate = {
    ...v,
    projects: keep(
      v.projects.map(project => {
        if (!record(project) || project.reviewBookmarks === undefined)
          return project;
        const marks = keep(
          project.reviewBookmarks,
          b => validBookmark(b, project.id),
          'review bookmark'
        );
        if (!Array.isArray(project.reviewBookmarks))
          setAside.push({ label: 'review bookmark', count: 1 });
        return { ...project, reviewBookmarks: marks };
      }),
      validProject,
      'matter'
    ),
    files: keep(v.files, file, 'file'),
    reviews: keep(v.reviews, validReview, 'review'),
    bots: keep(v.bots, validBot, 'research bot'),
    threads: keep(v.threads, thread, 'chat'),
    deletedThreads:
      v.deletedThreads === undefined
        ? undefined
        : keep(v.deletedThreads, thread, 'deleted chat'),
    workflows:
      v.workflows === undefined
        ? undefined
        : keep(v.workflows, validWorkflow, 'workflow'),
    quickActions: keep(v.quickActions, text, 'quick action'),
    lessons:
      v.lessons === undefined
        ? undefined
        : keep(v.lessons, validLesson, 'remembered preference').slice(
            -MAX_LESSONS
          ),
    researchMemoryOff:
      v.researchMemoryOff === true ? (true as const) : undefined,
    researchMemory:
      v.researchMemory === undefined
        ? undefined
        : keep(v.researchMemory, validExperience, 'research memory').slice(
            0,
            MAX_EXPERIENCES
          ),
    learningOff: v.learningOff === true ? (true as const) : undefined,
    auditLog:
      v.auditLog === undefined
        ? undefined
        : keep(v.auditLog, auditEvent, 'activity record').slice(-1000),
  };
  return validWorkspace(candidate) ? { state: candidate, setAside } : undefined;
}
/**
 * Reads a saved workspace. A workspace with a few unreadable items is
 * restored without them; `setAside` says what was left out.
 */
export function restoreWorkspaceParts(raw: string | null): {
  state: WorkspaceState;
  setAside: SetAside;
} {
  if (raw === null) return { state: emptyWorkspace(), setAside: [] };
  const v: unknown = JSON.parse(raw);
  if (validWorkspace(v)) return { state: migrateWorkspace(v), setAside: [] };
  const salvaged = salvageWorkspace(v);
  if (salvaged)
    return {
      state: migrateWorkspace(salvaged.state),
      setAside: salvaged.setAside,
    };
  throw new Error('Unrecognized local workspace');
}
export function restoreWorkspace(raw: string | null): WorkspaceState {
  return restoreWorkspaceParts(raw).state;
}
function migrateWorkspace(v: WorkspaceState): WorkspaceState {
  {
    const workspace = v as Omit<WorkspaceState, 'projects'> & {
      projects: (WorkspaceState['projects'][number] & {
        reviewedFileIds?: unknown;
      })[];
    };
    const migrated: WorkspaceState = {
      ...workspace,
      projects: workspace.projects.map(project => {
        if (project.reviewedFileIds === undefined) return project;
        const copy = { ...project };
        delete copy.reviewedFileIds;
        return copy;
      }),
    };

    if (
      migrated.quickActions.length === previousDefaultActions.length &&
      previousDefaultActions.every(
        (action, index) => action === migrated.quickActions[index]
      )
    ) {
      return { ...migrated, quickActions: [...QUICK_ACTIONS] };
    }
    return migrated;
  }
}

export function routeHash(route: ShellRoute) {
  const query = new URLSearchParams();
  for (const key of ['id', 'projectId', 'botId', 'resumeFileId'] as const) {
    if (route[key]) query.set(key, route[key]);
  }
  if (route.locator) query.set('locator', route.locator.slice(0, 240));
  if (route.section === 'presentation' && route.lease)
    query.set('lease', route.lease.slice(0, 64));
  if (route.section === 'presentation' && route.presentationKind)
    query.set('presentationKind', route.presentationKind);
  if (route.section === 'presentation' && route.pdfPages !== undefined)
    query.set('pdfPages', String(route.pdfPages));
  if (route.section === 'library' && route.id && route.details)
    query.set('details', '1');
  if (route.tab) query.set('tab', route.tab.slice(0, 32));
  const suffix = query.toString();
  return '#/' + route.section + (suffix ? '?' + suffix : '');
}

export function readRoute(hash: string): ShellRoute {
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  const section =
    path === 'tools' || path === 'settings' || path === 'presentation'
      ? path
      : (SECTIONS.find(s => s === path) ?? 'assistant');
  const params = new URLSearchParams(query);
  const route: ShellRoute = { section };
  if (section === 'tools')
    return params.get('tab') === 'video' ? { section, tab: 'video' } : route;
  for (const key of ['id', 'projectId', 'botId', 'resumeFileId'] as const) {
    const value = params.get(key);
    if (value) route[key] = value;
  }
  const locator = params.get('locator');
  if (locator) route.locator = locator.slice(0, 240);
  const lease = params.get('lease');
  if (section === 'presentation' && lease) route.lease = lease.slice(0, 64);
  const presentationKind = params.get('presentationKind');
  if (
    section === 'presentation' &&
    (presentationKind === 'pdf' ||
      presentationKind === 'audio' ||
      presentationKind === 'video')
  )
    route.presentationKind = presentationKind;
  const pdfPages = Number(params.get('pdfPages'));
  if (
    section === 'presentation' &&
    Number.isSafeInteger(pdfPages) &&
    pdfPages > 0
  )
    route.pdfPages = pdfPages;
  if (section === 'library' && route.id && params.get('details') === '1')
    route.details = true;
  const tab = params.get('tab');
  if (tab) route.tab = tab.slice(0, 32);
  return route;
}
