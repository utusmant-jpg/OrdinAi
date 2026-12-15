import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { createCanvas } from '@napi-rs/canvas';
import {
  getDocument,
  OPS,
  PDFDataRangeTransport,
  type PDFPageProxy,
  VerbosityLevel,
} from 'pdfjs-dist/legacy/build/pdf.mjs';

import type { PdfWithheldKind } from '../../shared/ordin-discovery';

class FileRange extends PDFDataRangeTransport {
  constructor(
    private readonly fd: number,
    length: number
  ) {
    super(length, null, true);
  }
  override requestDataRange(begin: number, end: number) {
    const bytes = new Uint8Array(end - begin);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(
        this.fd,
        bytes,
        read,
        bytes.length - read,
        begin + read
      );
      if (!count) throw new Error('The saved PDF ended unexpectedly');
      read += count;
    }
    this.onDataRange(begin, bytes);
  }
}

const require = createRequire(import.meta.url);
const dataDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
// PDF.js requires a literal trailing slash, including on Windows. Its Node
// data factory reads these paths directly using the local filesystem.
const resourceDirectory = (directory: string) =>
  path.join(dataDir, directory) + '/';

export async function openPdf(filename: string) {
  const fd = openSync(filename, 'r');
  try {
    const range = new FileRange(fd, fstatSync(fd).size);
    const task = getDocument({
      range,
      disableAutoFetch: true,
      disableStream: true,
      enableXfa: false,
      useWorkerFetch: false,
      // The Node canvas renderer uses the bundled standard font outlines.
      // Host substitutions can drop glyphs when no font is embedded.
      useSystemFonts: false,
      cMapUrl: resourceDirectory('cmaps'),
      cMapPacked: true,
      standardFontDataUrl: resourceDirectory('standard_fonts'),
      wasmUrl: resourceDirectory('wasm'),
      iccUrl: resourceDirectory('iccs'),
      verbosity: VerbosityLevel.ERRORS,
    });
    try {
      const document = await task.promise;
      return {
        document,
        close: async () => {
          try {
            await task.destroy();
          } finally {
            closeSync(fd);
          }
        },
      };
    } catch (error) {
      await task.destroy();
      throw error;
    }
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export async function renderPage(page: PDFPageProxy, edge: number) {
  const natural = page.getViewport({ scale: 1 });
  if (
    !Number.isFinite(natural.width) ||
    !Number.isFinite(natural.height) ||
    natural.width <= 0 ||
    natural.height <= 0
  )
    throw new Error('Invalid PDF page dimensions');
  const scale = Math.min(4, edge / Math.max(natural.width, natural.height));
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(
    Math.max(1, Math.ceil(viewport.width)),
    Math.max(1, Math.ceil(viewport.height))
  );
  const context = canvas.getContext('2d');
  await page.render({
    canvas: null,
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
  }).promise;
  return { canvas, context };
}

/**
 * A page without any text is reported as withheld only when its whole image
 * is a solid redaction block or plain paper, so counsel is not told text is
 * missing from a page the producing party blacked out or left blank.
 */
export async function withheldPage(
  page: PDFPageProxy
): Promise<PdfWithheldKind | undefined> {
  const { canvas, context } = await renderPage(page, 320);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let dark = 0,
    light = 0;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (luma < 60) dark++;
    else if (luma > 245) light++;
  }
  if (dark >= pixels * 0.97) return 'redacted';
  if (light >= pixels * 0.995) return 'blank';
  return undefined;
}

export async function nativePageText(page: PDFPageProxy) {
  const content = await page.getTextContent();
  return content.items
    .flatMap(item =>
      'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []
    )
    .join('')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[^\S\n]+\n/g, '\n')
    .trim();
}

export async function needsOcr(page: PDFPageProxy, text: string) {
  if (!text) return true;
  // Searchable headers or cover text can accompany scanned evidence.
  const operators = await page.getOperatorList();
  return operators.fnArray.some(
    operator =>
      operator === OPS.paintImageXObject ||
      operator === OPS.paintInlineImageXObject ||
      operator === OPS.paintInlineImageXObjectGroup ||
      operator === OPS.paintImageXObjectRepeat ||
      operator === OPS.paintImageMaskXObject ||
      operator === OPS.paintImageMaskXObjectGroup ||
      operator === OPS.paintImageMaskXObjectRepeat
  );
}
