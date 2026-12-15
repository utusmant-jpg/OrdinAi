import {
  type ImportProgress,
  pdfProcessedThrough,
} from '@affine/electron/ordin-discovery';
import { type CSSProperties, useEffect, useState } from 'react';

import type { LibraryFile } from '../workspace-state';

const count = new Intl.NumberFormat();
function plural(n: number, one: string, many = one + 's') {
  return count.format(n) + ' ' + (n === 1 ? one : many);
}

/** Rounded, plain estimate of the time remaining. */
export function timeLeftLabel(seconds: number) {
  if (seconds < 50) return 'Less than a minute left';
  if (seconds < 90) return 'About a minute left';
  const minutes = seconds / 60;
  if (minutes < 15) return `About ${Math.round(minutes)} minutes left`;
  if (minutes < 115) return `About ${Math.round(minutes / 5) * 5} minutes left`;
  return `About ${Math.round(minutes / 60)} hours left`;
}

/**
 * Share of an import that is finished. Reading large videos takes time in
 * proportion to their size, while photos and documents take time per file, so
 * both measures count equally.
 */
export function importFraction(progress: ImportProgress) {
  if (!progress.filesTotal) return 0;
  const files = progress.filesDone / progress.filesTotal;
  if (!progress.bytesTotal) return files;
  return (files + progress.bytesDone / progress.bytesTotal) / 2;
}

/** Seconds left for an import, once enough of it has run to tell. */
export function importSecondsLeft(
  progress: ImportProgress,
  startedAt: number,
  now: number
) {
  const fraction = importFraction(progress);
  const elapsed = (now - startedAt) / 1000;
  if (elapsed < 3 || fraction < 0.02 || fraction >= 1) return undefined;
  return (elapsed * (1 - fraction)) / fraction;
}

/** Status line, progress bar and estimate while files are being added. */
export function ImportProgressNotice({
  projectId,
  folder,
}: {
  projectId: string;
  folder: boolean;
}) {
  const [state, setState] = useState<{
    progress: ImportProgress;
    startedAt: number;
    now: number;
  }>();
  useEffect(() => {
    const listen = window.ordinDiscovery?.onImportProgress;
    if (!listen) return;
    return listen(progress => {
      if (progress.projectId !== projectId) return;
      const now = Date.now();
      setState(current => ({
        progress,
        startedAt: current?.startedAt ?? now,
        now,
      }));
    });
  }, [projectId]);
  const progress = state?.progress;
  if (!state || !progress?.filesTotal)
    return (
      <p className="ordin-library-notice" data-tone="info" role="status">
        <span className="o-spinner" aria-hidden="true" />
        {folder
          ? 'Looking through the folder. Originals stay where they are…'
          : 'Adding files without copying the originals…'}
      </p>
    );
  const fraction = importFraction(progress);
  const seconds = importSecondsLeft(progress, state.startedAt, state.now);
  const done = progress.filesDone >= progress.filesTotal;
  return (
    <div
      className="ordin-library-notice ordin-library-progress"
      data-tone="info"
    >
      <p role="status">
        {done
          ? 'Finishing up…'
          : `Adding ${count.format(progress.filesDone + 1)} of ${plural(progress.filesTotal, 'file')}…`}
        <span className="ordin-library-progress-detail">
          {done
            ? 'Saving the file list.'
            : seconds === undefined
              ? 'Working out how long this will take. Originals stay where they are.'
              : timeLeftLabel(seconds) + '. Originals stay where they are.'}
        </span>
      </p>
      <ProgressMeter value={fraction} label="Adding files" />
    </div>
  );
}

function ProgressMeter({ value, label }: { value: number; label: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span
      className="ordin-library-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      style={{ '--value': percent / 100 } as CSSProperties}
    />
  );
}

type WatchedPdf = { processed: number; pages: number | null; done: boolean };
/** PDF pages read while the Files page was open. */
export type PageReading = {
  startedAt: number;
  pagesRead: number;
  files: Map<string, WatchedPdf>;
};

/**
 * Follows the PDFs being prepared. Pages read while the page is open give the
 * reading speed; files that finish stay counted so the totals do not jump.
 * Returns undefined once nothing is being prepared.
 */
export function trackPageReading(
  previous: PageReading | undefined,
  files: LibraryFile[],
  now: number
): PageReading | undefined {
  const indexing = files.filter(f => f.pdfCoverage?.state === 'indexing');
  if (!indexing.length) return undefined;
  const watched = new Map(previous?.files);
  let pagesRead = previous?.pagesRead ?? 0;
  const byId = new Map(files.map(f => [f.id, f]));
  for (const [id, entry] of watched) {
    const file = byId.get(id);
    if (!file?.pdfCoverage) watched.delete(id);
    else if (file.pdfCoverage.state !== 'indexing' && !entry.done) {
      const pages = file.pdfCoverage.pages ?? entry.pages;
      const processed = Math.max(
        entry.processed,
        pdfProcessedThrough(file.pdfCoverage)
      );
      pagesRead += processed - entry.processed;
      watched.set(id, { processed, pages, done: true });
    }
  }
  for (const file of indexing) {
    const coverage = file.pdfCoverage;
    if (!coverage) continue;
    const processed = pdfProcessedThrough(coverage);
    const entry = watched.get(file.id);
    if (entry && !entry.done && processed > entry.processed)
      pagesRead += processed - entry.processed;
    watched.set(file.id, { processed, pages: coverage.pages, done: false });
  }
  return {
    startedAt: previous?.startedAt ?? now,
    pagesRead,
    files: watched,
  };
}

/** Pages read and left, with an estimate once the reading speed is known. */
export function pageReadingSummary(
  reading: PageReading,
  files: LibraryFile[],
  now: number
) {
  let pagesDone = 0,
    pagesKnown = 0,
    pagesLeft = 0,
    waiting = 0;
  for (const entry of reading.files.values()) {
    if (entry.pages === null) {
      if (!entry.done) waiting++;
      pagesDone += entry.processed;
      continue;
    }
    const processed = entry.done
      ? entry.pages
      : Math.min(entry.processed, entry.pages);
    pagesDone += processed;
    pagesKnown += entry.pages;
    pagesLeft += entry.pages - processed;
  }
  const counted = files.filter(
    f => f.pdfCoverage?.pages !== null && f.pdfCoverage?.pages !== undefined
  );
  const averagePages = counted.length
    ? counted.reduce((sum, f) => sum + (f.pdfCoverage?.pages ?? 0), 0) /
      counted.length
    : undefined;
  const estimatedLeft =
    waiting && averagePages === undefined
      ? undefined
      : pagesLeft + waiting * (averagePages ?? 0);
  const elapsed = (now - reading.startedAt) / 1000;
  const seconds =
    estimatedLeft !== undefined && elapsed >= 20 && reading.pagesRead >= 2
      ? estimatedLeft / (reading.pagesRead / elapsed)
      : undefined;
  return {
    pagesDone,
    pagesKnown,
    waiting,
    fraction:
      estimatedLeft !== undefined && pagesDone + estimatedLeft > 0
        ? pagesDone / (pagesDone + estimatedLeft)
        : undefined,
    seconds,
  };
}

/** One line describing text preparation, for the Files toolbar. */
export function preparationLabel(
  summary: ReturnType<typeof pageReadingSummary> | undefined,
  images: number
) {
  const parts: string[] = [];
  if (summary) {
    if (summary.pagesKnown)
      parts.push(
        `Reading pages: ${count.format(summary.pagesDone)} of ${count.format(summary.pagesKnown)}`
      );
    else parts.push('Reading pages');
    if (summary.waiting)
      parts.push(`${plural(summary.waiting, 'more PDF')} waiting`);
  }
  if (images) parts.push(`reading text in ${plural(images, 'photo')}`);
  if (summary?.seconds !== undefined)
    parts.push(timeLeftLabel(summary.seconds));
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Live page counts and estimate for files whose text is being prepared. */
export function TextPreparationProgress({ files }: { files: LibraryFile[] }) {
  const [reading, setReading] = useState<PageReading>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const at = Date.now();
    setNow(at);
    setReading(previous => trackPageReading(previous, files, at));
  }, [files]);
  const images = files.filter(f => f.imageOcr === 'pending').length;
  const summary = reading && pageReadingSummary(reading, files, now);
  if (!summary && !images) return null;
  return (
    <span className="ordin-library-progress-detail">
      {preparationLabel(summary, images)}
      {summary?.fraction !== undefined && (
        <ProgressMeter value={summary.fraction} label="Reading pages" />
      )}
    </span>
  );
}
