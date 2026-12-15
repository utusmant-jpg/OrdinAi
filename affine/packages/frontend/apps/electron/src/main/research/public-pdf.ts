// Runs only in the disposable, memory-bounded PDF utility worker. Keep
// internet content in memory and separate from matter files and their index.
import { createRequire } from 'node:module';
import path from 'node:path';

import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { ImageOcr } from '../discovery/image-ocr';
import { nativePageText, renderPage } from '../discovery/pdf-reader';
import type { PublicPdfText } from '../discovery/run-pdf-worker';

const require = createRequire(import.meta.url);
const directory = path.dirname(require.resolve('pdfjs-dist/package.json'));
const maxPages = 160;
const maxOcrPages = 4;
const maxText = 300000;

export async function publicPdfText(
  bytes: Uint8Array,
  native: boolean
): Promise<PublicPdfText> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    cMapUrl: path.join(directory, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: path.join(directory, 'standard_fonts') + '/',
    wasmUrl: path.join(directory, 'wasm') + '/',
    maxImageSize: 24000000,
    verbosity: VerbosityLevel.ERRORS,
  });
  const ocr = new ImageOcr(require);
  try {
    const pdf = await task.promise;
    const ocrPages: number[] = [];
    let attempts = 0;
    let text = '';
    let incomplete = pdf.numPages > maxPages;
    for (let i = 1; i <= Math.min(maxPages, pdf.numPages); i++) {
      if (!native && attempts >= maxOcrPages) {
        incomplete = true;
        break;
      }
      const page = await pdf.getPage(i);
      try {
        // Only use embedded text in published opinions. Filing PDFs can have
        // visual redaction overlays, so read only their visible raster.
        let body = native ? await nativePageText(page) : '';
        if (body.length < 80 && attempts < maxOcrPages) {
          attempts++;
          const { canvas } = await renderPage(page, 1800);
          const scan = await ocr.read(
            canvas.toBuffer('image/png'),
            false,
            false
          );
          if (scan.confidence >= 80 && scan.text.length > body.length) {
            ocrPages.push(i);
            body = scan.text;
          }
        }
        body = body
          .replace(
            /(?![\t\r\n])[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu,
            ''
          )
          .replace(/\[PDF page \d+\]/gi, '')
          .trim();
        if (body.length < 80) incomplete = true;
        if (!body) continue;
        const block = '[PDF page ' + i + ']\n' + body + '\n\n';
        if (text.length + block.length > maxText) {
          incomplete = true;
          break;
        }
        text += block;
      } catch {
        incomplete = true;
      } finally {
        page.cleanup();
      }
    }
    if (text.length < 150) throw new Error('Unreadable public PDF');
    return {
      text: text.trim(),
      pdfPages: pdf.numPages,
      ...(incomplete ? { incomplete: true } : {}),
      ...(ocrPages.length ? { ocrPages } : {}),
    };
  } finally {
    await ocr.close().catch(() => {});
    await task.destroy();
  }
}
