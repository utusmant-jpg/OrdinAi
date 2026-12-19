import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  advanceTextLocation,
  caseExactPatterns,
  caseExactTermsForFile,
  delimitedDelimiter,
  type DiscoveryContent,
  type DiscoveryFile,
  type DiscoveryPassage,
  type DocumentHistoryEntry,
  type ImportProgress,
  isPlainTextExhibit,
  type OriginalLinkBackup,
  type PdfCoverage,
  pdfProcessedThrough,
  type PdfWithheldKind,
  pdfWithheldPages,
  type ProductionItem,
  type RedactedPdfDerivative,
  type SourceFormat,
  sourceFormats,
  type TextPage,
  usesTextIndex,
} from '../../shared/ordin-discovery';
import {
  recordingCoverageLocator,
  recordingInspectionErrorLocator,
} from '../../shared/ordin-recordings';
import {
  legacyTranscript,
  readIndexedSpeech,
} from '../evidence/indexed-transcript';
import {
  readRecordingIndexData,
  readRecordingSummary,
  recordingCoverageNote,
} from '../evidence/recording-journal';
import { comparisonFor, flagReading } from './document-reading';
import {
  type ExtractedSource,
  MAX_PARSE_BYTES,
  sourceFormat,
  validPassages,
} from './limits';
import { hashOriginal, openOriginalFile, OriginalError } from './original';
import { unusableReading } from './reading-quality';
import {
  PDF_CHECKPOINT_PAGES,
  PDF_FAST_BATCH_PAGES,
  type PdfIndexBatch,
  PdfInputError,
} from './run-pdf-worker';
import {
  findText,
  readTextPage,
  textCandidates,
  textRowAtLine,
} from './text-index';
import { buildTextIndexFile, buildTextRowIndexFile } from './text-index-build';
import { scanFindText, scanTextCandidates } from './text-scan';

type Extract = (
  format: SourceFormat,
  filename: string
) => Promise<ExtractedSource>;
type OriginalLink = { path: string; sha256: string };
type RecordFile = {
  original?: OriginalLink;
  file: DiscoveryFile;
  version: string;
  sha256?: string;
  pdfBatches?: (number | `retry-${number}`)[];
  pdfPassageCount?: number;
  visionIndex?: 1;
  legacyPrimary?: true;
  visionPages?: Record<string, string>;
  excludedReadings?: Record<string, string>;
  checkedReadings?: 1;
  documentReviews?: {
    readingId: string;
    originalSha256: string;
    page?: number;
    at: number;
    decision: 'confirmed' | 'pending';
  }[];
};
type IndexPdf = (
  filename: string,
  first: number,
  count: number
) => Promise<PdfIndexBatch>;
const pdfPendingName = 'pdf-pending.json';
const ATOMIC_RENAME_RETRY_MS = [25, 50, 100, 200, 400];
const retryableRenameCodes = new Set(['EACCES', 'EBUSY', 'EPERM']);

function ioErrorCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)
    ? code
    : undefined;
}

function isPdfBatch(
  batch: PdfIndexBatch,
  first: number,
  knownPages: number | null,
  count: number
) {
  const expected = Math.min(count, batch?.pages - first + 1);
  return (
    Number.isSafeInteger(batch?.pages) &&
    batch.pages >= first &&
    (knownPages === null || knownPages === batch.pages) &&
    Array.isArray(batch.results) &&
    (batch.results.length === expected ||
      (count === PDF_FAST_BATCH_PAGES &&
        batch.timeLimited === true &&
        batch.results.length >= PDF_CHECKPOINT_PAGES &&
        batch.results.length < expected)) &&
    batch.results.every(
      (page, i) =>
        page?.page === first + i &&
        ('processingFailed' in page
          ? page.processingFailed === true
          : typeof page.unreadable === 'boolean' &&
            Array.isArray(page.passages) &&
            (!page.passages.length || validPassages(page.passages)))
    )
  );
}

const initialCoverage = (): PdfCoverage => ({
  state: 'indexing',
  pages: null,
  checked: 0,
  searchable: 0,
  gaps: [],
});
function visualInventory(
  pages: number,
  processed: Record<string, string> = {}
): PdfCoverage {
  const gaps: PdfCoverage['gaps'] = [];
  let next = 1;
  let searchable = 0;
  for (const key of Object.keys(processed)) {
    const page = Number(key);
    if (!Number.isSafeInteger(page) || page < next || page > pages)
      throw new Error('Invalid indexed page');
    if (page > next) gaps.push([next, page - 1]);
    next = page + 1;
    searchable++;
  }
  if (next <= pages) gaps.push([next, pages]);
  return {
    state: 'complete',
    pages,
    checked: pages,
    searchable,
    gaps,
    gapsClassified: true,
  };
}
function finishPdfCoverage(coverage: PdfCoverage) {
  return coverage.failedPages?.length ? 'stopped' : 'complete';
}
function addPdfGap(gaps: PdfCoverage['gaps'], page: number) {
  const next = gaps.findIndex(([, last]) => last >= page - 1);
  if (next === -1) {
    gaps.push([page, page]);
    return;
  }
  const gap = gaps[next];
  if (page < gap[0] - 1) {
    gaps.splice(next, 0, [page, page]);
    return;
  }
  gap[0] = Math.min(gap[0], page);
  gap[1] = Math.max(gap[1], page);
  if (gaps[next + 1]?.[0] === gap[1] + 1) {
    gap[1] = gaps[next + 1][1];
    gaps.splice(next + 1, 1);
  }
}
function pdfSourceStatus(coverage: PdfCoverage, passageCount: number) {
  if (
    coverage.state === 'complete' &&
    coverage.searchable + pdfWithheldPages(coverage) === coverage.pages &&
    !coverage.gaps.length &&
    !coverage.reviewPages?.length
  )
    return 'ready';
  if (passageCount > 0) return 'partial';
  return coverage.state === 'complete' ? 'no-text' : 'failed';
}
function combinePdfText(indexed: string, saved: string) {
  return indexed === saved ? indexed : indexed + '\n' + saved;
}
const fileIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const textIndexName = 'text-index-v1.bin';
const textRowIndexName = 'text-rows-v1.bin';
export function validProjectId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  );
}
function publicName(filename: string) {
  return (
    path
      .basename(filename)
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '_')
      .slice(0, 512) || 'Untitled file'
  );
}

function productionKey(name: string) {
  return name.trim().toLocaleLowerCase();
}
function validRedactedDerivative(
  value: unknown,
  sourceFileId?: string
): value is RedactedPdfDerivative {
  if (value === null || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const hash = (entry: unknown) =>
    typeof entry === 'string' && /^[0-9a-f]{64}$/i.test(entry);
  return (
    typeof item.id === 'string' &&
    fileIdPattern.test(item.id) &&
    typeof item.sourceFileId === 'string' &&
    fileIdPattern.test(item.sourceFileId) &&
    (!sourceFileId || item.sourceFileId === sourceFileId) &&
    typeof item.fileName === 'string' &&
    item.fileName.length > 0 &&
    item.fileName.length <= 512 &&
    path.basename(item.fileName) === item.fileName &&
    typeof item.path === 'string' &&
    path.isAbsolute(item.path) &&
    path.basename(item.path) === item.fileName &&
    hash(item.sha256) &&
    hash(item.originalSha256) &&
    Number.isSafeInteger(item.bytes) &&
    Number(item.bytes) > 0 &&
    Number(item.bytes) <= 500_000_000 &&
    Array.isArray(item.includedPages) &&
    item.includedPages.length <= 1000 &&
    item.includedPages.every(
      page => Number.isSafeInteger(page) && Number(page) >= 1
    ) &&
    Number.isFinite(item.createdAt)
  );
}
type ProductionExpected = {
  name: string;
  productionPath?: string;
  sha256?: string;
  bates?: string;
};
type ProductionInput = {
  filename: string;
  name: string;
  productionPath: string;
};
type ExistingProductionFile = {
  file: DiscoveryFile;
  sha256?: string;
  removed?: boolean;
};
type ProductionManifest = {
  name?: string;
  receivedAt?: number;
  expected: ProductionExpected[];
  error?: string;
};
/** A file the import leaves out, with the plain reason shown to the user. */
class ImportSkip extends Error {}
/** Originals read and fingerprinted at once while an import is in progress. */
const importLookahead = 3;
// Limit open descriptors even when a production contains many thousands of
// exhibits. Preserve directory order for deterministic duplicate handling.
async function mapMetadata<T, R>(items: T[], read: (item: T) => Promise<R>) {
  const rows: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      rows[index] = await read(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, 16) }, worker));
  return rows;
}

/**
 * Tracks files finished and bytes read for one import. Sizes come from a quick
 * look at each file before reading starts, so the total is known up front.
 */
async function importProgress(
  projectId: string,
  inputs: ProductionInput[],
  listener?: (progress: ImportProgress) => void
) {
  const sizes = listener
    ? await mapMetadata(inputs, input =>
        stat(input.filename).then(
          info => (info.isFile() ? info.size : 0),
          () => 0
        )
      )
    : [];
  const read = inputs.map(() => 0);
  const state: ImportProgress = {
    projectId,
    filesDone: 0,
    filesTotal: inputs.length,
    bytesDone: 0,
    bytesTotal: sizes.reduce((sum, size) => sum + size, 0),
  };
  const report = () => {
    try {
      listener?.({ ...state });
    } catch {
      // Progress display must never interrupt linking the originals.
    }
  };
  const advance = (index: number, bytes: number) => {
    const next = Math.min(bytes, sizes[index] ?? 0);
    if (next <= read[index]) return false;
    state.bytesDone += next - read[index];
    read[index] = next;
    return true;
  };
  report();
  return {
    read(index: number, bytes: number) {
      if (listener && advance(index, bytes)) report();
    },
    finish(index: number) {
      if (!listener) return;
      advance(index, sizes[index] ?? 0);
      state.filesDone++;
      report();
    },
  };
}
const productionManifestNames = new Set([
  'production-manifest.json',
  'ordin-production.json',
]);
function normalizeProductionPath(value: string) {
  return value
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part && part !== '.')
    .join('/');
}
export function productionPathContained(root: string, candidate: string) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative))
  );
}
async function productionInputsForPath(
  input: string
): Promise<ProductionInput[]> {
  const resolved = await realpath(input);
  const info = await stat(resolved);
  if (!info.isDirectory()) {
    const name = publicName(resolved);
    return [{ filename: resolved, name, productionPath: name }];
  }
  const output: ProductionInput[] = [];
  const walk = async (directory: string) => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(filename);
      else if (entry.isFile()) {
        const productionPath = normalizeProductionPath(
          path.relative(resolved, filename)
        );
        output.push({
          filename,
          name: publicName(filename),
          productionPath: productionPath || publicName(filename),
        });
      }
    }
  };
  await walk(resolved);
  return output;
}
function expectedProductionPath(item: ProductionExpected) {
  return normalizeProductionPath(item.productionPath ?? item.name);
}
function fileProductionPath(file: DiscoveryFile) {
  return normalizeProductionPath(file.productionPath ?? file.name);
}
async function readProductionManifest(filename: string) {
  if (!productionManifestNames.has(path.basename(filename).toLocaleLowerCase()))
    return undefined;
  try {
    // Bound memory before reading a mislabeled media file as JSON.
    const maxBytes = 16 * 1024 * 1024;
    const input = await openOriginalFile(filename);
    let text: string;
    try {
      if (input.size > maxBytes)
        return {
          expected: [],
          error: 'Split this manifest into files under 16 MiB.',
        };
      text = await input.handle.readFile('utf8');
      await input.check();
    } finally {
      await input.handle.close();
    }
    const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('not an object');
    const root = data as Record<string, unknown>;
    const rows = Array.isArray(root.expected)
      ? root.expected
      : Array.isArray(root.files)
        ? root.files
        : undefined;
    if (!rows) throw new Error('invalid expected files');
    const expected: ProductionExpected[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row))
        throw new Error('invalid expected file');
      const item = row as Record<string, unknown>;
      if (
        typeof item.name !== 'string' ||
        !item.name.trim() ||
        item.name.length > 512 ||
        (item.path !== undefined &&
          (typeof item.path !== 'string' ||
            !item.path.trim() ||
            item.path.length > 1024 ||
            normalizeProductionPath(item.path).split('/').includes('..'))) ||
        (item.path === undefined &&
          typeof item.name === 'string' &&
          (item.name.includes('/') || item.name.includes('\\')) &&
          normalizeProductionPath(item.name).split('/').includes('..')) ||
        (item.sha256 !== undefined &&
          (typeof item.sha256 !== 'string' ||
            !/^[0-9a-f]{64}$/i.test(item.sha256))) ||
        (item.bates !== undefined &&
          (typeof item.bates !== 'string' || item.bates.length > 160))
      )
        throw new Error('invalid expected file');
      expected.push({
        name: item.name,
        ...(typeof item.path === 'string'
          ? { productionPath: normalizeProductionPath(item.path) }
          : item.name.includes('/') || item.name.includes('\\')
            ? { productionPath: normalizeProductionPath(item.name) }
            : {}),
        ...(typeof item.sha256 === 'string'
          ? { sha256: item.sha256.toLocaleLowerCase() }
          : {}),
        ...(typeof item.bates === 'string' ? { bates: item.bates } : {}),
      });
    }
    const date =
      typeof root.receivedAt === 'number' && Number.isFinite(root.receivedAt)
        ? root.receivedAt
        : typeof root.receivedAt === 'string'
          ? Date.parse(root.receivedAt)
          : undefined;
    return {
      name:
        typeof root.production === 'string' && root.production.trim()
          ? root.production.slice(0, 180)
          : typeof root.name === 'string' && root.name.trim()
            ? root.name.slice(0, 180)
            : undefined,
      receivedAt: date && Number.isFinite(date) ? date : undefined,
      expected,
    } satisfies ProductionManifest;
  } catch {
    return { expected: [], error: 'Production manifest could not be read.' };
  }
}

function nonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validOriginalLinkBackup(
  value: unknown,
  projectId: string,
  id: string
): value is OriginalLinkBackup {
  if (!value || typeof value !== 'object') return false;
  const link = value as OriginalLinkBackup;
  const file = link.file;
  return (
    !!file &&
    file.projectId === projectId &&
    file.id === id &&
    typeof file.name === 'string' &&
    file.name.length > 0 &&
    file.name.length <= 512 &&
    nonnegativeSafeInteger(file.size) &&
    Number.isFinite(file.updatedAt) &&
    sourceFormats.includes(file.sourceFormat) &&
    ['ready', 'partial', 'no-text', 'unsupported', 'failed'].includes(
      file.sourceStatus
    ) &&
    nonnegativeSafeInteger(file.passageCount) &&
    !!link.original &&
    path.isAbsolute(link.original.path) &&
    /^[\da-f]{64}$/.test(link.original.sha256)
  );
}

/**
 * PDF reader lanes for a computer with this many cores: one core stays free
 * for the app on small machines, two on larger ones (recordings and photos
 * are checked locally too), and never more than five.
 */
export function pdfLaneCount(cores: number) {
  return Math.max(1, cores <= 4 ? cores - 1 : Math.min(5, cores - 2));
}

export class DiscoveryStore {
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * PDFs are read in a few parallel lanes. Each batch runs in its own
   * process, so a 140-page scanned warrant no longer holds every other PDF
   * behind it. One core stays free
   * for the app itself.
   */
  private readonly pdfLanes = pdfLaneCount(
    os.availableParallelism?.() ?? os.cpus().length
  );
  private pdfRunning = 0;
  private readonly pdfWaiting: { projectId: string; start: () => void }[] = [];
  /** The matter counsel has open; its PDFs are read before other matters'. */
  private focusedProject: string | undefined;
  /** Automatic restarts of stopped PDFs this session, by record directory. */
  private readonly pdfRestarts = new Map<string, number>();
  /** Wait before a stopped PDF is read again. */
  pdfRestartMs = 30_000;
  /**
   * Counsel opened a matter. Its PDFs go ahead of PDFs of other matters,
   * such as earlier matters still being read after a restart, and a PDF of
   * another matter gives up its lane at the next page checkpoint.
   */
  focusProject(projectId: string | undefined) {
    this.focusedProject = projectId;
  }
  /** Whether a PDF of the open matter is waiting for a lane. */
  private focusedPdfWaiting(projectId: string) {
    const focused = this.focusedProject;
    return (
      !!focused &&
      focused !== projectId &&
      this.pdfWaiting.some(entry => entry.projectId === focused)
    );
  }
  private async pdfSlot<T>(
    projectId: string,
    run: () => Promise<T>
  ): Promise<T> {
    if (this.pdfRunning < this.pdfLanes) this.pdfRunning++;
    else
      await new Promise<void>(start =>
        this.pdfWaiting.push({ projectId, start })
      );
    try {
      return await run();
    } finally {
      // Hand the lane straight to the next PDF, the open matter's first.
      const focused = this.pdfWaiting.findIndex(
        entry => entry.projectId === this.focusedProject
      );
      const [next] = this.pdfWaiting.splice(Math.max(0, focused), 1);
      if (next) next.start();
      else this.pdfRunning--;
    }
  }
  private readonly indexing = new Set<string>();
  constructor(
    private readonly root: string,
    private readonly extract: Extract,
    private readonly indexPdf?: IndexPdf,
    private readonly indexUpdated: (file: DiscoveryFile) => void = () => {}
  ) {}
  /** Matters deleted this session; work still in flight must not recreate them. */
  private readonly deletedProjects = new Set<string>();
  /**
   * Removes everything Ordin keeps for a matter: its file records, copied
   * originals, extracted text, transcripts, frame notes and case overview.
   * Linked originals stay where they are.
   */
  async deleteProject(projectId: string) {
    const directory = this.directory(projectId);
    this.deletedProjects.add(projectId);
    await rm(directory, { recursive: true, force: true });
    return true;
  }
  directory(projectId: string, fileId?: string) {
    if (
      this.deletedProjects.has(projectId) ||
      !validProjectId(projectId) ||
      (fileId !== undefined && !fileIdPattern.test(fileId))
    )
      throw new Error('Unknown source');
    return path.join(
      this.root,
      createHash('sha256').update(projectId, 'utf8').digest('hex'),
      fileId ?? ''
    );
  }
  // Inspect legacy visual pages once per immutable reading. Keep the old
  // version available to history, but out of search and completion totals.
  private readonly auditedPages = new Map<string, number>();
  private async record(
    projectId: string,
    id: string,
    includeRemoved = false
  ): Promise<RecordFile> {
    const directory = this.directory(projectId, id);
    if (!includeRemoved && (await this.isRemoved(directory)))
      throw new OriginalError('unavailable');
    const record: RecordFile = JSON.parse(
      await readFile(path.join(directory, 'record.json'), 'utf8')
    );
    if (
      record.file?.projectId !== projectId ||
      record.file.id !== id ||
      !fileIdPattern.test(record.version)
    )
      throw new Error('Unknown source');
    if (
      record.original !== undefined &&
      (!record.original ||
        typeof record.original.path !== 'string' ||
        !path.isAbsolute(record.original.path) ||
        !/^[\da-f]{64}$/.test(record.original.sha256))
    )
      throw new OriginalError('unavailable');
    // Older visual indexes mixed hidden PDF layers, local OCR and model
    // observations. Leave their files intact but do not expose ambiguous
    // text or claim coverage. Keep the original link, checksum and annotations.
    const format = sourceFormat(record.file.name);
    if (record.visionIndex !== 1 && (format === 'pdf' || format === 'image')) {
      record.visionIndex = 1;
      record.legacyPrimary = true;
      delete record.pdfBatches;
      delete record.pdfPassageCount;
      const file = record.file;
      file.updatedAt += 1;
      file.sourceFormat = format;
      file.sourceStatus =
        format === 'image' && file.size > MAX_PARSE_BYTES
          ? 'unsupported'
          : 'no-text';
      file.passageCount = 0;
      delete file.imageOcr;
      delete file.imageOcrVersion;
      delete file.coverageNotes;
      if (format === 'pdf') {
        const pages = file.pdfCoverage?.pages;
        file.pdfCoverage = pages ? visualInventory(pages) : initialCoverage();
      }
    }
    if (
      format === 'pdf' &&
      record.visionPages &&
      !record.checkedReadings &&
      record.file.pdfCoverage?.pages
    ) {
      const file = record.file;
      const coverage = record.file.pdfCoverage;
      let excluded = 0;
      for (const [page, version] of Object.entries(record.visionPages)) {
        if (!fileIdPattern.test(version))
          throw new Error('Invalid indexed page');
        const filename = path.join(directory, version + '.json');
        let rejected = this.auditedPages.get(filename);
        if (rejected === undefined) {
          const rows: DiscoveryPassage[] = JSON.parse(
            await readFile(filename, 'utf8')
          );
          rejected =
            rows[0]?.reading &&
            unusableReading(rows.map(row => row.text).join(' '))
              ? rows.length
              : 0;
          this.auditedPages.set(filename, rejected);
        }
        if (
          !rejected ||
          record.documentReviews?.findLast(r => r.readingId === version)
            ?.decision === 'confirmed'
        )
          continue;
        (record.excludedReadings ??= {})[page] = version;
        delete record.visionPages[page];
        excluded += rejected;
      }
      if (excluded) {
        file.passageCount = Math.max(0, file.passageCount - excluded);
        file.pdfCoverage = {
          ...coverage,
          ...visualInventory(record.file.pdfCoverage.pages, record.visionPages),
        };
        file.sourceStatus = pdfSourceStatus(
          file.pdfCoverage,
          file.passageCount
        );
        file.updatedAt++;
      }
      record.checkedReadings = 1;
    }
    return record;
  }
  private isRemoved(directory: string) {
    return access(path.join(directory, 'removed')).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    );
  }
  async list(projectId: string) {
    const directory = this.directory(projectId);
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      }
    );
    const files: DiscoveryFile[] = [];
    const rows = await mapMetadata(entries, async entry => {
      if (!entry.isDirectory() || !fileIdPattern.test(entry.name)) return null;
      if (await this.isRemoved(path.join(directory, entry.name))) return null;
      return this.getFile(projectId, entry.name, true);
    });
    for (const row of rows) if (row) files.push(row);
    return files.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  listForMatter(projectId: string) {
    return this.list(projectId);
  }
  async recordRedactedDerivative(
    projectId: string,
    fileId: string,
    derivative: RedactedPdfDerivative
  ) {
    const record = await this.record(projectId, fileId);
    const originalSha256 =
      record.original?.sha256 ?? record.sha256 ?? record.file.sha256;
    if (
      !validRedactedDerivative(derivative, fileId) ||
      !originalSha256 ||
      derivative.originalSha256.toLowerCase() !== originalSha256.toLowerCase()
    )
      throw new Error('Invalid redacted derivative record');
    const directory = this.directory(projectId, fileId);
    const existing = await this.listRedactedDerivatives(projectId, fileId);
    await this.atomicJson(
      directory,
      'redacted-derivatives.json',
      [...existing.filter(item => item.id !== derivative.id), derivative].slice(
        -20
      )
    );
  }
  async listRedactedDerivatives(projectId: string, fileId?: string) {
    const readForFile = async (id: string) => {
      await this.record(projectId, id);
      const filename = path.join(
        this.directory(projectId, id),
        'redacted-derivatives.json'
      );
      let value: unknown;
      try {
        value = JSON.parse(await readFile(filename, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      if (
        !Array.isArray(value) ||
        value.length > 20 ||
        value.some(item => !validRedactedDerivative(item, id))
      )
        throw new Error('Unreadable redacted derivative record');
      return value as RedactedPdfDerivative[];
    };
    if (fileId) return readForFile(fileId);
    const files = await this.list(projectId);
    const derivatives: RedactedPdfDerivative[] = [];
    for (const file of files) derivatives.push(...(await readForFile(file.id)));
    return derivatives.sort((a, b) => b.createdAt - a.createdAt);
  }

  async getFile(projectId: string, id: string, includeRemoved = false) {
    const { file, original } = await this.record(projectId, id, includeRemoved);
    const summary = await readRecordingSummary(this.directory(projectId, id));
    if (!summary) return this.withOriginalLink(file, original);
    // The recording coverage note is diagnostic provenance, not examined media
    // content. Count only actual recording passages when deriving library status.
    // contentPassages is written by current indexing; older summaries counted
    // the coverage note itself, so subtract it when upgrading those records.
    const contentPassages =
      summary.contentPassages ?? Math.max(0, summary.addedPassages - 1);
    const note =
      summary.coverageNote ??
      (await readRecordingIndexData(this.directory(projectId, id)).then(data =>
        data?.coverage ? recordingCoverageNote(data.coverage) : undefined
      ));
    const coverageNote = note ? [note] : undefined;
    const withCoverage = coverageNote
      ? {
          ...file,
          updatedAt: Math.max(file.updatedAt, summary.updatedAt),
          ...(summary.recordingProgress
            ? { recordingProgress: summary.recordingProgress }
            : {}),
          coverageNotes: [...(file.coverageNotes ?? []), ...coverageNote],
        }
      : file;
    const merged = contentPassages
      ? {
          ...withCoverage,
          updatedAt: Math.max(file.updatedAt, summary.updatedAt),
          passageCount: file.passageCount + contentPassages,
          sourceStatus: 'partial' as const,
        }
      : withCoverage;
    return this.withOriginalLink(merged, original);
  }
  // The companion fingerprints original paths to detect edits that never
  // touch the store. Attach the link non-enumerably: it stays invisible to
  // shape assertions, spreads and JSON, so neither the desktop's pinned row
  // shape nor any wire payload can leak local paths.
  private withOriginalLink<T>(
    file: T,
    original: { path: string; sha256: string } | undefined
  ): T {
    if (original && file && typeof file === 'object')
      Object.defineProperty(file, 'originalLink', {
        value: original,
        enumerable: false,
        configurable: true,
      });
    return file;
  }
  private async readPrimary(
    directory: string,
    { file, version, legacyPrimary }: RecordFile
  ) {
    if (legacyPrimary) return [];
    const passages: DiscoveryPassage[] = JSON.parse(
      await readFile(path.join(directory, version + '.json'), 'utf8')
    );
    if (
      !Array.isArray(passages) ||
      (!file.pdfCoverage &&
        !file.textIndexed &&
        passages.length !== file.passageCount)
    )
      throw new Error('Unreadable passages');
    if (!passages.length || validPassages(passages)) return passages;
    // Older indexes can contain overlapping passages on the same page. Keep
    // the first passage at each locator rather than making the whole file
    // unreadable to the desktop or companion.
    const seenLocators = new Set<string>();
    const deduplicated = passages.filter(passage => {
      if (typeof passage?.locator !== 'string') return true;
      if (seenLocators.has(passage.locator)) return false;
      seenLocators.add(passage.locator);
      return true;
    });
    if (validPassages(deduplicated)) return deduplicated;
    throw new Error('Unreadable passages');
  }
  private async *readPdfBatches(
    directory: string,
    record: RecordFile,
    pageFilter?: number
  ) {
    for (const first of record.pdfBatches ?? []) {
      const batch: DiscoveryPassage[] = JSON.parse(
        await readFile(path.join(directory, 'pdf-' + first + '.json'), 'utf8')
      );
      yield batch;
    }
    const pages = record.visionPages ?? {};
    const entries: [string, string][] =
      pageFilter === undefined
        ? Object.entries(pages)
        : pages[pageFilter]
          ? [[String(pageFilter), pages[pageFilter]]]
          : [];
    for (const [page, version] of entries) {
      if (!fileIdPattern.test(version)) throw new Error('Invalid indexed page');
      const passages: DiscoveryPassage[] = JSON.parse(
        await readFile(path.join(directory, version + '.json'), 'utf8')
      );
      if (
        !validPassages(passages) ||
        passages.length > 3 ||
        passages.some(
          (p, i) =>
            p.locator !== 'OCR page ' + page + (i ? ', part ' + (i + 1) : '')
        )
      )
        throw new Error('Invalid indexed page');
      yield passages;
    }
  }
  async transcriptForExport(projectId: string, id: string) {
    const directory = this.directory(projectId, id);
    return this.withVerifiedOriginal(
      projectId,
      id,
      async ({ file, sha256 }) => {
        const indexed = await readIndexedSpeech(directory);
        const rows =
          indexed ??
          legacyTranscript(
            await this.readPrimary(directory, await this.record(projectId, id))
          );
        return { file, sha256, rows };
      }
    );
  }
  async read(
    projectId: string,
    id: string,
    searchTerms?: string[],
    exactTerms?: string[],
    page?: number,
    interval?: { start: number; end: number }
  ): Promise<DiscoveryContent> {
    if (searchTerms !== undefined) {
      const record = await this.record(projectId, id);
      const terms = caseExactTermsForFile(exactTerms ?? [], record.file.name);
      if (usesTextIndex(record.file)) {
        const file = await this.indexText(projectId, id);
        const content = (passages: DiscoveryPassage[]) => ({
          id,
          name: file.name,
          sha256: record.original?.sha256 ?? record.sha256 ?? file.sha256,
          projectId,
          passages,
          textLocations: file.passageCount,
          sourceStatus: file.sourceStatus,
          coverageNotes: file.coverageNotes,
        });
        if (!file.passageCount)
          return this.withVerifiedOriginal(projectId, id, async () =>
            content([])
          );
        return this.withOriginalScan(projectId, id, async original => {
          const scanned = await scanTextCandidates(
            original.handle,
            original.path,
            file.size,
            searchTerms,
            terms
          );
          await this.convertToRowLocators(
            projectId,
            id,
            scanned.passages,
            terms
          );
          return {
            digest: scanned.digest,
            value: content(scanned.passages),
          };
        });
      }
      if (terms.length && this.canLocateShortText(record)) {
        const { file } = record;
        // Short TXT can supply original coordinates without building a
        // navigation sidecar for every exhibit searched.
        try {
          return await this.withOriginal(projectId, id, async ({ handle }) => ({
            id,
            name: file.name,
            sha256: record.original?.sha256 ?? record.sha256 ?? file.sha256,
            projectId,
            passages: file.passageCount
              ? await textCandidates(handle, file.size, searchTerms, terms)
              : [],
            textLocations: file.passageCount,
            sourceStatus: file.sourceStatus,
            coverageNotes: file.coverageNotes,
          }));
        } catch (error) {
          if (error instanceof OriginalError) throw error;
          // The saved extraction can still be useful without original coordinates.
        }
      }
    }
    return this.readSource(
      projectId,
      id,
      true,
      page,
      searchTerms !== undefined || !!interval,
      interval
    );
  }
  readBase(projectId: string, id: string) {
    return this.readSource(projectId, id, false);
  }
  private async readSource(
    projectId: string,
    id: string,
    recording: boolean,
    page?: number,
    query = false,
    interval?: { start: number; end: number }
  ) {
    const directory = this.directory(projectId, id);
    const record = await this.record(projectId, id);
    if (page !== undefined && record.file.sourceFormat === 'pdf') {
      if (!Number.isSafeInteger(page) || page < 1)
        throw new Error('Invalid PDF page');
      return this.withVerifiedOriginal(projectId, id, () =>
        this.readIndexed(directory, record, false, page)
      );
    }
    if (record.original || record.sha256 || record.file.textIndexed)
      return this.withVerifiedOriginal(
        projectId,
        id,
        () =>
          this.readIndexed(directory, record, recording, undefined, interval),
        query
      );
    return this.readIndexed(directory, record, recording, undefined, interval);
  }
  private async readIndexed(
    directory: string,
    record: RecordFile,
    recording: boolean,
    page?: number,
    interval?: { start: number; end: number }
  ) {
    const { file } = record;
    const { id, projectId } = file;
    const base = await this.readPrimary(directory, record);
    const passages = new Map<string, DiscoveryPassage>();
    for await (const batch of this.readPdfBatches(directory, record, page)) {
      for (const p of batch) passages.set(p.locator, p);
    }
    const recordingIndex = recording
      ? await readRecordingIndexData(directory, true, interval)
      : undefined;
    const observations = recordingIndex?.passages ?? [];
    for (const p of base) {
      const indexed =
        recording && file.sourceFormat === 'pdf'
          ? passages.get(p.locator)
          : undefined;
      passages.set(
        p.locator,
        indexed
          ? { ...p, text: combinePdfText(indexed.text, p.text) }
          : observations.length &&
              p.locator.includes(' · recording index, track ') &&
              p.text.startsWith(
                'The decoded audio samples in this interval are all zero'
              )
            ? {
                ...p,
                text:
                  p.text +
                  ' Legacy mono downmix; not proof of silence on every channel.',
              }
            : p
      );
    }
    for (const p of observations) passages.set(p.locator, p);
    this.applyDocumentReviews(record, [...passages.values()]);
    return {
      id,
      name: file.name,
      sha256: record.original?.sha256 ?? record.sha256 ?? file.sha256,
      projectId,
      passages: [...passages.values()].filter(
        p =>
          page === undefined ||
          Number(/^(?:OCR page|Page) (\d+)(?=,| |$)/.exec(p.locator)?.[1]) ===
            page
      ),
      sourceStatus: observations.some(
        p =>
          p.locator !== recordingCoverageLocator &&
          p.locator !== recordingInspectionErrorLocator
      )
        ? ('partial' as const)
        : file.sourceStatus,
      pdfCoverage: file.pdfCoverage,
      ...(file.textIndexed && usesTextIndex(file)
        ? { textLocations: file.passageCount }
        : {}),
      coverageNotes: [
        ...(file.coverageNotes ?? []),
        ...(recordingIndex?.coverage
          ? [recordingCoverageNote(recordingIndex.coverage)]
          : []),
      ],
    };
  }
  // Hashing a large original takes long enough that repeating it on every
  // range read stalls playback, so callers may opt into a cached
  // digest validated by the stat fingerprint (dev, inode, size, mtime,
  // ctime, birthtime). The cache is opt-in per call because it is weaker
  // than hashing: filesystem timestamps are tick-granular, so a rewrite
  // that completes within one tick and restores the mtime leaves the
  // fingerprint unchanged. Evidence-integrity reads therefore always hash;
  // only byte streaming uses this cache. The desktop player supplies a new
  // key per open, so reopening the same recording always verifies it again.
  private readonly digestCache = new Map<
    string,
    { fingerprint: string; digest: string }
  >();
  private async digest(
    filename: string,
    input: Awaited<ReturnType<typeof openOriginalFile>>,
    useCache: boolean | string = false
  ) {
    const cacheKey =
      typeof useCache === 'string'
        ? JSON.stringify([filename, useCache])
        : filename;
    if (useCache) {
      const cached = this.digestCache.get(cacheKey);
      if (cached && cached.fingerprint === input.fingerprint) {
        await input.check();
        return cached.digest;
      }
    }
    const digest = await hashOriginal(input.handle);
    await input.check();
    if (useCache) {
      if (this.digestCache.size >= 128) {
        const oldest = this.digestCache.keys().next();
        if (!oldest.done) this.digestCache.delete(oldest.value);
      }
      this.digestCache.set(cacheKey, {
        fingerprint: input.fingerprint,
        digest,
      });
    }
    return digest;
  }
  async openOriginal(
    projectId: string,
    id: string,
    verifyDigest = true,
    cacheDigest: boolean | string = false
  ) {
    const {
      file,
      original,
      sha256: storedDigest,
    } = await this.record(projectId, id);
    const sha256 = original?.sha256 ?? storedDigest;
    const filename =
      original?.path ?? path.join(this.directory(projectId, id), 'original');
    const input = await openOriginalFile(filename);
    try {
      if (
        file.size !== input.size ||
        (verifyDigest &&
          sha256 &&
          (await this.digest(filename, input, cacheDigest)) !== sha256)
      )
        throw new OriginalError('changed');
      await input.check();
      if (verifyDigest && !cacheDigest)
        this.rememberVerified(this.queryKey(input, file, filename, sha256));
      const hashNow = async () => {
        if (!sha256) return input.check();
        if ((await this.digest(filename, input, cacheDigest)) !== sha256)
          throw new OriginalError('changed');
      };
      // Many frames of one recording finish at once, and each asks for the
      // original to be checked. Re-reading a multi-gigabyte file for every
      // one of them was the main cost of preparing video. A check joins a
      // hash that has not started yet, or queues one to start after the hash
      // now running; every caller is still covered by a hash that began after
      // it asked, so a change at any point is still caught.
      let running: Promise<void> | undefined;
      let queued: Promise<void> | undefined;
      const startHash = () => {
        const hash = hashNow().finally(() => {
          if (running === hash) running = undefined;
        });
        running = hash;
        return hash;
      };
      const verify = (): Promise<void> => {
        if (queued) return queued;
        if (!running) return startHash();
        const next = running
          .catch(() => undefined)
          .then(() => {
            queued = undefined;
            return startHash();
          });
        queued = next;
        return next;
      };
      const checkLink = async () => {
        const latest = await this.record(projectId, id);
        if (
          latest.original?.path !== original?.path ||
          (latest.original?.sha256 ?? latest.sha256) !== sha256
        )
          throw new OriginalError('changed');
      };
      return { ...input, file, path: filename, sha256, verify, checkLink };
    } catch (error) {
      await input.handle.close();
      throw error;
    }
  }
  async withOriginal<T>(
    projectId: string,
    id: string,
    consume: (
      original: Awaited<ReturnType<DiscoveryStore['openOriginal']>>
    ) => Promise<T>
  ) {
    const original = await this.openOriginal(projectId, id);
    try {
      const result = await consume(original);
      await original.verify();
      return result;
    } finally {
      await original.handle.close();
    }
  }
  // A search reads the saved passages, never original bytes. Reuse a full
  // verification of stable, large originals for successive searches in this
  // session only. Never share the playback cache or bypass a fresh digest for
  // a direct read, page inspection, extraction, citation check or export.
  private readonly verifiedQueries = new Map<string, number>();
  private readonly queryChecks = new Map<string, Promise<void>>();
  verifyForQuery(projectId: string, fileId: string) {
    return this.withVerifiedOriginal(
      projectId,
      fileId,
      async () => undefined,
      true
    );
  }
  private queryKey(
    original: Awaited<ReturnType<typeof openOriginalFile>>,
    file: DiscoveryFile,
    filename: string,
    sha256?: string
  ) {
    if (!original.stableForQuery || !sha256 || original.size < 16 * 1024 * 1024)
      return undefined;
    return JSON.stringify([
      file.projectId,
      file.id,
      filename,
      sha256,
      original.fingerprint,
    ]);
  }
  private rememberVerified(key?: string) {
    if (!key) return;
    if (this.verifiedQueries.size >= 16384) {
      const oldest = this.verifiedQueries.keys().next();
      if (!oldest.done) this.verifiedQueries.delete(oldest.value);
    }
    this.verifiedQueries.set(key, performance.now() + 30 * 60 * 1000);
  }
  private async verifyQuery(
    original: Awaited<ReturnType<DiscoveryStore['openOriginal']>>
  ) {
    const key = this.queryKey(
      original,
      original.file,
      original.path,
      original.sha256
    );
    if (!key) return original.verify();
    const now = performance.now();
    if ((this.verifiedQueries.get(key) ?? 0) > now) return original.check();
    const pending = this.queryChecks.get(key);
    if (pending) {
      await pending;
      return original.check();
    }
    const check = original.verify();
    this.queryChecks.set(key, check);
    try {
      await check;
      this.rememberVerified(key);
    } finally {
      this.queryChecks.delete(key);
    }
  }
  // Stored-passage readers do not consume original bytes after the current digest is known.
  private async withVerifiedOriginal<T>(
    projectId: string,
    id: string,
    consume: (
      original: Awaited<ReturnType<DiscoveryStore['openOriginal']>>
    ) => Promise<T>,
    query = false
  ) {
    const original = await this.openOriginal(projectId, id, !query);
    try {
      if (query) await this.verifyQuery(original);
      const result = await consume(original);
      await original.check();
      await original.checkLink();
      return result;
    } finally {
      await original.handle.close();
    }
  }
  private async withOriginalScan<T>(
    projectId: string,
    id: string,
    consume: (
      original: Awaited<ReturnType<DiscoveryStore['openOriginal']>>
    ) => Promise<{ digest: string; value: T }>
  ) {
    const original = await this.openOriginal(projectId, id, false);
    try {
      const scanned = await consume(original);
      if (original.sha256 && scanned.digest !== original.sha256)
        throw new OriginalError('changed');
      await original.check();
      await original.checkLink();
      this.rememberVerified(
        this.queryKey(original, original.file, original.path, original.sha256)
      );
      return scanned.value;
    } finally {
      await original.handle.close();
    }
  }
  async getOriginal(projectId: string, id: string) {
    const {
      file,
      path: filename,
      handle,
    } = await this.openOriginal(projectId, id);
    await handle.close();
    return { file, path: filename };
  }
  async originalDigest(projectId: string, id: string) {
    const original = await this.openOriginal(projectId, id);
    try {
      return original.sha256 ?? (await this.digest(original.path, original));
    } finally {
      await original.handle.close();
    }
  }
  async exportOriginalLink(projectId: string, id: string) {
    const record = await this.record(projectId, id);
    if (!record.original) throw new OriginalError('unavailable');
    return { file: record.file, original: record.original };
  }
  private async extractionForRestoredLink(backup: OriginalLinkBackup) {
    const format = sourceFormat(backup.file.name);
    const indexedText = usesTextIndex({
      sourceFormat: format,
      size: backup.file.size,
      name: backup.file.name,
    });
    const streamingPdf = format === 'pdf' && !!this.indexPdf;
    const unsupported =
      format === 'other' ||
      (format === 'image' && backup.file.size > MAX_PARSE_BYTES);
    let extraction: ExtractedSource = {
      sourceStatus: unsupported ? 'unsupported' : 'failed',
      passages: [],
    };
    if (format === 'image' && !unsupported) extraction.sourceStatus = 'no-text';
    else if (!indexedText && format !== 'pdf' && !unsupported) {
      let input: Awaited<ReturnType<typeof openOriginalFile>> | undefined;
      try {
        input = await openOriginalFile(backup.original.path);
        if (
          input.size !== backup.file.size ||
          (await hashOriginal(input.handle)) !== backup.original.sha256
        )
          throw new OriginalError('changed');
        if (
          backup.file.size <= MAX_PARSE_BYTES ||
          /\.ufdr$/i.test(backup.original.path)
        ) {
          const result = await this.extract(format, backup.original.path);
          if (!result.passages.length || validPassages(result.passages))
            extraction = result;
        }
        if ((await hashOriginal(input.handle)) !== backup.original.sha256)
          throw new OriginalError('changed');
        await input.check();
      } catch {
        extraction = {
          sourceStatus: unsupported ? 'unsupported' : 'failed',
          passages: [],
        };
      } finally {
        await input?.handle.close();
      }
    }
    const file: DiscoveryFile = {
      ...backup.file,
      sourceFormat: format,
      sourceStatus: extraction.sourceStatus,
      passageCount: extraction.passages.length,
      coverageNotes: extraction.coverageNotes,
    };
    delete file.pdfCoverage;
    delete file.textIndexed;
    if (streamingPdf) file.pdfCoverage = initialCoverage();
    delete file.imageOcr;
    delete file.imageOcrVersion;
    return { extraction, file, indexedText, streamingPdf };
  }
  async restoreOriginalLink(projectId: string, id: string, link: unknown) {
    if (!validOriginalLinkBackup(link, projectId, id))
      throw new Error('Invalid original link metadata');
    const backup = link;
    const rebuilt = await this.extractionForRestoredLink(backup);
    const outcome = await this.write(async () => {
      const directory = this.directory(projectId, id);
      const recordPath = path.join(directory, 'record.json');
      const exists = await access(recordPath).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      );
      if (exists) {
        const existing = await this.record(projectId, id, true);
        if (existing.original?.sha256 !== backup.original.sha256)
          return 'conflict' as const;
        if (await this.isRemoved(directory)) {
          await rm(path.join(directory, 'removed'), { force: true });
          return 'restored' as const;
        }
        return 'existing' as const;
      }
      if (await this.isRemoved(directory)) return 'conflict' as const;
      await mkdir(directory, { recursive: true });
      await this.persist(directory, rebuilt.file, rebuilt.extraction.passages, {
        original: backup.original,
      });
      return 'restored' as const;
    });
    if (outcome === 'restored') {
      if (rebuilt.indexedText)
        void this.indexText(projectId, id).catch(() => {});
      if (rebuilt.streamingPdf) this.schedulePdf(rebuilt.file);
    }
    return outcome;
  }
  relinkOriginal(
    projectId: string,
    id: string,
    pathToOriginal: string,
    sha256: string
  ) {
    return this.reconnectOriginal(projectId, id, pathToOriginal, sha256);
  }
  async relinkOriginalPath(
    projectId: string,
    id: string,
    pathToOriginal: string
  ) {
    return !!(await this.reconnectOriginal(projectId, id, pathToOriginal));
  }
  private async reconnectOriginal(
    projectId: string,
    id: string,
    pathToOriginal: string,
    expected?: string
  ) {
    const file = await this.write(async () => {
      const record = await this.record(projectId, id);
      const sha256 = record.original?.sha256;
      if (expected !== undefined && sha256 !== expected) return;
      if (!sha256) throw new OriginalError('unavailable');
      const filename = await realpath(pathToOriginal);
      const input = await openOriginalFile(filename);
      try {
        if (
          record.file.size !== input.size ||
          (await this.digest(filename, input)) !== sha256
        )
          return;
        await input.check();
        const updated = {
          ...record.file,
          updatedAt: Math.max(Date.now(), record.file.updatedAt + 1),
        };
        const original = { path: filename, sha256 };
        const directory = this.directory(projectId, id);
        // A workspace restored while the old drive was offline may contain
        // only a link. Rebuild local text from the verified replacement,
        // keeping the file ID, existing readings and review metadata intact.
        if (
          updated.sourceStatus === 'failed' &&
          !updated.passageCount &&
          !usesTextIndex(updated) &&
          ['text', 'docx', 'spreadsheet', 'container'].includes(
            updated.sourceFormat
          )
        ) {
          const rebuilt = await this.extractionForRestoredLink({
            file: updated,
            original,
          });
          await input.check();
          await this.persist(
            directory,
            rebuilt.file,
            rebuilt.extraction.passages,
            {
              ...record,
              original,
            }
          );
          return rebuilt.file;
        }
        await this.writeRecord(directory, {
          ...record,
          file: updated,
          original,
        });
        return updated;
      } finally {
        await input.handle.close();
      }
    });
    if (!file) return;
    this.notifyIndexUpdate(file);
    // Index builders commit through this.write, so start them after release.
    if (usesTextIndex(file) && !file.textIndexed)
      void this.indexText(projectId, id).catch(() => {});
    else if (this.indexPdf && file.sourceFormat === 'pdf') {
      if (file.pdfCoverage?.state === 'stopped')
        void this.retryPdf(projectId, id).catch(() => {});
      else this.schedulePdf(file);
    }
    return file;
  }
  async readOriginal(projectId: string, id: string) {
    return this.withOriginal(projectId, id, async ({ file, handle }) => {
      if (file.size > 100 * 1024 * 1024)
        throw new Error('Original exceeds memory limit');
      return { file, bytes: await handle.readFile() };
    });
  }
  async removeLink(projectId: string, id: string) {
    const { original } = await this.record(projectId, id, true);
    if (!original) throw new Error('Cannot unlink a retained original');
    await writeFile(path.join(this.directory(projectId, id), 'removed'), '', {
      mode: 0o600,
      flag: 'a',
    });
    return true;
  }
  private readonly textBuilds = new Map<string, Promise<DiscoveryFile>>();
  indexText(projectId: string, id: string) {
    const dir = this.directory(projectId, id);
    const active = this.textBuilds.get(dir);
    if (active) return active;
    const pending = this.buildTextIndex(projectId, id, dir).finally(() =>
      this.textBuilds.delete(dir)
    );
    this.textBuilds.set(dir, pending);
    return pending;
  }
  private canLocateShortText({ file, original, sha256 }: RecordFile) {
    return (
      isPlainTextExhibit(file) &&
      !!(original || sha256) &&
      file.passageCount > 0
    );
  }
  private async buildTextIndex(projectId: string, id: string, dir: string) {
    const record = await this.record(projectId, id);
    const { file } = record;
    const delimiter = delimitedDelimiter(file.name);
    const indexed = usesTextIndex(file);
    const needsText =
      !file.textIndexed && (indexed || this.canLocateShortText(record));
    const needsRows =
      !!delimiter && indexed && !existsSync(path.join(dir, textRowIndexName));
    if (!needsText && !needsRows) return file;
    const temp = path.join(dir, randomUUID() + '.tmp');
    const tempRows = path.join(dir, randomUUID() + '.tmp');
    try {
      const count = needsText
        ? await this.withOriginal(projectId, id, ({ handle }) =>
            buildTextIndexFile(handle, file.size, temp)
          )
        : file.passageCount;
      if (needsRows && delimiter)
        await this.withOriginal(projectId, id, ({ handle }) =>
          buildTextRowIndexFile(handle, file.size, tempRows, delimiter)
        );
      const indexedFile = await this.write(async () => {
        await this.getOriginal(projectId, id);
        const latest = await this.record(projectId, id);
        if (needsText) await rename(temp, path.join(dir, textIndexName));
        if (needsRows) await rename(tempRows, path.join(dir, textRowIndexName));
        if (!needsText) return latest.file;
        const updated: DiscoveryFile = {
          ...latest.file,
          updatedAt: Math.max(Date.now(), latest.file.updatedAt + 1),
          sourceStatus: count ? 'ready' : 'no-text',
          passageCount: count,
          textIndexed: true,
        };
        await this.writeRecord(dir, { ...latest, file: updated });
        return updated;
      });
      if (needsText) this.notifyIndexUpdate(indexedFile);
      return indexedFile;
    } finally {
      await rm(temp, { force: true }).catch(() => {});
      await rm(tempRows, { force: true }).catch(() => {});
    }
  }
  async textPage(projectId: string, id: string, target: number | string) {
    const file = await this.indexText(projectId, id);
    if (!file.textIndexed) throw new Error('No local text index');
    const rows = await this.rowIndexPath(projectId, id);
    return this.withOriginal(projectId, id, ({ handle }) =>
      readTextPage(
        handle,
        file.size,
        path.join(this.directory(projectId, id), textIndexName),
        file.passageCount,
        target,
        rows
      )
    );
  }
  async textPages(
    projectId: string,
    id: string,
    offset: number,
    limit: number
  ) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 200
    )
      throw new Error('Invalid text page range');
    const file = await this.indexText(projectId, id);
    if (!file.textIndexed) throw new Error('No local text index');
    const rows = await this.rowIndexPath(projectId, id);
    return this.withOriginal(projectId, id, async ({ handle }) => {
      const items: TextPage[] = [];
      const end = Math.min(file.passageCount, offset + limit);
      for (let target = offset; target < end; target++) {
        items.push(
          await readTextPage(
            handle,
            file.size,
            path.join(this.directory(projectId, id), textIndexName),
            file.passageCount,
            target,
            rows
          )
        );
      }
      return { items, total: file.passageCount };
    });
  }
  private async rowIndexPath(projectId: string, id: string) {
    const { file } = await this.record(projectId, id);
    if (!delimitedDelimiter(file.name)) return undefined;
    const rows = path.join(this.directory(projectId, id), textRowIndexName);
    return existsSync(rows) ? rows : undefined;
  }
  // Recasts physical line locators as logical spreadsheet rows for linked
  // delimited files, so counsel can carry a row reference back to the
  // record. Multiline record contents resolve to the row they belong to.
  private async convertToRowLocators(
    projectId: string,
    id: string,
    items: DiscoveryPassage[],
    exactTerms: string[] = []
  ) {
    const rows = await this.rowIndexPath(projectId, id);
    if (!rows) return;
    const patterns = exactTerms.length ? caseExactPatterns(exactTerms) : [];
    const expanded: DiscoveryPassage[] = [];
    for (const item of items) {
      const match = /^Lines? (\d+)(?:, column (\d+))?$/i.exec(item.locator);
      if (!match) {
        expanded.push(item);
        continue;
      }
      const start = {
        line: Number(match[1]),
        column: Number(match[2] ?? 1),
      };
      const hits = patterns
        .flatMap(pattern => {
          const global = new RegExp(pattern.source, pattern.flags + 'g');
          return [...item.text.matchAll(global)].map(hit => ({
            start: hit.index,
            end: hit.index + hit[0].length,
          }));
        })
        .filter(hit => hit.end > hit.start)
        .sort((a, b) => a.start - b.start);
      if (!hits.length) {
        const row = await textRowAtLine(rows, start.line);
        if (row) item.locator = 'Row ' + row;
        expanded.push(item);
        continue;
      }
      const seen = new Set<string>();
      for (const hit of hits) {
        const point = advanceTextLocation(start, item.text.slice(0, hit.start));
        const endPoint = advanceTextLocation(
          start,
          item.text.slice(0, hit.end - 1)
        );
        const row = await textRowAtLine(rows, point.line);
        const endRow = await textRowAtLine(rows, endPoint.line);
        // A phrase stitched together only by the newline between two records
        // is not contained by either logical row.
        if (!row || row !== endRow) continue;
        const key = row + ':' + hit.start + ':' + hit.end;
        if (seen.has(key)) continue;
        seen.add(key);
        expanded.push({
          ...item,
          locator: 'Row ' + row,
          exactHit: hit,
        });
      }
    }
    items.splice(0, items.length, ...expanded);
  }
  async textCitation(projectId: string, id: string, target: number | string) {
    const page = await this.textPage(projectId, id, target);
    const { file } = await this.record(projectId, id);
    return file.name + ', ' + (page.citation ?? page.locator);
  }
  async findText(
    projectId: string,
    id: string,
    query: string,
    signal?: AbortSignal,
    mode?: 'identifier'
  ) {
    const file = await this.indexText(projectId, id);
    signal?.throwIfAborted();
    if (!file.textIndexed) throw new Error('No local text index');
    if (!query.trim())
      return this.withOriginal(projectId, id, ({ handle }) =>
        findText(handle, file.size, query, signal, mode)
      );
    return this.withOriginalScan(projectId, id, async original => {
      const scanned = await scanFindText(
        original.handle,
        original.path,
        file.size,
        query,
        signal,
        mode
      );
      await this.convertToRowLocators(projectId, id, scanned.result.matches);
      return { digest: scanned.digest, value: scanned.result };
    });
  }
  private async persist(
    directory: string,
    file: DiscoveryFile,
    passages: DiscoveryPassage[],
    prior?: Pick<
      RecordFile,
      'original' | 'sha256' | 'pdfBatches' | 'pdfPassageCount'
    >
  ) {
    const version = randomUUID();
    await writeFile(
      path.join(directory, version + '.json'),
      JSON.stringify(passages),
      { mode: 0o600, flag: 'wx' }
    );
    await this.writeRecord(directory, {
      ...prior,
      file,
      version,
      visionIndex: 1,
      legacyPrimary: undefined,
    });
  }
  private async atomicJson(directory: string, name: string, value: unknown) {
    const pending = path.join(directory, randomUUID() + '.tmp');
    const target = path.join(directory, name);
    try {
      await writeFile(pending, JSON.stringify(value), {
        mode: 0o600,
        flag: 'wx',
      });
      // Windows can temporarily deny a replacement while the destination is
      // open. Keep the old checkpoint and the staged bytes intact on retry.
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(pending, target);
          break;
        } catch (error) {
          const wait = ATOMIC_RENAME_RETRY_MS[attempt];
          const code = ioErrorCode(error);
          if (wait === undefined || !code || !retryableRenameCodes.has(code))
            throw error;
          if (attempt === 0)
            console.warn('Ordin retrying discovery file replacement', {
              name,
              code,
            });
          await delay(wait);
        }
      }
    } finally {
      await rm(pending, { force: true }).catch(() => {});
    }
  }
  private writeRecord(directory: string, record: RecordFile) {
    return this.atomicJson(directory, 'record.json', record);
  }
  replacePassages(
    projectId: string,
    id: string,
    passages: DiscoveryPassage[],
    partial = false
  ) {
    return this.write(() =>
      this.savePassages(projectId, id, passages, partial)
    );
  }
  private async savePassages(
    projectId: string,
    id: string,
    passages: DiscoveryPassage[],
    partial: boolean,
    ocrPage?: number
  ) {
    if (!validPassages(passages)) throw new Error('Invalid passages');
    const record = await this.record(projectId, id);
    const { file } = record;
    const directory = this.directory(projectId, id);
    const locators = new Set(passages.map(p => p.locator));
    let overlaps = 0;
    let indexedTextOnPage = false;
    for await (const batch of this.readPdfBatches(directory, record)) {
      for (const passage of batch) {
        if (locators.has(passage.locator)) overlaps++;
        if (
          ocrPage !== undefined &&
          Number(/^Page (\d+)\b/.exec(passage.locator)?.[1]) === ocrPage
        )
          indexedTextOnPage = true;
      }
    }
    const coverage = file.pdfCoverage;
    const finishedPage =
      ocrPage !== undefined && coverage?.failedPages?.includes(ocrPage);
    const recovered =
      coverage &&
      ocrPage !== undefined &&
      (finishedPage ||
        coverage.gaps.some(
          ([first, last]) => first <= ocrPage && ocrPage <= last
        ))
        ? {
            ...coverage,
            checked: coverage.checked + (finishedPage ? 1 : 0),
            searchable: coverage.searchable + (indexedTextOnPage ? 0 : 1),
            gaps: coverage.gaps.flatMap(([first, last]): PdfCoverage['gaps'] =>
              ocrPage < first || ocrPage > last
                ? [[first, last]]
                : [
                    ...(first < ocrPage
                      ? [[first, ocrPage - 1] as [number, number]]
                      : []),
                    ...(last > ocrPage
                      ? [[ocrPage + 1, last] as [number, number]]
                      : []),
                  ]
            ),
          }
        : undefined;
    if (recovered && finishedPage) {
      const remaining = coverage?.failedPages?.filter(page => page !== ocrPage);
      if (remaining?.length) recovered.failedPages = remaining;
      else delete recovered.failedPages;
      if (
        recovered.state === 'stopped' &&
        pdfProcessedThrough(recovered) === recovered.pages
      )
        recovered.state = finishPdfCoverage(recovered);
    }
    const latest: DiscoveryFile = {
      ...file,
      updatedAt: Math.max(Date.now(), file.updatedAt + 1),
      passageCount: file.textIndexed
        ? file.passageCount
        : passages.length +
          (record.pdfPassageCount ?? 0) +
          Object.keys(record.visionPages ?? {}).length -
          overlaps,
      sourceStatus: file.textIndexed
        ? file.sourceStatus
        : file.pdfCoverage
          ? file.sourceStatus === 'ready'
            ? 'ready'
            : 'partial'
          : partial
            ? 'partial'
            : 'ready',
    };
    if (recovered) {
      latest.pdfCoverage = recovered;
      latest.sourceStatus = pdfSourceStatus(recovered, latest.passageCount);
    }
    await this.persist(directory, latest, passages, record);
    if (recovered) this.notifyIndexUpdate(latest);
    return latest;
  }
  private writes: Promise<unknown> = Promise.resolve();
  private write<T>(operation: () => Promise<T>) {
    const change = this.writes.then(operation);
    this.writes = change.catch(() => {});
    return change;
  }
  // Reviews are append-only events on the verified original. Neither the
  // provider response nor an imported passage can attest to a human review.
  async reviewDocumentReading(
    projectId: string,
    id: string,
    page: number | undefined,
    readingId: string,
    decision: 'confirmed' | 'pending'
  ) {
    return this.write(async () => {
      if (
        !fileIdPattern.test(readingId) ||
        (decision !== 'confirmed' && decision !== 'pending')
      )
        throw new Error('Invalid reading review.');
      const record = await this.record(projectId, id);
      const [current] = await this.readDocumentHistory(projectId, id, page);
      const originalSha256 = record.original?.sha256 ?? record.sha256;
      if (
        !originalSha256 ||
        !current ||
        current.reading.readingId !== readingId ||
        current.reading.originalSha256 !== originalSha256
      )
        throw new Error(
          'The reading changed. Open the current reading before reviewing.'
        );
      if (current.reading.review?.decision === decision) return record.file;
      const at = Date.now();
      const file = record.file;
      file.updatedAt = Math.max(at, file.updatedAt + 1);
      const needsReview =
        decision === 'pending' && current.reading.state !== 'machine';
      if (page !== undefined && file.pdfCoverage) {
        const coverage = file.pdfCoverage;
        const pages = (coverage.reviewPages ?? []).filter(p => p !== page);
        if (needsReview) pages.push(page);
        if (pages.length) coverage.reviewPages = pages.sort((a, b) => a - b);
        else delete coverage.reviewPages;
        file.sourceStatus = pdfSourceStatus(coverage, file.passageCount);
      } else file.sourceStatus = needsReview ? 'partial' : 'ready';
      (record.documentReviews ??= []).push({
        readingId,
        page,
        decision,
        at,
        originalSha256,
      });
      await this.writeRecord(this.directory(projectId, id), record);
      return file;
    });
  }
  private applyDocumentReviews(
    record: RecordFile,
    passages: DiscoveryPassage[]
  ) {
    const sha256 = record.original?.sha256 ?? record.sha256;
    const events = new Map(
      record.documentReviews
        ?.filter(event => event.originalSha256 === sha256)
        .map(event => [event.readingId, event])
    );
    for (const passage of passages) {
      if (!passage.reading) continue;
      delete passage.reading.review;
      const event = events.get(passage.reading.readingId);
      if (event)
        passage.reading.review = { decision: event.decision, at: event.at };
    }
  }
  // Traverse only the version chain reachable from this verified source.
  // Caller-supplied storage paths and unconstrained revision IDs are never used.
  async readDocumentHistory(
    projectId: string,
    id: string,
    page?: number
  ): Promise<DocumentHistoryEntry[]> {
    return this.withVerifiedOriginal(projectId, id, async live => {
      const record = await this.record(projectId, id);
      const pdf = record.file.sourceFormat === 'pdf';
      if (
        pdf
          ? !Number.isSafeInteger(page) || !page || page < 1
          : record.file.sourceFormat !== 'image' || page !== undefined
      )
        throw new Error('Choose an original page or image.');
      let version =
        page !== undefined
          ? (record.visionPages?.[page] ?? record.excludedReadings?.[page])
          : record.legacyPrimary
            ? undefined
            : record.version;
      const directory = this.directory(projectId, id);
      const history: DocumentHistoryEntry[] = [];
      const visited = new Set<string>();
      while (version && history.length < 5 && !visited.has(version)) {
        if (!fileIdPattern.test(version))
          throw new Error('Invalid reading version');
        visited.add(version);
        const passages: DiscoveryPassage[] = JSON.parse(
          await readFile(path.join(directory, version + '.json'), 'utf8')
        );
        const reading = passages[0]?.reading;
        if (!reading) break;
        if (
          !validPassages(passages) ||
          passages.length > 3 ||
          reading.version !== 1 ||
          reading.readingId !== version ||
          reading.originalSha256 !== live.sha256 ||
          passages.some(
            (p, i) =>
              p.reading?.readingId !== version ||
              p.locator !==
                (pdf
                  ? 'OCR page ' + page + (i ? ', part ' + (i + 1) : '')
                  : 'Image')
          )
        )
          throw new Error('The reading does not match this original.');
        this.applyDocumentReviews(record, passages);
        const comparison = await readFile(
          path.join(directory, 'comparison-' + version + '.json'),
          'utf8'
        ).then(
          raw => JSON.parse(raw) as unknown,
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return undefined;
          }
        );
        history.push({
          reading,
          passages,
          ...(typeof comparison === 'string'
            ? { comparison: comparison.slice(0, 11800) }
            : {}),
        });
        version = reading.previousReadingId;
      }
      return history;
    });
  }
  upsertPassages(
    projectId: string,
    id: string,
    additions: DiscoveryPassage[],
    partial: boolean,
    ocrPage?: number
  ) {
    return this.write(async () => {
      const record = await this.record(projectId, id);
      const directory = this.directory(projectId, id);
      const coverage = record.file.pdfCoverage;
      const page = Number(
        /^OCR page ([1-9]\d*)$/.exec(additions[0]?.locator)?.[1]
      );
      // A large production can exceed the size and passage limits of the
      // single primary JSON. Publish each model result independently. A retry
      // changes just its own pointer and cannot duplicate coverage.
      const pdf = record.file.sourceFormat === 'pdf' && coverage && page;
      const photo =
        record.file.sourceFormat === 'image' &&
        additions[0]?.locator === 'Image';
      if (pdf || photo) {
        if (
          additions[0]?.reading &&
          unusableReading(additions.map(p => p.text).join(' '))
        )
          throw new Error('No usable reading was returned for this original.');
        if (
          !validPassages(additions) ||
          (photo
            ? additions.length !== 1
            : !Number.isSafeInteger(page) ||
              (coverage?.pages != null && page > coverage.pages) ||
              (ocrPage !== undefined && ocrPage !== page) ||
              additions.length > 3 ||
              additions.some(
                (p, i) =>
                  p.locator !==
                  'OCR page ' + page + (i ? ', part ' + (i + 1) : '')
              ))
        )
          throw new Error('Invalid indexed page');
        const priorId = photo
          ? record.legacyPrimary
            ? undefined
            : record.version
          : (record.visionPages?.[page] ?? record.excludedReadings?.[page]);
        if (priorId && !fileIdPattern.test(priorId))
          throw new Error('Invalid previous reading');
        const prior: DiscoveryPassage[] = priorId
          ? JSON.parse(
              await readFile(path.join(directory, priorId + '.json'), 'utf8')
            )
          : [];
        this.applyDocumentReviews(record, prior);
        if (prior[0]?.reading?.review?.decision === 'confirmed')
          throw new Error(
            'Undo confirmation in Source text before requesting another reading.'
          );
        const reading = additions[0].reading;
        const version = randomUUID();
        const sha256 = record.original?.sha256 ?? record.sha256;
        if (reading) {
          delete reading.review;
          reading.readingId = version;
          reading.originalSha256 = sha256;
          delete reading.previousReadingId;
          if (
            prior[0]?.reading &&
            prior[0].reading.readingId === priorId &&
            prior[0].reading.originalSha256 === sha256
          ) {
            reading.previousReadingId = priorId;
            const normalized = (parts: DiscoveryPassage[]) =>
              parts
                .map(p => p.text)
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (normalized(prior) !== normalized(additions))
              flagReading(
                reading,
                'A previous reading differed. Compare the saved readings with the original.',
                true
              );
          }
          for (const passage of additions) passage.reading = reading;
          const comparison = comparisonFor(reading);
          if (comparison)
            await this.atomicJson(
              directory,
              'comparison-' + version + '.json',
              comparison
            );
        }
        const file = {
          ...record.file,
          updatedAt: Math.max(Date.now(), record.file.updatedAt + 1),
          passageCount:
            record.file.passageCount +
            additions.length -
            (pdf && record.excludedReadings?.[page] ? 0 : prior.length),
        };
        const review = reading && reading.state !== 'machine';
        if (pdf && coverage) {
          record.checkedReadings = 1;
          delete record.excludedReadings?.[page];
          record.visionPages = { ...record.visionPages, [page]: version };
          const reviewPages = (coverage.reviewPages ?? []).filter(
            p => p !== page
          );
          if (review) reviewPages.push(page);
          file.pdfCoverage = coverage.pages
            ? visualInventory(coverage.pages, record.visionPages)
            : { ...coverage };
          if (reviewPages.length)
            file.pdfCoverage.reviewPages = reviewPages.sort((a, b) => a - b);
          else delete file.pdfCoverage.reviewPages;
          file.sourceStatus = pdfSourceStatus(
            file.pdfCoverage,
            file.passageCount
          );
        } else {
          record.version = version;
          delete record.legacyPrimary;
          file.sourceStatus = review ? 'partial' : 'ready';
        }
        await writeFile(
          path.join(directory, version + '.json'),
          JSON.stringify(additions),
          { mode: 0o600, flag: 'wx' }
        );
        await this.writeRecord(directory, { ...record, file });
        return file;
      }
      const prior = await this.readPrimary(directory, record);
      const combined = new Map(prior.map(p => [p.locator, p]));
      for (const p of additions) combined.set(p.locator, p);
      return this.savePassages(
        projectId,
        id,
        [...combined.values()],
        partial,
        ocrPage
      );
    });
  }
  /** Classifies text-free pages: [page, kind] for redacted or blank ones. */
  classifyPdf?: (
    filename: string,
    pages: number[]
  ) => Promise<{ page: number; withheld?: PdfWithheldKind }[]>;
  /**
   * PDFs read before redaction detection list every text-free page as a gap.
   * Recheck those pages once so solid black or blank pages are named as such.
   */
  private classifyPdfGaps(file: DiscoveryFile) {
    const coverage = file.pdfCoverage;
    const classify = this.classifyPdf;
    if (
      !classify ||
      coverage?.state !== 'complete' ||
      coverage.gapsClassified ||
      !coverage.gaps.length
    )
      return;
    const key = this.directory(file.projectId, file.id);
    if (this.indexing.has(key)) return;
    this.indexing.add(key);
    void this.pdfSlot(file.projectId, async () => {
      try {
        const pages = coverage.gaps.flatMap(([first, last]) =>
          Array.from({ length: last - first + 1 }, (_, i) => first + i)
        );
        const kinds = await this.withOriginal(file.projectId, file.id, live =>
          classify(live.path, pages)
        );
        await this.write(async () => {
          const latest = await this.record(file.projectId, file.id);
          const saved = latest.file.pdfCoverage;
          if (saved?.state !== 'complete' || saved.gapsClassified) return;
          const next: PdfCoverage = {
            ...saved,
            gaps: [],
            gapsClassified: true,
          };
          const found = new Map(kinds.map(k => [k.page, k.withheld]));
          for (const [first, last] of saved.gaps)
            for (let page = first; page <= last; page++) {
              const kind = found.get(page);
              if (!kind) addPdfGap(next.gaps, page);
              else addPdfGap((next[kind] = next[kind] ?? []), page);
            }
          await this.publishPdfRecord(key, latest, next);
        });
      } catch {
        // The gap stays listed; reading the original again retries later.
      } finally {
        this.indexing.delete(key);
      }
    }).catch(() => {});
  }
  private ending = false;
  /** Finish the current checkpoint and let the next session resume from it. */
  stopPdfIndexing() {
    this.ending = true;
  }
  schedulePdf(file: DiscoveryFile, retryFailures = false) {
    if (this.ending) return;
    this.classifyPdfGaps(file);
    if (
      file.sourceFormat !== 'pdf' ||
      file.pdfCoverage?.state === 'complete' ||
      file.pdfCoverage?.state === 'stopped' ||
      !this.indexPdf
    )
      return;
    const key = this.directory(file.projectId, file.id);
    if (this.indexing.has(key)) return;
    this.indexing.add(key);
    const index = this.indexPdf;
    // Set when this PDF gives its lane to a PDF of the matter counsel opened.
    let yielded = false;
    // Set when reading stopped and is tried again shortly, from the same page.
    let restart = false;
    void this.pdfSlot(file.projectId, async () => {
      let first: number | undefined;
      let phase = 'load checkpoint';
      try {
        const record = await this.record(file.projectId, file.id);
        let coverage = record.file.pdfCoverage ?? initialCoverage();
        const retryPages = (
          retryFailures ? (coverage.failedPages ?? []) : []
        ).values();
        let fast = false;
        for (;;) {
          if (this.ending) break;
          const retryPage = retryPages.next().value;
          const next = pdfProcessedThrough(coverage) + 1;
          if (
            retryPage === undefined &&
            coverage.pages !== null &&
            next > coverage.pages
          ) {
            if (coverage.state === 'indexing') {
              phase = 'finish checkpoint';
              await this.write(async () => {
                const latest = await this.record(file.projectId, file.id);
                const saved = latest.file.pdfCoverage ?? coverage;
                await this.publishPdfRecord(key, latest, {
                  ...saved,
                  state: finishPdfCoverage(saved),
                });
              });
            }
            break;
          }
          const start = retryPage ?? next;
          const count: number =
            retryPage !== undefined
              ? 1
              : fast && (coverage.pages ?? 0) >= 96
                ? PDF_FAST_BATCH_PAGES
                : PDF_CHECKPOINT_PAGES;
          first = start;
          phase = 'read batch';
          const result = await this.withOriginal(
            file.projectId,
            file.id,
            async (
              live
            ): Promise<{
              batch: PdfIndexBatch;
              count: number;
              sha256?: string;
              recovered: boolean;
              fast: boolean;
            }> => {
              const pending =
                retryPage === undefined &&
                live.sha256 &&
                (await this.readPendingPdf(
                  key,
                  start,
                  coverage.pages,
                  live.sha256
                ));
              if (pending)
                return {
                  ...pending,
                  sha256: live.sha256,
                  recovered: true,
                  fast: false,
                };
              const began = performance.now();
              const batch = await index(live.path, start, count);
              return {
                batch,
                count,
                sha256: live.sha256,
                recovered: false,
                fast:
                  !batch.timeLimited &&
                  performance.now() - began < batch.results.length * 500,
              };
            }
          );
          phase = 'publish checkpoint';
          coverage = await this.commitPdfBatch(
            file,
            coverage,
            start,
            result,
            retryPage !== undefined
          );
          fast = result.fast;
          // Every page so far is saved; the rest is read when its turn
          // comes again.
          if (
            retryPage === undefined &&
            this.focusedPdfWaiting(file.projectId)
          ) {
            yielded = true;
            break;
          }
        }
      } catch (error) {
        console.warn('Ordin PDF indexing stopped', {
          phase,
          first,
          code: ioErrorCode(error),
        });
        restart =
          !(error instanceof PdfInputError) &&
          (this.pdfRestarts.get(key) ?? 0) < 2;
        await this.write(async () => {
          const record = await this.record(file.projectId, file.id);
          const coverage = record.file.pdfCoverage ?? initialCoverage();
          const stopped = { ...coverage, state: 'stopped' as const };
          if (error instanceof PdfInputError) stopped.problem = error.problem;
          try {
            await this.publishPdfRecord(key, record, stopped);
          } catch (error) {
            const code = ioErrorCode(error);
            console.warn('Ordin could not save stopped PDF checkpoint', {
              first,
              code,
            });
            // A full disk can also prevent persisting the stopped status.
            if (code === 'ENOSPC')
              this.notifyIndexUpdate({
                ...record.file,
                updatedAt: Math.max(Date.now(), record.file.updatedAt + 1),
                pdfCoverage: stopped,
              });
          }
        });
      } finally {
        this.indexing.delete(key);
      }
    })
      .then(() => {
        if (this.ending || this.deletedProjects.has(file.projectId)) return;
        if (yielded) this.schedulePdf(file);
        if (restart) {
          // A busy computer can make one batch run out of time. Try again
          // twice before leaving the PDF stopped; finished pages are kept.
          this.pdfRestarts.set(key, (this.pdfRestarts.get(key) ?? 0) + 1);
          const timer = setTimeout(() => {
            if (!this.ending && !this.deletedProjects.has(file.projectId))
              this.retryPdf(file.projectId, file.id).catch(() => {});
          }, this.pdfRestartMs);
          timer.unref?.();
        }
      })
      .catch(() => {});
  }
  private notifyIndexUpdate(file: DiscoveryFile) {
    try {
      this.indexUpdated(file);
    } catch (error) {
      // Renderer delivery cannot invalidate a checkpoint already on disk.
      console.warn('Ordin could not notify renderer of source update', {
        checked: file.pdfCoverage?.checked,
        code: ioErrorCode(error),
      });
    }
  }
  private async readPendingPdf(
    directory: string,
    first: number,
    pages: number | null,
    sha256: string
  ): Promise<{ batch: PdfIndexBatch; count: number } | undefined> {
    try {
      const pending = JSON.parse(
        await readFile(path.join(directory, pdfPendingName), 'utf8')
      );
      const count = pending?.count ?? PDF_CHECKPOINT_PAGES;
      if (
        pending?.visionIndex === 1 &&
        pending.sha256 === sha256 &&
        (count === PDF_CHECKPOINT_PAGES || count === PDF_FAST_BATCH_PAGES) &&
        isPdfBatch(pending.batch, first, pages, count)
      )
        return { batch: pending.batch, count };
    } catch (error) {
      if (ioErrorCode(error) !== 'ENOENT')
        console.warn('Ordin could not read staged PDF batch', { first });
    }
    return undefined;
  }
  private async publishPdfRecord(
    directory: string,
    record: RecordFile,
    coverage: PdfCoverage
  ) {
    const file: DiscoveryFile = {
      ...record.file,
      updatedAt: Math.max(Date.now(), record.file.updatedAt + 1),
      sourceStatus: pdfSourceStatus(coverage, record.file.passageCount),
      pdfCoverage: coverage,
    };
    await this.writeRecord(directory, { ...record, file });
    this.notifyIndexUpdate(file);
    return file;
  }
  private commitPdfBatch(
    file: DiscoveryFile,
    previous: PdfCoverage,
    first: number,
    {
      batch,
      count,
      sha256,
      recovered,
    }: {
      batch: PdfIndexBatch;
      count: number;
      sha256?: string;
      recovered: boolean;
    },
    retry: boolean
  ) {
    return this.write(async () => {
      const directory = this.directory(file.projectId, file.id);
      const record = await this.record(file.projectId, file.id);
      const saved = record.file.pdfCoverage ?? previous;
      const { results, pages } = batch;
      if (
        (!retry && pdfProcessedThrough(saved) + 1 !== first) ||
        !isPdfBatch(batch, first, saved.pages, count)
      )
        throw new Error('Incomplete PDF batch');
      if (batch.inventoryOnly) {
        const coverage = visualInventory(pages, record.visionPages);
        if (saved.reviewPages?.length) coverage.reviewPages = saved.reviewPages;
        await this.publishPdfRecord(directory, record, coverage);
        return coverage;
      }
      if (
        retry &&
        (!saved.failedPages?.includes(first) ||
          'processingFailed' in results[0])
      )
        return saved;
      const coverage: PdfCoverage = {
        ...saved,
        pages,
        gaps: saved.gaps.map(([a, b]) => [a, b]),
      };
      const base = new Set(
        (await this.readPrimary(directory, record)).map(p => p.locator)
      );
      const passages: DiscoveryPassage[] = [];
      const failedPages = (saved.failedPages ?? []).filter(
        page => !retry || page !== first
      );
      for (const page of results) {
        if ('processingFailed' in page) {
          failedPages.push(page.page);
          continue;
        }
        coverage.checked++;
        if (page.passages.length) coverage.searchable++;
        if (page.unreadable) addPdfGap(coverage.gaps, page.page);
        else if (page.withheld) {
          const ranges = (coverage[page.withheld] = (
            coverage[page.withheld] ?? []
          ).map(([a, b]): [number, number] => [a, b]));
          addPdfGap(ranges, page.page);
        }
        passages.push(...page.passages);
      }
      if (failedPages.length) coverage.failedPages = failedPages;
      else delete coverage.failedPages;
      coverage.state =
        !retry && pdfProcessedThrough(coverage) === pages
          ? finishPdfCoverage(coverage)
          : 'indexing';
      if (!retry && sha256 && !recovered)
        await this.atomicJson(directory, pdfPendingName, {
          visionIndex: 1,
          sha256,
          batch,
          count,
        });
      const shard = retry ? (`retry-${first}` as const) : first;
      const shardName = 'pdf-' + shard + '.json';
      const hasShard =
        recovered &&
        (await readFile(path.join(directory, shardName), 'utf8').then(
          staged => staged === JSON.stringify(passages),
          () => false
        ));
      if (!hasShard) await this.atomicJson(directory, shardName, passages);
      record.pdfBatches = [...(record.pdfBatches ?? []), shard];
      record.pdfPassageCount = (record.pdfPassageCount ?? 0) + passages.length;
      record.file.passageCount += passages.filter(
        p => !base.has(p.locator)
      ).length;
      await this.publishPdfRecord(directory, record, coverage);
      if (!retry)
        await rm(path.join(directory, pdfPendingName), { force: true }).catch(
          () => {}
        );
      return coverage;
    });
  }
  async retryPdf(projectId: string, id: string) {
    const file = await this.write(async () => {
      const record = await this.record(projectId, id);
      if (record.file.sourceFormat !== 'pdf') throw new Error('PDF required');
      const coverage = record.file.pdfCoverage ?? initialCoverage();
      if (coverage.state !== 'stopped') {
        // If the disk filled, the saved checkpoint may still say indexing.
        return {
          ...record.file,
          updatedAt: Math.max(Date.now(), record.file.updatedAt + 1),
        };
      }
      return this.publishPdfRecord(this.directory(projectId, id), record, {
        ...coverage,
        state: 'indexing',
      });
    });
    this.schedulePdf(file, true);
    return file;
  }
  async resumePdfs() {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(
      () => []
    );
    for (const project of entries) {
      if (!project.isDirectory() || !/^[a-f0-9]{64}$/.test(project.name))
        continue;
      const directory = path.join(this.root, project.name);
      for (const entry of await readdir(directory, {
        withFileTypes: true,
      }).catch(() => [])) {
        if (!entry.isDirectory() || !fileIdPattern.test(entry.name)) continue;
        try {
          const candidate: RecordFile = JSON.parse(
            await readFile(
              path.join(directory, entry.name, 'record.json'),
              'utf8'
            )
          );
          const id = candidate.file.projectId;
          if (path.dirname(this.directory(id, entry.name)) === directory) {
            const { file } = await this.record(id, entry.name);
            // A PDF that stopped last time is read again from where it
            // stopped, once per launch.
            if (file.pdfCoverage?.problem) continue;
            if (file.pdfCoverage?.state === 'stopped')
              await this.retryPdf(id, entry.name);
            else this.schedulePdf(file);
          }
        } catch {
          // An unreadable record must not block other pending files.
        }
      }
    }
  }
  importVerifiedPath(projectId: string, filename: string, sha256: string) {
    return this.importPaths(projectId, [filename], sha256);
  }
  importPaths(
    projectId: string,
    paths: string[],
    expectedSha256?: string,
    allowExactDuplicates?: boolean,
    onProgress?: (progress: ImportProgress) => void
  ) {
    const operation = this.queue.then(() =>
      this.importBatch(
        projectId,
        paths,
        expectedSha256,
        allowExactDuplicates ?? !!expectedSha256,
        onProgress
      )
    );
    this.queue = operation.catch(() => {});
    return operation;
  }
  private async productionFiles(projectId: string) {
    const directory = this.directory(projectId);
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      }
    );
    const rows = await mapMetadata(
      entries,
      async (entry): Promise<ExistingProductionFile | undefined> => {
        if (!entry.isDirectory() || !fileIdPattern.test(entry.name)) return;
        const removed = await this.isRemoved(path.join(directory, entry.name));
        try {
          const record = await this.record(projectId, entry.name, true);
          return {
            file: record.file,
            sha256:
              record.original?.sha256 ?? record.sha256 ?? record.file.sha256,
            removed,
          };
        } catch {
          // An unreadable record must not make a supplement disappear.
          return;
        }
      }
    );
    return rows.filter((row): row is ExistingProductionFile => !!row);
  }
  private async importBatch(
    projectId: string,
    paths: string[],
    expectedSha256?: string,
    allowExactDuplicates = false,
    onProgress?: (progress: ImportProgress) => void
  ) {
    const dir = this.directory(projectId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const files: DiscoveryFile[] = [];
    const skipped: string[] = [];
    const productionId = randomUUID();
    const startedAt = Date.now();
    let receivedAt = startedAt;
    let productionName =
      'Production received ' + new Date(startedAt).toISOString().slice(0, 10);
    const expected: ProductionExpected[] = [];
    const evidenceInputs: ProductionInput[] = [];
    const manifestEvidence: ProductionInput[] = [];
    for (const filename of paths) {
      let inputs: ProductionInput[];
      try {
        inputs = await productionInputsForPath(filename);
      } catch {
        skipped.push(publicName(filename) + ' — Could not link this file.');
        continue;
      }
      for (const input of inputs) {
        const manifest = await readProductionManifest(input.filename);
        if (!manifest) {
          evidenceInputs.push(input);
          continue;
        }
        if (manifest.error) {
          skipped.push(input.name + ' — ' + manifest.error);
          continue;
        }
        if (manifest.name) productionName = manifest.name;
        if (manifest.receivedAt) receivedAt = manifest.receivedAt;
        const canonicalBase = await realpath(
          path.dirname(input.filename)
        ).catch(() => undefined);
        for (const item of manifest.expected) {
          expected.push(item);
          const identityPath = expectedProductionPath(item);
          const candidate = path.resolve(
            path.dirname(input.filename),
            identityPath
          );
          try {
            const canonicalCandidate = await realpath(candidate);
            if (
              canonicalBase &&
              productionPathContained(canonicalBase, canonicalCandidate) &&
              (await stat(canonicalCandidate)).isFile()
            )
              manifestEvidence.push({
                filename: canonicalCandidate,
                name: publicName(canonicalCandidate),
                productionPath: identityPath,
              });
          } catch {
            // Missing or unresolvable expected files remain unfulfilled.
          }
        }
      }
    }
    const seenEvidence = new Map<string, ProductionInput>();
    for (const input of evidenceInputs) {
      const key = path.resolve(input.filename);
      if (!seenEvidence.has(key)) seenEvidence.set(key, input);
    }
    for (const input of manifestEvidence) {
      const key = path.resolve(input.filename);
      const scanned = seenEvidence.get(key);
      if (scanned) {
        scanned.productionPath = input.productionPath;
        continue;
      }
      seenEvidence.set(key, input);
      evidenceInputs.push(input);
    }
    const productionItems: ProductionItem[] = [];
    // Keep the first active duplicate and the newest replacement independently.
    // Scanning and sorting all earlier exhibits per input made imports quadratic.
    const byDigest = new Map<string, ExistingProductionFile>();
    const newestByPath = new Map<string, ExistingProductionFile>();
    const newestByBates = new Map<string, ExistingProductionFile>();
    const firstActiveByPath = new Map<string, ExistingProductionFile>();
    const firstActiveByBates = new Map<string, ExistingProductionFile>();
    const activePathsByName = new Map<string, Set<string>>();
    const order = new Map<ExistingProductionFile, number>();
    const addPrior = (item: ExistingProductionFile) => {
      const { file, sha256, removed } = item;
      const key = productionKey(fileProductionPath(file));
      const newest = (
        map: Map<string, ExistingProductionFile>,
        key: string
      ) => {
        const old = map.get(key);
        if (!old || old.file.updatedAt < file.updatedAt) map.set(key, item);
      };
      newest(newestByPath, key);
      if (file.bates) newest(newestByBates, file.bates);
      if (removed) return;
      order.set(item, order.size);
      if (sha256 && !byDigest.has(sha256)) byDigest.set(sha256, item);
      if (!firstActiveByPath.has(key)) firstActiveByPath.set(key, item);
      if (file.bates && !firstActiveByBates.has(file.bates))
        firstActiveByBates.set(file.bates, item);
      const name = productionKey(file.name);
      const paths = activePathsByName.get(name) ?? new Set<string>();
      paths.add(key);
      activePathsByName.set(name, paths);
    };
    for (const item of await this.productionFiles(projectId)) addPrior(item);
    // Reverse insertion lets pop() consume the earliest unused manifest row.
    const usedExpected = new Set<number>();
    const hashes = new Map<string, number[]>();
    const pathsWithoutHash = new Map<string, number[]>();
    const pathsWithHash = new Map<string, number[]>();
    for (let index = expected.length - 1; index >= 0; index--) {
      const row = expected[index];
      const push = (map: Map<string, number[]>, key: string) => {
        const indices = map.get(key) ?? [];
        indices.push(index);
        map.set(key, indices);
      };
      const key = productionKey(expectedProductionPath(row));
      if (row.sha256) {
        push(hashes, row.sha256);
        push(pathsWithHash, key);
      } else push(pathsWithoutHash, key);
    }
    const take = (indices?: number[]) => {
      while (indices?.length) {
        const index = indices[indices.length - 1];
        if (!usedExpected.has(index)) return index;
        indices.pop();
      }
      return -1;
    };
    const matchExpected = (identityPath: string, sha256: string) => {
      const index = take(hashes.get(sha256));
      return index >= 0
        ? index
        : take(pathsWithoutHash.get(productionKey(identityPath)));
    };
    // Originals are read and fingerprinted a few files ahead of the ordered
    // decisions below, so a long video does not hold up the photos behind it.
    // Duplicates, replacements and manifest rows are still decided strictly in
    // production order. Text is only read ahead for files that are not
    // already in the project.
    const progress = await importProgress(
      projectId,
      evidenceInputs,
      onProgress
    );
    const prepare = async (index: number) => {
      const { filename, name } = evidenceInputs[index];
      const resolved = await realpath(filename);
      const input = await openOriginalFile(resolved);
      try {
        const sha256 = await hashOriginal(input.handle, bytes =>
          progress.read(index, bytes)
        );
        await input.check();
        if (expectedSha256 && sha256 !== expectedSha256)
          throw new ImportSkip('Original is missing or changed since export.');
        const format = sourceFormat(name);
        let extracted: ExtractedSource | undefined;
        if (
          format !== 'image' &&
          (allowExactDuplicates || !byDigest.has(sha256)) &&
          format !== 'pdf' &&
          !usesTextIndex({ sourceFormat: format, size: input.size, name }) &&
          format !== 'other' &&
          (input.size <= MAX_PARSE_BYTES || /\.ufdr$/i.test(resolved))
        ) {
          try {
            const result = await this.extract(format, resolved);
            if (!result.passages.length || validPassages(result.passages))
              extracted = result;
          } catch {
            /* Keep the link even if the document cannot be parsed. */
          }
          if ((await hashOriginal(input.handle)) !== sha256) {
            throw new OriginalError('changed');
          }
        }
        return { resolved, input, sha256, extracted };
      } catch (error) {
        await input.handle.close();
        throw error;
      }
    };
    const ahead = new Map<number, ReturnType<typeof prepare>>();
    let started = 0;
    for (let index = 0; index < evidenceInputs.length; index++) {
      for (
        ;
        started < Math.min(evidenceInputs.length, index + importLookahead);
        started++
      ) {
        const task = prepare(started);
        task.catch(() => {});
        ahead.set(started, task);
      }
      const evidence = evidenceInputs[index];
      const name = evidence.name;
      const productionPath = evidence.productionPath;
      let stage: string | undefined;
      try {
        const task = ahead.get(index);
        ahead.delete(index);
        if (!task) throw new Error('Import step missing');
        const ready = await task;
        const { resolved, input, sha256 } = ready;
        try {
          const expectedIndex = matchExpected(productionPath, sha256);
          const conflictIndex =
            expectedIndex >= 0
              ? -1
              : take(pathsWithHash.get(productionKey(productionPath)));
          const usedIndex = expectedIndex >= 0 ? expectedIndex : conflictIndex;
          const expectation = usedIndex >= 0 ? expected[usedIndex] : undefined;
          const digestConflict = conflictIndex >= 0;
          const duplicate = byDigest.get(sha256);
          if (duplicate && !allowExactDuplicates) {
            await input.check();
            if (usedIndex >= 0) usedExpected.add(usedIndex);
            productionItems.push({
              name,
              productionPath,
              status: digestConflict ? 'ambiguous' : 'duplicate',
              sha256,
              ...(expectation?.sha256
                ? { expectedSha256: expectation.sha256 }
                : {}),
              ...(expectation?.bates ? { bates: expectation.bates } : {}),
              fileId: duplicate.file.id,
              duplicateOfFileId: duplicate.file.id,
              ...(digestConflict
                ? { unresolvedExpectation: true as const }
                : {}),
            });
            continue;
          }
          const key = productionKey(productionPath);
          const pathReplaced = newestByPath.get(key);
          const batesReplaced = expectation?.bates
            ? newestByBates.get(expectation.bates)
            : undefined;
          const splitIdentity =
            !!pathReplaced &&
            !!batesReplaced &&
            pathReplaced.file.id !== batesReplaced.file.id;
          const replacementCandidate = pathReplaced ?? batesReplaced;
          const replaced =
            digestConflict ||
            splitIdentity ||
            (replacementCandidate?.removed &&
              replacementCandidate.sha256 === sha256)
              ? undefined
              : replacementCandidate;
          const otherPaths = activePathsByName.get(productionKey(name));
          const ambiguous =
            !replaced &&
            (digestConflict ||
              splitIdentity ||
              (otherPaths && (otherPaths.size > 1 || !otherPaths.has(key))));
          const format = sourceFormat(name);
          const extracted: ExtractedSource = ready.extracted ?? {
            sourceStatus:
              format === 'other' ||
              (format === 'image' && input.size > MAX_PARSE_BYTES)
                ? 'unsupported'
                : format === 'image'
                  ? 'no-text'
                  : 'failed',
            passages: [],
          };
          const indexText = usesTextIndex({
            sourceFormat: format,
            size: input.size,
            name,
          });
          const streamingPdf = format === 'pdf' && !!this.indexPdf;
          await input.check();
          const file: DiscoveryFile = {
            id: randomUUID(),
            projectId,
            name,
            size: input.size,
            updatedAt: Date.now(),
            sourceFormat: format,
            sourceStatus: extracted.sourceStatus,
            passageCount: extracted.passages.length,
            coverageNotes: extracted.coverageNotes,
            originalStorage: 'linked',
            sha256,
            ...(expectation?.bates ? { bates: expectation.bates } : {}),
            productionPath,
            productionId,
            productionName,
            receivedAt,
            ...(replaced ? { replacesFileId: replaced.file.id } : {}),
            ...(streamingPdf ? { pdfCoverage: initialCoverage() } : {}),
          };
          stage = await mkdtemp(path.join(dir, '.import-'));
          await this.persist(stage, file, extracted.passages, {
            original: { path: resolved, sha256 },
          });
          await rename(stage, this.directory(projectId, file.id));
          stage = undefined;
          const imported = indexText
            ? await this.indexText(projectId, file.id).catch(() => file)
            : file;
          files.push(imported);
          if (usedIndex >= 0) usedExpected.add(usedIndex);
          addPrior({ file: imported, sha256 });
          this.rememberVerified(
            this.queryKey(input, imported, resolved, sha256)
          );
          productionItems.push({
            name,
            productionPath,
            status: replaced ? 'replacement' : ambiguous ? 'ambiguous' : 'new',
            sha256,
            ...(expectation?.sha256
              ? { expectedSha256: expectation.sha256 }
              : {}),
            ...(expectation?.bates ? { bates: expectation.bates } : {}),
            fileId: imported.id,
            ...(replaced ? { replacesFileId: replaced.file.id } : {}),
            ...(digestConflict ? { unresolvedExpectation: true as const } : {}),
          });
        } finally {
          await input.handle.close();
        }
      } catch (error) {
        skipped.push(
          name +
            ' — ' +
            (error instanceof OriginalError || error instanceof ImportSkip
              ? error.message
              : 'Could not link this file.')
        );
      } finally {
        if (stage)
          await rm(stage, { recursive: true, force: true }).catch(() => {});
        progress.finish(index);
      }
    }
    expected.forEach((item, index) => {
      if (usedExpected.has(index)) return;
      const key = productionKey(expectedProductionPath(item));
      const samePath = firstActiveByPath.get(key);
      const sameBates = item.bates
        ? firstActiveByBates.get(item.bates)
        : undefined;
      const first =
        samePath && sameBates
          ? (order.get(samePath) ?? Infinity) <
            (order.get(sameBates) ?? Infinity)
            ? samePath
            : sameBates
          : (samePath ?? sameBates);
      const exact = item.sha256 ? byDigest.get(item.sha256) : first;
      const conflict = item.sha256 && !exact ? first : undefined;
      const base = {
        name: item.name,
        ...(item.productionPath ? { productionPath: item.productionPath } : {}),
        ...(item.sha256 ? { expectedSha256: item.sha256 } : {}),
        ...(item.bates ? { bates: item.bates } : {}),
      };
      productionItems.push(
        exact
          ? {
              ...base,
              status: 'duplicate',
              ...(exact.sha256 ? { sha256: exact.sha256 } : {}),
              fileId: exact.file.id,
              duplicateOfFileId: exact.file.id,
            }
          : conflict
            ? {
                ...base,
                status: 'ambiguous',
                ...(conflict.sha256 ? { sha256: conflict.sha256 } : {}),
                fileId: conflict.file.id,
                unresolvedExpectation: true as const,
              }
            : { ...base, status: 'missing' }
      );
    });
    return {
      files,
      skipped,
      ...(productionItems.length
        ? {
            production: {
              id: productionId,
              name: productionName,
              receivedAt,
              items: productionItems,
            },
          }
        : {}),
    };
  }
}
