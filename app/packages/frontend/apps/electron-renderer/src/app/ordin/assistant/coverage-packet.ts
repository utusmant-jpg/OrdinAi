import type { SourceCoverage } from '../workspace-state';
import { omittedPdfPages } from './case-retrieval';

const MAX_FILE_LIMITATIONS = 40;
const MAX_PDF_LIMITATIONS = 25;
function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}
export function coverageFileLimitations(files: SourceCoverage['limitedFiles']) {
  if (!files?.length) return undefined;
  const rows = files.slice(0, MAX_FILE_LIMITATIONS).map(file => ({
    file: clip(file.name, 180),
    limitation: file.limitation,
    notes: file.notes?.slice(0, 4).map(note => clip(note, 240)),
  }));
  return {
    rows,
    total: files.length,
    omitted: files.length - rows.length,
  };
}
export function coveragePdfLimitations(
  pdfs: SourceCoverage['pdfs'],
  represented: Set<string>
) {
  const rows = (pdfs ?? []).filter(pdf => represented.has(pdf.fileId));
  if (!rows.length) return undefined;
  const shown = rows.slice(0, MAX_PDF_LIMITATIONS).map(({ name, coverage }) => {
    const ranges = omittedPdfPages(coverage);
    return {
      file: clip(name, 180),
      searchablePages: coverage.searchable,
      totalPages: coverage.pages,
      uncheckedPages: coverage.pages === null,
      omittedPageRanges: ranges.slice(0, 20),
      omittedRangeCount: ranges.length,
    };
  });
  return {
    rows: shown,
    total: rows.length,
    omitted: rows.length - shown.length,
  };
}
