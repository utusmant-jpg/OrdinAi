import { fork } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type {
  DiscoveryPassage,
  EvidenceRegion,
  PdfPreview,
  PdfWithheldKind,
  RedactedPdfPreview,
} from '../../shared/ordin-discovery';
import { PhotoInputError, type PhotoProblem } from './photo-error';

export type IndexedPage = {
  page: number;
  passages: DiscoveryPassage[];
  unreadable: boolean;
  /** A page with no text whose image is solid black or plain white. */
  withheld?: PdfWithheldKind;
};
export const PDF_CHECKPOINT_PAGES = 6;
export const PDF_FAST_BATCH_PAGES = 24;
export type PdfBatch = {
  pages: number;
  results: IndexedPage[];
  timeLimited?: true;
};
type FailedPage = { page: number; processingFailed: true };
export type PdfIndexBatch = {
  inventoryOnly?: true;
  pages: number;
  results: (IndexedPage | FailedPage)[];
  timeLimited?: true;
};
export type PdfTile = {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  skew: number;
  region: EvidenceRegion;
};
export class PdfInputError extends Error {
  constructor(readonly problem: 'password' | 'corrupt') {
    super(
      problem === 'password'
        ? 'The PDF requires a password. Provide an unlocked copy for processing.'
        : 'The PDF is damaged. Verify the original and request a readable copy.'
    );
  }
}
export type VisionRaster = {
  mime: 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
  width: number;
  height: number;
  sideways?: boolean;
};
export type PdfJob =
  | { kind: 'export-text'; filename: string }
  | { kind: 'photo'; filename: string }
  | { kind: 'tiles'; filename: string; page: number }
  | {
      kind: 'preview' | 'png' | 'vision-page';
      filename: string;
      page: number;
      edge: number;
      quarterTurn?: -1 | 1;
    }
  | { kind: 'redact-pdf'; filename: string; pages: string; terms: string[] }
  | { kind: 'index'; filename: string; first: number; count: number }
  | { kind: 'classify'; filename: string; pages: number[] };
export type DocumentJob =
  | PdfJob
  | { kind: 'verify-crop'; png: Uint8Array }
  | { kind: 'public-pdf'; bytes: Uint8Array; native: boolean };

export type PublicPdfText = {
  pdfPages: number;
  text: string;
  incomplete?: true;
  ocrPages?: number[];
};

export function readPublicPdf(
  bytes: Uint8Array,
  native: boolean,
  signal: AbortSignal,
  entry = documentToolPath('pdf-process.mjs')
) {
  return startPdfJob<PublicPdfText>(
    { kind: 'public-pdf', bytes, native },
    signal,
    entry
  );
}

// Crop checks are an optional confirmation of a model-proposed highlight.
// Native/worker failures must not block chat or reach the main process.
export function verifyCropText(
  png: Uint8Array,
  signal?: AbortSignal,
  entry = documentToolPath('pdf-process.mjs')
) {
  return startPdfJob<string[]>({ kind: 'verify-crop', png }, signal, entry);
}

const failedMessage =
  'Ordin could not open or render the PDF. Check that the original opens and is unlocked.';
type ActivePage = { page: number; pages: number };
export type RedactedPdfWorkerResult =
  | {
      status: 'complete';
      bytes: Uint8Array;
      sha256: string;
      includedPages: number[];
      regions: RedactedPdfPreview['regions'];
      extractedText: string;
      redactionCount: number;
      previews: RedactedPdfPreview['previews'];
    }
  | { status: 'failed'; error: string };
export type PdfWorkerReply<T = unknown> =
  | { activePage: ActivePage }
  | { value: T }
  | {
      failed: true;
      photoProblem?: PhotoProblem;
      problem?: 'password' | 'corrupt';
    };
class PdfReaderExited extends Error {
  constructor(readonly activePage: ActivePage | undefined) {
    super(failedMessage);
  }
}

export function documentToolPath(entry: string) {
  const packaged = __dirname.split(path.sep).includes('app.asar');
  return path.join(
    packaged ? path.resolve(__dirname, '../..') : __dirname,
    'document-tools',
    entry
  );
}

export function runPdfJob<T>(
  job: PdfJob,
  signal?: AbortSignal,
  entry = documentToolPath('pdf-process.mjs')
): Promise<T> {
  signal?.throwIfAborted();
  return startPdfJob<T>(job, signal, entry).catch(async error => {
    if (
      (job.kind !== 'index' && job.kind !== 'preview') ||
      !(error instanceof PdfReaderExited)
    )
      throw error;
    // The worker returned no result. Try the same request once in a fresh process.
    await delay(job.kind === 'preview' ? 100 : 500, undefined, { signal });
    return startPdfJob<T>(job, signal, entry);
  });
}

type IndexJob = Extract<PdfJob, { kind: 'index' }>;

async function indexPdfPage(
  job: IndexJob,
  signal: AbortSignal | undefined,
  entry: string
): Promise<PdfIndexBatch> {
  const result = await startPdfJob<PdfBatch>(job, signal, entry).catch(
    (error: unknown) => {
      if (error instanceof PdfReaderExited) return error;
      throw error;
    }
  );
  if (!(result instanceof PdfReaderExited)) return result;

  await delay(100, undefined, { signal });
  return startPdfJob<PdfIndexBatch>(job, signal, entry).catch(
    (error: unknown) => {
      const active = result.activePage;
      if (
        !(error instanceof PdfReaderExited) ||
        active?.page !== job.first ||
        error.activePage?.page !== active.page ||
        error.activePage.pages !== active.pages
      )
        throw error;
      // Both isolated workers opened the PDF and began the same page.
      return {
        pages: active.pages,
        results: [{ page: active.page, processingFailed: true }],
      };
    }
  );
}

export async function indexSavedPdf(
  filename: string,
  first: number,
  count: number,
  signal?: AbortSignal,
  entry = documentToolPath('pdf-process.mjs')
): Promise<PdfIndexBatch> {
  const job: IndexJob = { kind: 'index', filename, first, count };
  if (count === 1) return indexPdfPage(job, signal, entry);
  try {
    return await runPdfJob<PdfBatch>(job, signal, entry);
  } catch (error) {
    if (!(error instanceof PdfReaderExited) || count < 2) throw error;
    const results: PdfIndexBatch['results'] = [];
    let pages: number | undefined;
    for (
      let page = first;
      page < first + count && (pages === undefined || page <= pages);
      page++
    ) {
      const batch = await indexPdfPage(
        { ...job, first: page, count: 1 },
        signal,
        entry
      );
      if (
        !Number.isSafeInteger(batch?.pages) ||
        batch.pages < first ||
        (pages !== undefined && batch.pages !== pages) ||
        !Array.isArray(batch.results) ||
        batch.results.length !== (page <= batch.pages ? 1 : 0) ||
        (batch.results.length && batch.results[0]?.page !== page)
      )
        throw new Error('Incomplete PDF recovery batch.');
      if (batch.inventoryOnly)
        return {
          ...batch,
          results: Array.from(
            { length: Math.min(count, batch.pages - first + 1) },
            (_, offset) => ({
              page: first + offset,
              passages: [],
              unreadable: true,
            })
          ),
        };
      pages = batch.pages;
      results.push(...batch.results);
    }
    // An outage across all isolated attempts cannot advance the checkpoint.
    if (
      pages === undefined ||
      !results.some(page => !('processingFailed' in page))
    )
      throw error;
    return { pages, results };
  }
}

async function startPdfJob<T>(
  job: DocumentJob,
  signal: AbortSignal | undefined,
  entry: string
): Promise<T> {
  // A native PDF or canvas failure must not terminate Electron's main process.
  const utility = process.versions.electron
    ? (await import('electron')).utilityProcess
    : undefined;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = 'PDF';
    const message = failedMessage;
    const worker = utility
      ? utility.fork(entry, [], { serviceName: 'Ordin ' + reader + ' reader' })
      : fork(entry, [], { execArgv: [], serialization: 'advanced' });
    let settled = false;
    let activePage: ActivePage | undefined;
    const finish = (error?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.kill();
      if (error) reject(error);
      else resolve(value as T);
    };
    const fail = () => finish(new Error(message));
    const abort = () => finish(new Error('PDF operation canceled.'));
    // A batch that runs too long is treated like a reader that stopped:
    // the pages are tried again in smaller steps instead of stopping the PDF.
    const timer = setTimeout(
      job.kind === 'index'
        ? () => finish(new PdfReaderExited(activePage))
        : fail,
      job.kind === 'index'
        ? 180_000
        : job.kind === 'verify-crop'
          ? 15_000
          : 65_000
    );
    signal?.addEventListener('abort', abort, { once: true });
    const workerEvents: EventEmitter = worker;
    workerEvents.on('message', (message: PdfWorkerReply<T>) => {
      if ('activePage' in message) {
        if (
          job.kind === 'export-text' &&
          message.activePage.page > (activePage?.page ?? 0)
        )
          timer.refresh();
        activePage = message.activePage;
      } else if ('value' in message) finish(undefined, message.value);
      else if (job.kind === 'photo')
        finish(new PhotoInputError(message.photoProblem ?? 'decode'));
      else if (message.problem === 'password' || message.problem === 'corrupt')
        finish(new PdfInputError(message.problem));
      else fail();
    });
    workerEvents.on('error', fail);
    workerEvents.once('exit', (code: number | null) => {
      if (!settled) {
        console.warn('Ordin ' + reader + ' reader exited without a result', {
          code,
          kind: job.kind,
          ...(job.kind === 'index'
            ? { first: job.first, count: job.count }
            : 'page' in job
              ? { page: job.page }
              : {}),
          ...(activePage && { startedPage: activePage.page }),
        });
        finish(new PdfReaderExited(activePage));
      }
    });
    worker.once('spawn', () => {
      if (settled) return;
      try {
        if ('postMessage' in worker) worker.postMessage(job);
        else
          worker.send(job, error => {
            if (error) fail();
          });
      } catch {
        fail();
      }
    });
    if (signal?.aborted) abort();
  });
}

export function redactSavedPdf(
  filename: string,
  pages: string,
  terms: string[],
  signal?: AbortSignal,
  entry?: string
) {
  return runPdfJob<RedactedPdfWorkerResult>(
    { kind: 'redact-pdf', filename, pages, terms },
    signal,
    entry
  );
}

export function previewSavedPdf(
  filename: string,
  page: number,
  edge: number,
  signal?: AbortSignal,
  entry?: string
) {
  return runPdfJob<PdfPreview>(
    { kind: 'preview', filename, page, edge },
    signal,
    entry
  );
}
