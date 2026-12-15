export type HearingExportItem = {
  fileId: string;
  digest: string;
  status: 'admitted';
} & (
  | { mode: 'page'; page: number }
  | { mode: 'interval'; start: number; end: number; track?: number }
  | { mode: 'frame'; start: number; track?: number }
);

export type TeamPacketExhibit = {
  id: string;
  name: string;
  sha256: string;
  redactedPdf?: RedactedPdfReference;
};
export type TeamPacketRequest = {
  projectId: string;
  assignee: string;
  role: string;
  task: string;
  exhibits: TeamPacketExhibit[];
  summary?: { id?: string; title: string; body: string };
};

export type SourceStatus =
  | 'ready'
  | 'partial'
  | 'no-text'
  | 'unsupported'
  | 'failed';
export const sourceFormats = [
  'pdf',
  'docx',
  'text',
  'spreadsheet',
  'container',
  'image',
  'other',
] as const;
export type SourceFormat = (typeof sourceFormats)[number];
export type ImageOcrStatus =
  | SourceStatus
  | 'pending'
  | 'changed'
  | 'unavailable';
export type EvidenceRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type DocumentReading = {
  version: 1;
  readingId: string;
  previousReadingId?: string;
  review?: { decision: 'confirmed' | 'pending'; at: number };
  originalSha256?: string;
  provider: string;
  model: string;
  promptVersion: string;
  processedAt: number;
  state: 'machine' | 'uncertain' | 'conflict';
  reasons?: string[];
  transforms: string[];
  regions?: EvidenceRegion[];
};
export type DocumentHistoryEntry = {
  reading: DocumentReading;
  passages: DiscoveryPassage[];
  comparison?: string;
};
export type DiscoveryPassage = {
  /** Provider label before local per-turn voice estimation. */
  originalSpeaker?: string;
  suggestedVoice?: string;
  speechAnchors?: { offset: number; seconds: number }[];
  /** Query-only projection. Null means no whole, aligned words in the interval. */
  speechSlice?: { start: number; end: number; text: string } | null;
  reading?: DocumentReading;
  locator: string;
  text: string;
  visualRegion?: EvidenceRegion;
  exactHit?: { start: number; end: number };
};
export function validEvidenceRegion(value: unknown): value is EvidenceRegion {
  if (value === null || typeof value !== 'object') return false;
  const region = value as Record<string, unknown>;
  const numbers = ['x', 'y', 'width', 'height'].map(key => region[key]);
  if (
    !numbers.every(
      number => typeof number === 'number' && Number.isFinite(number)
    )
  )
    return false;
  const [x, y, width, height] = numbers as number[];
  return (
    x >= 0 &&
    y >= 0 &&
    width > 0 &&
    height > 0 &&
    x + width <= 1.000001 &&
    y + height <= 1.000001
  );
}
export function advanceTextLocation(
  { line, column }: { line: number; column: number },
  text: string
) {
  let last = -1;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    line++;
    last = match.index + match[0].length;
  }
  const tail = last < 0 ? text : text.slice(last);
  return {
    line,
    column:
      (last < 0 ? column : 1) +
      tail.length -
      (tail.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0),
  };
}
export function textLocationLabel({
  line,
  column,
}: {
  line: number;
  column: number;
}) {
  return `Line ${line}, column ${column}`;
}
export function caseExactTermsForFile(terms: string[], filename: string) {
  const name = filename.toLowerCase();
  const stem = name.replace(/\.[^.]+$/, '');
  return terms.filter(term => {
    const value = term.toLowerCase();
    return value !== name && value !== stem;
  });
}
export const caseQueryLimits = {
  terms: 32,
  exact: 8,
  termLength: 256,
} as const;

export function caseExactPatterns(terms: string[]) {
  return terms.map(term => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phrase = /\s/.test(term);
    const edge = phrase ? '\\p{L}\\p{N}' : '\\p{L}\\p{N}_/-';
    const flexible = escaped
      .replace(/\\\.|[/_-]/g, () => '[\\s./_-]+')
      .replace(/\s+/g, '\\s+');
    return new RegExp(
      '(?<![' +
        edge +
        '])' +
        (phrase ? '' : '(?<![' + edge + ']\\.)') +
        flexible +
        '(?![' +
        edge +
        ']' +
        (phrase ? '' : '|\\.[' + edge + ']') +
        ')',
      'iu'
    );
  });
}
export type PdfWithheldKind = 'redacted' | 'blank';
export type PdfCoverage = {
  state: 'indexing' | 'complete' | 'stopped';
  pages: number | null;
  checked: number;
  searchable: number;
  gaps: [first: number, last: number][];
  failedPages?: number[];
  reviewPages?: number[];
  problem?: 'password' | 'corrupt';
  /** Pages with no text whose image is a solid redaction block. */
  redacted?: [first: number, last: number][];
  /** Pages with no text whose image is plain paper. */
  blank?: [first: number, last: number][];
  /** Older gap pages were checked for redaction or blank paper. */
  gapsClassified?: true;
};
export function pdfRangeCount(ranges: [number, number][] | undefined) {
  return (ranges ?? []).reduce(
    (sum, [first, last]) => sum + last - first + 1,
    0
  );
}
/** Pages that hold no content to search: fully redacted or blank. */
export function pdfWithheldPages(coverage: PdfCoverage) {
  return pdfRangeCount(coverage.redacted) + pdfRangeCount(coverage.blank);
}
/** A note on transcription quality does not imply a missing page. */
export function accountedPdf(coverage?: PdfCoverage) {
  return (
    !!coverage &&
    coverage.state === 'complete' &&
    !!coverage.pages &&
    !coverage.problem &&
    !coverage.failedPages?.length &&
    !coverage.gaps.length &&
    coverage.searchable + pdfWithheldPages(coverage) === coverage.pages
  );
}
export function pdfProcessedThrough(coverage: PdfCoverage) {
  return coverage.checked + (coverage.failedPages?.length ?? 0);
}
export type TextMatch = DiscoveryPassage & { before: string; after: string };
export type TextFindResult = { matches: TextMatch[]; limited: boolean };
export type PhoneMessage = {
  locator: string;
  sender: string;
  recipient: string;
  timestamp: string;
  thread: string;
  id: string;
  body: string;
  status: string;
  reply: string;
  attachment: string;
};
export type PhoneQuery = { start: number; search: string; thread: string };
export type PhonePage = {
  messages: PhoneMessage[];
  threads: string[];
  total: number;
  omitted: number;
};
export type TextPage = DiscoveryPassage & {
  page: number;
  pages: number;
  offset: number;
  citation?: string;
};
export const TEXT_INDEX_THRESHOLD = 2_000_000;
export function usesTextIndex(file: {
  sourceFormat?: SourceFormat;
  size?: number;
  name?: string;
}) {
  return (
    file.sourceFormat === 'text' &&
    ((file.size ?? 0) > TEXT_INDEX_THRESHOLD ||
      !!(file.name && delimitedDelimiter(file.name)))
  );
}
export function isPlainTextExhibit(file: {
  sourceFormat?: SourceFormat;
  name: string;
}) {
  return file.sourceFormat === 'text' && /\.txt$/i.test(file.name);
}
export function isTextLineLocator(locator?: string) {
  return !!locator && /^Lines? \d+(?:, column \d+)?$/i.test(locator);
}
export function isTextRowLocator(locator?: string) {
  return !!locator && /^Row \d+$/i.test(locator);
}
export function delimitedDelimiter(name: string) {
  if (/\.csv$/i.test(name)) return ',';
  if (/\.tsv$/i.test(name)) return '\t';
  return undefined;
}
export type ProductionItemStatus =
  | 'new'
  | 'duplicate'
  | 'replacement'
  | 'missing'
  | 'ambiguous';
export type ProductionItem = {
  name: string;
  productionPath?: string;
  status: ProductionItemStatus;
  sha256?: string;
  expectedSha256?: string;
  bates?: string;
  fileId?: string;
  duplicateOfFileId?: string;
  replacesFileId?: string;
  unresolvedExpectation?: true;
};
export type ProductionBatch = {
  id: string;
  name: string;
  receivedAt: number;
  items: ProductionItem[];
};
export type DiscoveryFile = {
  id: string;
  projectId: string;
  name: string;
  size: number;
  updatedAt: number;
  sourceFormat: SourceFormat;
  sourceStatus: SourceStatus;
  passageCount: number;
  originalStorage?: 'linked';
  sha256?: string;
  bates?: string;
  productionPath?: string;
  productionId?: string;
  productionName?: string;
  receivedAt?: number;
  replacesFileId?: string;
  imageOcr?: ImageOcrStatus;
  imageOcrVersion?: number;
  pdfCoverage?: PdfCoverage;
  textIndexed?: true;
  recordingProgress?: { done: number; total: number };
  coverageNotes?: string[];
};
export type PdfPreview = {
  width: number;
  height: number;
  page: number;
  pages: number;
  rgba: Uint8Array;
};
export type RedactedPdfRegion = {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  terms: number;
};
export type RedactedPdfPreview = {
  id: string;
  fileName: string;
  sha256: string;
  originalSha256: string;
  includedPages: number[];
  redactionCount: number;
  regions: RedactedPdfRegion[];
  extractedText: string;
  previews: { page: number; width: number; height: number; png: string }[];
};
export type RedactedPdfSave = {
  path: string;
  fileName: string;
  sha256: string;
  bytes: number;
};
export type RedactedPdfReference = {
  id: string;
  sourceFileId: string;
  fileName: string;
  sha256: string;
  bytes: number;
  originalSha256: string;
  includedPages: number[];
};
export type RedactedPdfDerivative = RedactedPdfReference & {
  path: string;
  createdAt: number;
};
export type DiscoveryContent = Pick<
  DiscoveryFile,
  'id' | 'name' | 'projectId' | 'sha256'
> & {
  passages: DiscoveryPassage[];
  sourceStatus?: SourceStatus;
  pdfCoverage?: PdfCoverage;
  textLocations?: number;
  coverageNotes?: string[];
};
export type PortableReport = {
  projectId: string;
  originals: number;
  missing: string[];
  checksum: string;
};
export type OriginalLinkBackup = {
  file: DiscoveryFile;
  original: { path: string; sha256: string };
};
export type DiscoveryResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; originalState?: 'changed' | 'unavailable' };
/**
 * Progress of one import while files are linked. Files that are skipped or
 * already in the project count as done; bytes count the originals read so far
 * to confirm their fingerprints.
 */
export type ImportProgress = {
  projectId: string;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
};
export interface DiscoveryBridge {
  /** The matter counsel has open: its PDFs are read before other matters'. */
  focus?(projectId: string): Promise<DiscoveryResult<boolean>>;
  onFileUpdated?(listener: (file: DiscoveryFile) => void): () => void;
  onImportProgress?(listener: (progress: ImportProgress) => void): () => void;
  reviewDocumentReading?(
    projectId: string,
    fileId: string,
    page: number | undefined,
    readingId: string,
    decision: 'confirmed' | 'pending'
  ): Promise<DiscoveryResult<DiscoveryFile>>;
  readDocumentHistory?(
    projectId: string,
    fileId: string,
    page?: number
  ): Promise<DiscoveryResult<DocumentHistoryEntry[]>>;
  retryPdf?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<DiscoveryFile>>;
  indexText?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<DiscoveryFile>>;
  textPage?(
    projectId: string,
    fileId: string,
    target: number | string
  ): Promise<DiscoveryResult<TextPage>>;
  copyTextCitation?(
    projectId: string,
    fileId: string,
    target: number | string
  ): Promise<DiscoveryResult<boolean>>;
  findText?(
    projectId: string,
    fileId: string,
    query: string,
    mode?: 'identifier'
  ): Promise<DiscoveryResult<TextFindResult>>;
  prepareRedactedPdf?(
    projectId: string,
    fileId: string,
    input: { pages: string; terms: string[] }
  ): Promise<DiscoveryResult<RedactedPdfPreview>>;
  saveRedactedPdf?(
    projectId: string,
    fileId: string,
    previewId: string
  ): Promise<DiscoveryResult<RedactedPdfSave | false>>;
  listRedactedPdfs?(
    projectId: string,
    fileId?: string
  ): Promise<DiscoveryResult<RedactedPdfDerivative[]>>;
  cancelPreview?(id: string): Promise<void>;
  openPdf?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<boolean>>;
  saveOriginal?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<boolean>>;
  exportHearing?(
    projectId: string,
    items: HearingExportItem[],
    requestId: string
  ): Promise<DiscoveryResult<string | false>>;
  exportTeamPacket?(
    request: TeamPacketRequest
  ): Promise<DiscoveryResult<string | false>>;
  removeLink?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<boolean>>;
  /** Remove a matter and everything Ordin prepared for it. */
  deleteProject?(projectId: string): Promise<DiscoveryResult<boolean>>;
  verifyOriginal?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<'current' | 'changed' | 'unavailable'>>;
  /** Check a saved search hit. A recent verification may be reused on stable originals. */
  verifyForQuery?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<'current' | 'changed' | 'unavailable'>>;
  originalDigest?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<string>>;
  saveText?(name: string, text: string): Promise<DiscoveryResult<boolean>>;
  savePortableProject?(
    text: string,
    passphrase: string
  ): Promise<DiscoveryResult<PortableReport | false>>;
  preparePortableRestore?(
    passphrase: string
  ): Promise<
    DiscoveryResult<
      { token: string; text: string; report: PortableReport } | false
    >
  >;
  finishPortableRestore?(
    token: string,
    publish: boolean | 'confirm'
  ): Promise<DiscoveryResult<boolean>>;
  saveWorkspaceBackup?(
    name: string,
    text: string
  ): Promise<DiscoveryResult<boolean>>;
  pdfPage?(
    projectId: string,
    fileId: string,
    page: number,
    detail?: 'low' | 'high',
    requestId?: string
  ): Promise<DiscoveryResult<PdfPreview>>;
  exportOriginalLink?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<OriginalLinkBackup>>;
  restoreOriginalLink?(
    projectId: string,
    fileId: string,
    link: OriginalLinkBackup
  ): Promise<DiscoveryResult<'restored' | 'existing' | 'conflict'>>;
  relinkOriginal?(
    projectId: string,
    fileId: string
  ): Promise<DiscoveryResult<boolean | 'canceled'>>;
  /** Import native File objects supplied by the user without a second picker. */
  importSelection?(
    projectId: string,
    files: File[]
  ): ReturnType<DiscoveryBridge['chooseFiles']>;
  chooseFiles(
    projectId: string,
    mode?: 'files' | 'folder'
  ): Promise<
    DiscoveryResult<{
      files: DiscoveryFile[];
      skipped: string[];
      production?: ProductionBatch;
    }>
  >;
  list(projectId: string): Promise<DiscoveryResult<DiscoveryFile[]>>;
  read(
    projectId: string,
    fileId: string,
    interval?: { start: number; end: number }
  ): Promise<DiscoveryResult<DiscoveryContent>>;
  phoneMessages?(
    projectId: string,
    fileId: string,
    query: PhoneQuery
  ): Promise<DiscoveryResult<PhonePage | null>>;
  readForQuery?(
    projectId: string,
    fileId: string,
    searchTerms: string[],
    exactTerms?: string[],
    page?: number
  ): Promise<DiscoveryResult<DiscoveryContent>>;
}
declare global {
  interface Window {
    ordinDiscovery?: DiscoveryBridge;
  }
}
