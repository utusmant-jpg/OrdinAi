import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

import type { PdfWithheldKind } from '../../shared/ordin-discovery';
import { publicPdfText } from '../research/public-pdf';
import { ImageOcr } from './image-ocr';
import {
  nativePageText,
  openPdf,
  renderPage,
  withheldPage,
} from './pdf-reader';
import {
  createRedactedPdf,
  inspectRedactedPdf,
  renderRedactedPdfPreviews,
} from './pdf-redaction';
import { renderReadingTiles } from './pdf-tiles';
import { PhotoInputError } from './photo-error';
import { RedactionError } from './redaction-error';
import type { DocumentJob } from './run-pdf-worker';
import { encodeVisionPage, renderPhoto } from './vision-raster';

function normalizedCompact(text: string) {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
async function redactPdf(job: Extract<DocumentJob, { kind: 'redact-pdf' }>) {
  try {
    const generated = await createRedactedPdf({
      filename: job.filename,
      pages: job.pages,
      terms: job.terms,
    });
    const inspected = await inspectRedactedPdf(generated.bytes);
    if (
      inspected.pages !== generated.includedPages.length ||
      job.terms
        .map(term => term.trim())
        .filter(Boolean)
        .some(term =>
          normalizedCompact(inspected.text).includes(normalizedCompact(term))
        )
    )
      return {
        status: 'failed' as const,
        error:
          'The generated PDF failed verification; export stopped before preview.',
      };
    return {
      status: 'complete' as const,
      bytes: generated.bytes,
      sha256: generated.sha256,
      includedPages: generated.includedPages,
      regions: generated.regions,
      extractedText: inspected.text,
      redactionCount: generated.redactionCount,
      previews: await renderRedactedPdfPreviews(
        generated.bytes,
        generated.includedPages
      ),
    };
  } catch (error) {
    return {
      status: 'failed' as const,
      error:
        error instanceof RedactionError
          ? error.message
          : 'The redacted PDF could not be generated safely.',
    };
  }
}

async function run() {
  const job = workerData as DocumentJob;
  if (job.kind === 'public-pdf') return publicPdfText(job.bytes, job.native);
  if (job.kind === 'verify-crop') {
    const ocr = new ImageOcr(createRequire(import.meta.url));
    try {
      const png = Buffer.from(job.png);
      const sparse = (await ocr.read(png, true, false)).text;
      const block = (await ocr.read(png, false, false)).text;
      return [sparse, block];
    } finally {
      await ocr.close().catch(() => {});
    }
  }
  if (job.kind === 'photo') return renderPhoto(job.filename);
  if (job.kind === 'redact-pdf') return redactPdf(job);
  const reader = await openPdf(job.filename);
  try {
    const pages = reader.document.numPages;
    if (job.kind === 'export-text') {
      const text: string[] = [];
      for (let i = 1; i <= pages; i++) {
        if (i % 16 === 1)
          parentPort?.postMessage({ activePage: { page: i, pages } });
        const page = await reader.document.getPage(i);
        text.push(await nativePageText(page));
        page.cleanup();
      }
      return { text: text.join('\n'), pages };
    }
    if (job.kind === 'tiles')
      return await renderReadingTiles(await reader.document.getPage(job.page));
    if (
      job.kind === 'preview' ||
      job.kind === 'png' ||
      job.kind === 'vision-page'
    ) {
      const page = await reader.document.getPage(job.page);
      const { canvas, context } = await renderPage(page, job.edge);
      if (job.kind === 'vision-page')
        return encodeVisionPage(canvas, job.quarterTurn);
      if (job.kind === 'png') return canvas.toBuffer('image/png');
      const { width, height } = canvas;
      const rgba = new Uint8Array(
        context.getImageData(0, 0, width, height).data
      );
      return { width, height, page: job.page, pages, rgba };
    }
    if (job.kind === 'classify') {
      const kinds: { page: number; withheld?: PdfWithheldKind }[] = [];
      for (const number of job.pages) {
        if (number < 1 || number > pages) continue;
        const page = await reader.document.getPage(number);
        try {
          kinds.push({ page: number, withheld: await withheldPage(page) });
        } finally {
          page.cleanup();
        }
      }
      return kinds;
    }
    // Inventory only. Never index PDF text objects: a redaction overlay can
    // hide them from the viewer without removing them from the file.
    if (job.kind !== 'index' || job.first < 1 || job.first > pages)
      throw new Error('Invalid PDF page');
    return {
      pages,
      inventoryOnly: true,
      results: Array.from(
        { length: Math.min(job.count, pages - job.first + 1) },
        (_, offset) => ({
          page: job.first + offset,
          passages: [],
          unreadable: true,
        })
      ),
    };
  } finally {
    await reader.close();
  }
}

void run().then(
  value => parentPort?.postMessage({ value }),
  error =>
    parentPort?.postMessage({
      failed: true,
      photoProblem:
        error instanceof PhotoInputError ? error.problem : undefined,
      problem:
        error?.name === 'PasswordException'
          ? 'password'
          : error?.name === 'InvalidPDFException'
            ? 'corrupt'
            : undefined,
    })
);
