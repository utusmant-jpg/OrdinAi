import { runPdfJob, type VisionRaster } from './run-pdf-worker';

export function pdfPageImage(
  filename: string,
  page: number,
  signal?: AbortSignal,
  quarterTurn?: -1 | 1
) {
  if (!Number.isSafeInteger(page) || page < 1)
    throw new Error('Choose a valid PDF page');
  return runPdfJob<VisionRaster>(
    { kind: 'vision-page', filename, page, edge: 2400, quarterTurn },
    signal
  );
}
export function photoImage(filename: string, signal?: AbortSignal) {
  return runPdfJob<VisionRaster>({ kind: 'photo', filename }, signal);
}
