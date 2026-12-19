import {
  accountedPdf,
  pdfWithheldPages,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import {
  type MatterPreparationStatus,
  recordingKind,
} from '@affine/electron/ordin-recordings';

import type { Tone } from '../sections/matter-format';
import { mediaStatus } from '../sections/source-label';
import type { LibraryFile } from '../workspace-state';

/** Short, toned label for a file's text status; the full label sits beside it. */
export function textStatus(file: LibraryFile): { label: string; tone?: Tone } {
  const media = mediaStatus(file);
  if (media) return media;
  if (file.imageOcr === 'changed')
    return { label: 'Original changed', tone: 'danger' };
  if (file.imageOcr === 'unavailable')
    return { label: 'Original missing', tone: 'danger' };
  if (file.pdfCoverage?.state === 'indexing' || file.imageOcr === 'pending')
    return { label: 'Preparing', tone: 'info' };
  const coverage = file.pdfCoverage;
  if (coverage) {
    if (coverage.problem)
      return {
        label: coverage.problem === 'password' ? 'Locked' : 'Damaged',
        tone: 'danger',
      };

    if (accountedPdf(coverage)) return { label: 'Searchable', tone: 'success' };
    if (
      coverage.state === 'stopped' &&
      (coverage.pages === null ||
        coverage.checked + (coverage.failedPages?.length ?? 0) < coverage.pages)
    )
      return { label: 'Needs retry', tone: 'warning' };
    return coverage.failedPages?.length
      ? { label: 'Incomplete', tone: 'warning' }
      : { label: 'Preparing', tone: 'info' };
  }
  if (file.textIndexed && file.sourceStatus === 'ready')
    return { label: 'Searchable', tone: 'success' };
  if (usesTextIndex(file) && !file.textIndexed)
    return { label: 'Not indexed', tone: 'warning' };
  switch (file.imageOcr ?? file.sourceStatus) {
    case 'ready':
      return { label: 'Searchable', tone: 'success' };
    case 'partial':
      return { label: 'Partial', tone: 'warning' };
    case 'no-text':
      return { label: 'Not searchable', tone: 'danger' };
    case 'failed':
      return { label: 'Unreadable', tone: 'danger' };
    case 'unsupported':
      return { label: 'Not searchable' };
    default:
      return { label: 'Reference' };
  }
}

export type Readiness = {
  /** `ready`: Ordin has read it. `reading`: still working. `attention`: a
   * person needs to do something. `saved`: kept, with nothing to read. */
  state: 'ready' | 'reading' | 'waiting' | 'attention' | 'saved';
  /** One or two everyday words. */
  label: string;
  tone?: 'success' | 'warning' | 'danger' | 'info';
};

const plainLabels: Record<string, Readiness> = {
  Searchable: { state: 'ready', label: 'Ready', tone: 'success' },
  Prepared: { state: 'ready', label: 'Ready', tone: 'success' },
  Preparing: { state: 'reading', label: 'Reading', tone: 'info' },
  'Needs retry': { state: 'attention', label: 'Try again', tone: 'warning' },
  Incomplete: { state: 'attention', label: 'Partly read', tone: 'warning' },
  Partial: { state: 'attention', label: 'Partly read', tone: 'warning' },
  'Not indexed': { state: 'attention', label: 'Not read yet', tone: 'warning' },
  'Original changed': {
    state: 'attention',
    label: 'File changed',
    tone: 'danger',
  },
  'Original missing': {
    state: 'attention',
    label: 'File missing',
    tone: 'danger',
  },
  Locked: { state: 'attention', label: 'Locked', tone: 'danger' },
  Damaged: { state: 'attention', label: 'Damaged', tone: 'danger' },
  Unreadable: { state: 'attention', label: 'Could not read', tone: 'danger' },
  'Not searchable': { state: 'saved', label: 'No text' },
  Photo: { state: 'saved', label: 'Saved' },
  Reference: { state: 'saved', label: 'Saved' },
};

// A gap in saved coverage alone says nothing about whether a worker is running.
export function readingNow(
  file: Pick<LibraryFile, 'id' | 'projectId'>,
  matter?: MatterPreparationStatus,
  page?: number
) {
  if (matter?.state !== 'running' || matter.projectId !== file.projectId)
    return false;
  return (
    matter.activeReadings?.some(
      item =>
        item.fileId === file.id && (page === undefined || item.page === page)
    ) ??
    (page === undefined && matter.currentFileId === file.id)
  );
}

export function fileReadiness(
  file: LibraryFile,
  matter?: MatterPreparationStatus,
  manual = false
): Readiness {
  const status = textStatus(file);
  if (
    status.label === 'Preparing' &&
    file.pdfCoverage?.state !== 'indexing' &&
    file.imageOcr !== 'pending' &&
    !manual &&
    !readingNow(file, matter)
  ) {
    const paused =
      matter?.projectId === file.projectId && matter?.state === 'paused';
    return { state: 'waiting', label: paused ? 'Paused' : 'Waiting' };
  }
  return plainLabels[status.label] ?? { state: 'saved', label: status.label };
}

/** How far Ordin is through one file, when it knows. */
export function readingProgress(file: LibraryFile) {
  if (recordingKind(file.name) && file.recordingProgress?.total)
    return {
      done: file.recordingProgress.done,
      total: file.recordingProgress.total,
    };
  const coverage = file.pdfCoverage;
  if (coverage?.pages)
    return {
      done: Math.min(
        coverage.searchable + pdfWithheldPages(coverage),
        coverage.pages
      ),
      total: coverage.pages,
    };
  return undefined;
}

export function readinessCounts(
  files: LibraryFile[],
  matter?: MatterPreparationStatus
) {
  const counts = { ready: 0, reading: 0, waiting: 0, attention: 0, saved: 0 };
  for (const file of files) counts[fileReadiness(file, matter).state] += 1;
  return counts;
}

/** One short line saying what Ordin did with a file, without jargon. */
export function plainDetail(file: LibraryFile, ready = fileReadiness(file)) {
  const recording = recordingKind(file.name);
  const progress = readingProgress(file);
  if (recording) {
    if (ready.state === 'ready') return 'Transcript ready';
    if (ready.state === 'reading' || (ready.state === 'waiting' && progress))
      return progress
        ? `${progress.done} of ${progress.total} parts done`
        : 'Writing down what is said';
    return 'No transcript yet';
  }
  const coverage = file.pdfCoverage;
  if (coverage) {
    if (coverage.problem === 'password') return 'Password protected';
    if (coverage.problem === 'corrupt') return 'This PDF is damaged';
    const pages = coverage.pages;
    if (pages === null)
      return `${coverage.searchable} ${coverage.searchable === 1 ? 'page' : 'pages'} read`;
    if (ready.state === 'ready')
      return `${pages} ${pages === 1 ? 'page' : 'pages'}`;
    return `${progress?.done ?? coverage.searchable} of ${pages} pages read`;
  }
  if (ready.state === 'ready') return 'Text read';
  if (ready.label === 'No text') return 'No words found in this file';
  return '';
}
