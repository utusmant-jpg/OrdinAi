import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { PDFDocument } from 'pdf-lib';
import {
  getDocument,
  OPS,
  VerbosityLevel,
} from 'pdfjs-dist/legacy/build/pdf.mjs';

import type { RedactedPdfPreview } from '../../shared/ordin-discovery';
import { ImageOcr } from './image-ocr';
import { nativePageText, needsOcr, openPdf, renderPage } from './pdf-reader';
import { RedactionError } from './redaction-error';

const require = createRequire(import.meta.url);
type PdfFontkit = Parameters<PDFDocument['registerFontkit']>[0];
const fontkit = require('@foliojs-fork/fontkit') as PdfFontkit;
const fontFile = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'standard_fonts',
  'LiberationSans-Regular.ttf'
);

function escapeLiteral(term: string) {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function termPattern(term: string) {
  return new RegExp(escapeLiteral(term).replace(/\s+/g, '\\s+'), 'giu');
}
function normalizedText(text: string) {
  return text.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}
function normalizedIncludes(text: string, term: string) {
  const compact = (value: string) =>
    value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return (
    normalizedText(text).includes(normalizedText(term)) ||
    compact(text).includes(compact(term))
  );
}
export function parseRedactedPdfPages(selection: string, pages: number) {
  const chosen = new Set<number>();
  const input = selection.trim() || '1-' + pages;
  for (const part of input.split(',')) {
    const piece = part.trim();
    const match = /^(\d{1,7})(?:\s*-\s*(\d{1,7}))?$/.exec(piece);
    if (!match)
      throw new RedactionError('Use page numbers and ranges such as 1-3 or 5.');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > pages)
      throw new RedactionError('The selected pages are outside this PDF.');
    for (let page = first; page <= last; page++) chosen.add(page);
  }
  if (!chosen.size) throw new RedactionError('Choose at least one PDF page.');
  return [...chosen].sort((a, b) => a - b);
}

type Piece = {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  advances?: number[];
};
type TextLine = {
  pieces: Piece[];
  text: string;
  chars: ({ x: number; y: number; width: number; height: number } | null)[];
  x: number;
  y: number;
  width: number;
  height: number;
  exactAdvances: boolean;
  redactedText?: string;
};
type ViewportLike = {
  height: number;
  convertToViewportPoint(x: number, y: number): number[];
};
function pieceFromItem(
  item: unknown,
  viewport: ViewportLike,
  advances?: number[]
): Piece | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const value = item as {
    str?: unknown;
    width?: unknown;
    height?: unknown;
    transform?: unknown;
  };
  if (
    typeof value.str !== 'string' ||
    !value.str.trim() ||
    !Array.isArray(value.transform) ||
    typeof value.width !== 'number' ||
    typeof value.height !== 'number' ||
    value.width <= 0 ||
    value.height <= 0
  )
    return undefined;
  const t = value.transform as unknown[];
  if (
    !t.every(number => typeof number === 'number' && Number.isFinite(number)) ||
    Math.abs(Number(t[1])) > 0.001 ||
    Math.abs(Number(t[2])) > 0.001
  )
    throw new RedactionError(
      'This PDF uses rotated or transformed text that cannot be redacted safely.'
    );
  const x = Number(t[4]);
  const baseline = Number(t[5]);
  const height = value.height;
  // Convert through the viewport so crop-box offsets (and any page-level
  // translation) are honored; for a zero-offset page this is identical to
  // the previous viewportHeight-minus-baseline computation.
  const cornerA = viewport.convertToViewportPoint(x, baseline);
  const cornerB = viewport.convertToViewportPoint(x, baseline + height);
  return {
    str: value.str,
    x: Math.min(cornerA[0], cornerB[0]),
    y: Math.min(cornerA[1], cornerB[1]),
    width: value.width,
    height: Math.abs(cornerA[1] - cornerB[1]) || height,
    advances,
  };
}
type PdfPageGeometrySource = {
  getOperatorList(): Promise<{
    fnArray: number[];
    argsArray: unknown[][];
  }>;
};
async function glyphWidthGeometry(page: PdfPageGeometrySource) {
  const operatorList = await page.getOperatorList();
  const widths: number[] = [];
  let combined = '';
  for (let index = 0; index < operatorList.fnArray.length; index++) {
    if (
      operatorList.fnArray[index] !== OPS.showText &&
      operatorList.fnArray[index] !== OPS.showSpacedText
    )
      continue;
    const glyphs = operatorList.argsArray[index]?.[0];
    if (!Array.isArray(glyphs)) continue;
    let spacing = 0;
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        // Positive TJ numbers move the next glyph backwards; negative numbers add space.
        spacing -= glyph;
        continue;
      }
      if (!glyph || typeof glyph !== 'object') continue;
      const value = glyph as { unicode?: unknown; width?: unknown };
      if (
        typeof value.unicode !== 'string' ||
        typeof value.width !== 'number' ||
        !Number.isFinite(value.width)
      )
        continue;
      const length = Math.max(1, value.unicode.length);
      const share = value.width / length;
      for (let charIndex = 0; charIndex < value.unicode.length; charIndex++) {
        widths.push(share + (charIndex === 0 ? spacing : 0));
        combined += value.unicode[charIndex];
      }
      spacing = 0;
    }
  }
  return { combined, widths };
}
function pieceAdvances(source: ReturnType<typeof widthSource>) {
  let cursor = 0;
  return (text: string, width: number) => {
    if (!text.length) return undefined;
    const start = source.combined.indexOf(text, cursor);
    if (start < 0) return undefined;
    const raw = source.widths.slice(start, start + text.length);
    cursor = start + text.length;
    const total = raw.reduce((sum, advance) => sum + advance, 0);
    if (
      raw.length !== text.length ||
      !Number.isFinite(total) ||
      total <= 0 ||
      raw.some(advance => !Number.isFinite(advance))
    )
      return undefined;
    return raw.map(advance => Math.max(0, (advance * width) / total));
  };
}
function widthSource(combined: string, widths: number[]) {
  return { combined, widths };
}
function textLines(
  items: unknown[],
  viewport: ViewportLike,
  geometry: { combined: string; widths: number[] }
): TextLine[] {
  const advancesFor = pieceAdvances(
    widthSource(geometry.combined, geometry.widths)
  );
  const pieces = items
    .map(item => {
      const candidate = pieceFromItem(item, viewport);
      if (!candidate) return undefined;
      return pieceFromItem(
        item,
        viewport,
        advancesFor(candidate.str, candidate.width)
      );
    })
    .filter((piece): piece is Piece => !!piece)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const grouped: Piece[][] = [];
  for (const piece of pieces) {
    const line = grouped.at(-1);
    const reference = line?.[0];
    if (
      reference &&
      Math.abs(piece.y - reference.y) <= Math.max(2, reference.height * 0.35)
    )
      line.push(piece);
    else grouped.push([piece]);
  }
  return grouped.map(linePieces => {
    linePieces.sort((a, b) => a.x - b.x);
    let text = '';
    const chars: TextLine['chars'] = [];
    let previous: Piece | undefined;
    for (const piece of linePieces) {
      const gap = previous ? piece.x - (previous.x + previous.width) : 0;
      if (
        previous &&
        gap > Math.max(1, Math.min(piece.height, previous.height) * 0.12) &&
        !text.endsWith(' ') &&
        !piece.str.startsWith(' ')
      ) {
        text += ' ';
        chars.push(null);
      }
      const length = Math.max(1, piece.str.length);
      const advances =
        piece.advances?.length === piece.str.length
          ? piece.advances
          : Array.from(
              { length: piece.str.length },
              () => piece.width / length
            );
      let offset = 0;
      for (let index = 0; index < piece.str.length; index++) {
        const advance = advances[index];
        chars.push({
          x: piece.x + offset,
          y: piece.y,
          width: advance,
          height: piece.height,
        });
        offset += advance;
      }
      text += piece.str;
      previous = piece;
    }
    const boxes = chars.filter((box): box is NonNullable<typeof box> => !!box);
    if (!boxes.length)
      throw new RedactionError(
        'This PDF text geometry could not be read safely.'
      );
    const x = Math.min(...boxes.map(box => box.x));
    const y = Math.min(...boxes.map(box => box.y));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    return {
      pieces: linePieces,
      text,
      chars,
      x,
      y,
      width: right - x,
      height: bottom - y,
      exactAdvances: linePieces.every(piece => !!piece.advances),
    };
  });
}
function countMatches(text: string, term: string) {
  return [...text.matchAll(termPattern(term))].length;
}
function redactLines(lines: TextLine[], terms: string[]) {
  const regions: {
    line: number;
    start: number;
    end: number;
    terms: number;
  }[] = [];
  let redactionCount = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const matches: { start: number; end: number; terms: number }[] = [];
    for (const term of terms) {
      for (const match of line.text.matchAll(termPattern(term))) {
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          terms: 1,
        });
        redactionCount++;
      }
    }
    if (!matches.length) {
      line.redactedText = line.text;
      continue;
    }
    matches.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: typeof matches = [];
    for (const match of matches) {
      const last = merged.at(-1);
      if (last && match.start <= last.end) {
        last.end = Math.max(last.end, match.end);
        last.terms += match.terms;
      } else merged.push({ ...match });
    }
    for (const match of merged) regions.push({ line: lineIndex, ...match });
    let output = '';
    let cursor = 0;
    for (const match of merged) {
      output += line.text.slice(cursor, match.start) + '[redacted]';
      cursor = match.end;
    }
    output += line.text.slice(cursor);
    line.redactedText = output;
  }
  return { regions, redactionCount };
}
async function unsupportedDocument(document: {
  getAttachments(): Promise<unknown>;
  getJSActions(): Promise<unknown>;
  getFieldObjects(): Promise<unknown>;
}) {
  const keys = (value: unknown) =>
    value && typeof value === 'object'
      ? Object.keys(value as Record<string, unknown>).length
      : 0;
  const attachments = await document.getAttachments().catch(() => null);
  if (keys(attachments))
    throw new RedactionError(
      'This PDF has embedded attachments; redacted export is unsupported.'
    );
  const javascript = await document.getJSActions().catch(() => null);
  if (keys(javascript))
    throw new RedactionError(
      'This PDF contains JavaScript actions; redacted export is unsupported.'
    );
  const fields = await document.getFieldObjects().catch(() => null);
  if (keys(fields))
    throw new RedactionError(
      'This PDF contains form fields; redacted export is unsupported.'
    );
}
export type RedactedPdfResult = {
  bytes: Uint8Array;
  sha256: string;
  includedPages: number[];
  regions: {
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    terms: number;
  }[];
  extractedText: string;
  redactionCount: number;
};
export async function createRedactedPdf(input: {
  filename: string;
  pages: string;
  terms: string[];
  validateVisualRedaction?: boolean;
}): Promise<RedactedPdfResult> {
  const terms = [
    ...new Map(
      input.terms
        .map(term => term.trim())
        .filter(term => term.length > 0)
        .map(term => [term.toLocaleLowerCase(), term])
    ).values(),
  ];
  if (terms.length > 50 || terms.some(term => term.length > 200))
    throw new RedactionError(
      'Use up to 50 exact redaction phrases of at most 200 characters.'
    );
  const sourceBytes = await readFile(input.filename).catch(() => {
    throw new RedactionError('The original PDF bytes could not be read.');
  });
  const rawStructure = sourceBytes.toString('latin1');
  if (/\/OCProperties[\s/>]/.test(rawStructure))
    throw new RedactionError(
      'This PDF uses optional-content layers; redacted export is unsupported.'
    );
  if (/\/XFA[\s/>]/.test(rawStructure))
    throw new RedactionError(
      'This PDF uses an XFA form layer; redacted export is unsupported.'
    );
  const opened = await openPdf(input.filename).catch(() => {
    throw new RedactionError(
      'This PDF is encrypted, damaged, or otherwise unsupported for redacted export.'
    );
  });
  try {
    const source = opened.document;
    await unsupportedDocument(source);
    const includedPages = parseRedactedPdfPages(input.pages, source.numPages);
    if (includedPages.length > 100)
      throw new RedactionError('Redact at most 100 pages in one derivative.');
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    const font = await out.embedFont(await readFile(fontFile), {
      subset: true,
    });
    out.setTitle('Redacted PDF derivative');
    out.setProducer('Ordin local redacted export');
    out.setCreator('Ordin');
    out.setCreationDate(new Date());
    out.setModificationDate(new Date());
    const regions: RedactedPdfResult['regions'] = [];
    const extracted: string[] = [];
    let redactionCount = 0;
    const ocr =
      input.validateVisualRedaction === false
        ? undefined
        : new ImageOcr(require);
    try {
      for (const pageNumber of includedPages) {
        const page = await source.getPage(pageNumber);
        if ((page as { rotate?: number }).rotate)
          throw new RedactionError(
            'Page ' +
              pageNumber +
              ' is rotated; redacted export is unsupported instead of guessing glyph positions.'
          );
        const natural = page.getViewport({ scale: 1 });
        const annotations = await page.getAnnotations().catch(() => []);
        if (annotations.length)
          throw new RedactionError(
            'Page ' +
              pageNumber +
              ' has annotations; redacted export is unsupported.'
          );
        const content = await page.getTextContent();
        const geometry = await glyphWidthGeometry(page).catch(() => {
          throw new RedactionError(
            'The exact glyph geometry on page ' +
              pageNumber +
              ' could not be measured; export stopped instead of guessing the redaction region.'
          );
        });
        const lines = textLines(content.items, natural, geometry);
        const plain = lines.map(line => line.text).join('\n');
        for (const term of terms) {
          const whole = countMatches(plain, term);
          const lineCount = lines.reduce(
            (count, line) => count + countMatches(line.text, term),
            0
          );
          if (whole > lineCount)
            throw new RedactionError(
              'A redaction phrase spans a line or text boundary on page ' +
                pageNumber +
                '; redacted export stopped instead of guessing its region.'
            );
        }
        const rasterText = plain.trim();
        if ((await needsOcr(page, rasterText)) && rasterText.length < 20)
          throw new RedactionError(
            'Page ' +
              pageNumber +
              ' contains scanned/image content without a usable OCR text layer; redacted export is unsupported.'
          );
        const redacted = redactLines(lines, terms);
        redactionCount += redacted.redactionCount;
        const rendered = await renderPage(page, 1800);
        const scaleX = rendered.canvas.width / natural.width;
        const scaleY = rendered.canvas.height / natural.height;
        rendered.context.fillStyle = '#000000';
        for (const region of redacted.regions) {
          const line = lines[region.line];
          if (!line.exactAdvances)
            throw new RedactionError(
              'The exact glyph geometry on page ' +
                pageNumber +
                ' could not be measured; export stopped instead of guessing the redaction region.'
            );
          const boxes = line.chars
            .slice(region.start, region.end)
            .filter((box): box is NonNullable<typeof box> => !!box);
          if (!boxes.length)
            throw new RedactionError(
              'A redaction phrase on page ' +
                pageNumber +
                ' has no safe text region.'
            );
          const x = Math.min(...boxes.map(box => box.x));
          const y = Math.min(...boxes.map(box => box.y));
          const right = Math.max(...boxes.map(box => box.x + box.width));
          const bottom = Math.max(...boxes.map(box => box.y + box.height));
          const pad = Math.max(1.5, (bottom - y) * 0.15);
          const rx = Math.max(0, x - pad);
          const ry = Math.max(0, y - pad);
          const rw = Math.min(natural.width - rx, right - x + pad * 2);
          const rh = Math.min(natural.height - ry, bottom - y + pad * 2);
          rendered.context.fillRect(
            Math.round(rx * scaleX),
            Math.round(ry * scaleY),
            Math.max(2, Math.ceil(rw * scaleX)),
            Math.max(2, Math.ceil(rh * scaleY))
          );
          regions.push({
            page: pageNumber,
            x: rx / natural.width,
            y: ry / natural.height,
            width: rw / natural.width,
            height: rh / natural.height,
            terms: region.terms,
          });
        }
        const png = rendered.canvas.toBuffer('image/png');
        if (ocr && terms.length) {
          const seen = await ocr.read(png, false).catch(() => {
            throw new RedactionError(
              'The visual redaction check could not run; export stopped.'
            );
          });
          for (const term of terms) {
            if (normalizedIncludes(seen.text, term))
              throw new RedactionError(
                'The rendered page still appears to contain a withheld phrase; export stopped.'
              );
          }
        }
        const embedded = await out.embedPng(png);
        const outputPage = out.addPage([natural.width, natural.height]);
        outputPage.drawImage(embedded, {
          x: 0,
          y: 0,
          width: natural.width,
          height: natural.height,
        });
        for (const line of lines) {
          const text = line.redactedText ?? line.text;
          if (!text.trim()) continue;
          outputPage.drawText(text, {
            x: line.x,
            y: natural.height - line.y - line.height,
            size: Math.max(4, line.height * 0.8),
            font,
            opacity: 0,
          });
        }
        extracted.push(
          'Page ' +
            pageNumber +
            '\n' +
            lines.map(line => line.redactedText ?? line.text).join('\n')
        );
      }
    } finally {
      await ocr?.close();
    }
    const bytes = await out.save({ useObjectStreams: true });
    return {
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      includedPages,
      regions,
      extractedText: extracted.join('\n\n'),
      redactionCount,
    };
  } finally {
    await opened.close();
  }
}
export async function inspectRedactedPdf(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const task = getDocument({
    data: copy,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  const document = await task.promise;
  try {
    const text: string[] = [];
    let metadata = '';
    const info = await document.getMetadata().catch(() => undefined);
    metadata = JSON.stringify(info?.info ?? {});
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      text.push(await nativePageText(await document.getPage(pageNumber)));
    }
    return { pages: document.numPages, text: text.join('\n\n'), metadata };
  } finally {
    await task.destroy();
  }
}
export async function renderRedactedPdfPreviews(
  bytes: Uint8Array,
  pages: number[]
) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const task = getDocument({
    data: copy,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  const document = await task.promise;
  try {
    const previews: RedactedPdfPreview['previews'] = [];
    for (const [index, originalPage] of pages.entries()) {
      const page = await document.getPage(index + 1);
      const rendered = await renderPage(page, 1100);
      previews.push({
        page: originalPage,
        width: rendered.canvas.width,
        height: rendered.canvas.height,
        png: rendered.canvas.toBuffer('image/png').toString('base64'),
      });
    }
    return previews;
  } finally {
    await task.destroy();
  }
}
export function redactedPdfName(sourceName: string) {
  const base = path.basename(sourceName).replace(/\.pdf$/i, '') || 'exhibit';
  return base + '-redacted.pdf';
}
export function redactedPreviewId() {
  return randomUUID();
}
