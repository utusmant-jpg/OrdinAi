import {
  type PdfCoverage,
  pdfRangeCount,
  pdfWithheldPages,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import { recordingKind } from '@affine/electron/ordin-recordings';

import type { LibraryFile } from '../workspace-state';
import type { Tone } from './matter-format';

/**
 * Plain-language status for recordings and photos. Their originals stay where
 * they are; what changes over time is whether a transcript or the text in a
 * photo has been read yet. Returns undefined for every other kind of file.
 */
export function mediaStatus(
  file: LibraryFile
): { label: string; tone?: Tone; detail: string } | undefined {
  if (!file.sourceStatus || file.pdfCoverage) return undefined;
  const recording = recordingKind(file.name);
  if (recording) {
    const progress = file.recordingProgress;
    if (!progress || progress.total <= 0 || progress.done < progress.total) {
      return {
        label: 'Preparing',
        tone: 'info',
        detail: progress?.total
          ? progress.done + ' of ' + progress.total + ' checks complete'
          : 'Preparing recording for search',
      };
    }
    return {
      label: 'Prepared',
      tone: 'success',
      detail:
        recording === 'audio'
          ? 'Audio intervals checked'
          : 'Planned recording checks complete',
    };
  }
  if (file.sourceFormat !== 'image' && !file.imageOcr) return undefined;
  if (!file.imageOcr && file.sourceStatus === 'no-text')
    return {
      label: 'Preparing',
      tone: 'info',
      detail: 'Preparing photo for search',
    };
  switch (file.imageOcr ?? file.sourceStatus) {
    case 'pending':
      return {
        label: 'Preparing',
        tone: 'info',
        detail: 'Reading any text in the photo…',
      };
    case 'changed':
      return {
        label: 'Original changed',
        tone: 'danger',
        detail: 'Original changed · restore the matching original for OCR',
      };
    case 'unavailable':
      return {
        label: 'Original missing',
        tone: 'danger',
        detail: 'Original unavailable · restore it to read its text',
      };
    case 'ready':
    case 'partial':
      return file.passageCount
        ? {
            label: 'Searchable',
            tone: 'success',
            detail: 'Photo description available',
          }
        : {
            label: 'Preparing',
            tone: 'info',
            detail: 'Preparing photo for search',
          };
    case 'no-text':
      return { label: 'Photo', detail: 'No readable text found in photo' };
    case 'failed':
      return { label: 'Photo', detail: 'Text in this photo could not be read' };
    case 'unsupported':
      return {
        label: 'Photo',
        detail: 'Text is not read from photos of this type or size',
      };
    default:
      return undefined;
  }
}

/** "139 pages fully redacted, 2 blank" — pages with nothing to read. */
export function withheldSummary(coverage: PdfCoverage) {
  const redacted = pdfRangeCount(coverage.redacted),
    blank = pdfRangeCount(coverage.blank);
  const parts = [
    redacted
      ? redacted + (redacted === 1 ? ' page' : ' pages') + ' fully redacted'
      : '',
    blank ? blank + (blank === 1 ? ' blank page' : ' blank pages') : '',
  ].filter(Boolean);
  return parts.join(', ');
}

export function sourceLabel(file: LibraryFile) {
  const coverage = file.pdfCoverage;
  if (coverage) {
    if (coverage.problem === 'password')
      return 'Password-protected PDF · add an authorized unlocked copy to read it';
    if (coverage.problem === 'corrupt')
      return 'Damaged PDF · keep the original and add a readable replacement';
    const withheld = pdfWithheldPages(coverage);
    const count =
      (coverage.pages === null
        ? coverage.searchable + ' pages searchable'
        : withheld && coverage.searchable + withheld === coverage.pages
          ? coverage.searchable +
            (coverage.searchable === 1 ? ' page' : ' pages') +
            ' of text'
          : coverage.searchable +
            ' of ' +
            coverage.pages +
            ' pages searchable') +
      (withheld ? ' · ' + withheldSummary(coverage) : '');
    if (coverage.state === 'indexing') return count + ' · Preparing PDF';
    if (
      coverage.state === 'stopped' &&
      (coverage.pages === null ||
        coverage.checked + (coverage.failedPages?.length ?? 0) < coverage.pages)
    )
      return count + ' · Reading stopped · retry';
    if (coverage.failedPages?.length)
      return count + ' · Some pages unavailable';
    return count;
  }
  const media = mediaStatus(file);
  if (media) return media.detail;
  if (usesTextIndex(file) && !file.textIndexed)
    return 'Complete local text index not built';
  if (file.textIndexed && file.sourceStatus === 'ready')
    return 'Complete text indexed by line';
  // Linked originals stay at their own location, so only files whose original
  // was saved inside Ordin say so.
  const linked = file.originalStorage === 'linked';
  switch (file.sourceStatus) {
    case 'ready':
      return `${file.passageCount} extracted ${file.passageCount === 1 ? 'passage' : 'passages'}`;
    case 'partial':
      return `Partial extraction · ${file.passageCount} passages`;
    case 'no-text':
      return linked
        ? 'No readable text found'
        : 'Original saved · no readable text';
    case 'failed':
      return linked
        ? 'Text in this file could not be read'
        : 'Original saved · text extraction failed';
    case 'unsupported':
      return linked
        ? 'Text is not read from this type of file'
        : 'Copy saved in Ordin · text is not read from this type of file';
    default:
      return 'File reference only';
  }
}

/**
 * A source location as a lawyer reads it. Stored locators note how text was
 * read ("Page 13 · local OCR"); that note is shown separately as provenance,
 * so the visible label keeps only where to look ("Page 13").
 */
export function plainLocator(locator = '') {
  return locator
    .replace(/^OCR page (\d+)/i, 'Page $1')
    .replace(/^Image · local OCR\b/i, 'Photo')
    .replace(/\s*·\s*local OCR\b/gi, '')
    .trim();
}
