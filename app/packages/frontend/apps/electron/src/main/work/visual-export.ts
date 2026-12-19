import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { NativeImage } from 'electron';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';

import {
  applyOperations,
  checkOperations,
  createOfficeFile,
  type Engine,
  validateFile,
} from './engine';
import { frameSize } from './frames';
import { stampOrdinProperties } from './metadata';
import { WorkError } from './store';

/** Page breaks in raster pixels, using measured row boundaries. Never cut a row
 * or rely on an assumed line height. A small last page shares the prior page. */
export function visualBreaks(
  width: number,
  height: number,
  rows: number[],
  deck: boolean
) {
  const limit = width * (deck ? 0.62 : 1.22);
  if (height <= limit * 1.25) return [];
  const candidates = [
    ...new Set(rows.filter(n => Number.isInteger(n) && n > 0 && n < height)),
  ].sort((a, b) => a - b);
  const cuts: number[] = [];
  let start = 0;
  while (height - start > limit * 1.18) {
    const remaining = height - start;
    const goal = start + remaining / Math.ceil(remaining / limit);
    const allowed = candidates.filter(
      n => n > start + limit * 0.28 && n <= start + limit * 1.2
    );
    const cut = allowed.sort(
      (a, b) => Math.abs(a - goal) - Math.abs(b - goal)
    )[0];
    if (!cut) break;
    cuts.push(cut);
    start = cut;
  }
  return cuts;
}

export function visualPages(
  png: Buffer,
  rows: number[] | undefined,
  deck: boolean,
  decode: (bytes: Buffer) => NativeImage
) {
  if (!rows?.length) return [png];
  const { width, height } = frameSize(png);
  const cuts = visualBreaks(width, height, rows, deck);
  if (!cuts.length) return [png];
  const image = decode(png);
  const boundaries = [0, ...cuts, height];
  return boundaries.slice(1).map((bottom, i) => {
    const y = boundaries[i];
    return image.crop({ x: 0, y, width, height: bottom - y }).toPNG();
  });
}

/** Preserve the reviewed image and sources rather than generating new label text. */
export async function visualPdf(picture: Buffer | Buffer[], title: string) {
  const pdf = await PDFDocument.create();
  pdf.setProducer('Ordin');
  pdf.setCreator('Ordin');
  pdf.setTitle(title);
  const pages = Array.isArray(picture) ? picture : [picture];
  for (const [index, bytes] of pages.entries()) {
    const image = await pdf.embedPng(bytes);
    const width = image.width / 2;
    const height = image.height / 2;
    const margin = pages.length > 1 ? 26 : 0;
    const page = pdf.addPage([width, height + 2 * margin]);
    page.drawImage(image, { x: 0, y: margin, width, height });
    if (margin)
      page.drawText(
        'Generated demonstrative    ' + (index + 1) + ' / ' + pages.length,
        { x: 24, y: 10, size: 10 }
      );
  }
  return Buffer.from(await pdf.save());
}

export async function visualDeck(
  picture: Buffer | Buffer[],
  title: string,
  engine: Engine,
  parent: string
) {
  const pages = Array.isArray(picture) ? picture : [picture];
  const cm = (value: number) => value.toFixed(4) + 'cm';
  const folder = await mkdtemp(path.join(parent, 'presentation-'));
  try {
    const deck = path.join(folder, 'visual.pptx');
    await createOfficeFile(engine, deck);
    const operations = [];
    for (const [index, png] of pages.entries()) {
      const name = 'visual-' + index + '.png';
      await writeFile(path.join(folder, name), png);
      const { width, height } = frameSize(png);
      const maxHeight = pages.length > 1 ? 17.7 : 19;
      const scale = Math.min(33.8 / width, maxHeight / height);
      const parent = '/slide[' + (index + 1) + ']';
      operations.push(
        {
          command: 'add',
          parent: '/',
          type: 'slide',
          props: { layout: 'blank' },
        },
        {
          command: 'add',
          parent,
          type: 'picture',
          props: {
            src: 'asset:' + name,
            x: cm((33.867 - width * scale) / 2),
            y: cm((maxHeight - height * scale) / 2),
            width: cm(width * scale),
            height: cm(height * scale),
          },
        }
      );
      if (pages.length > 1)
        operations.push({
          command: 'add',
          parent,
          type: 'shape',
          props: {
            x: '1cm',
            y: '18cm',
            width: '29cm',
            height: '0.85cm',
            text:
              'Generated demonstrative    ' +
              (index + 1) +
              ' / ' +
              pages.length,
            fontSize: '11pt',
            color: '3F3F46',
            fill: 'none',
            line: 'none',
          },
        });
    }
    const built = await applyOperations(
      engine,
      deck,
      checkOperations(operations, folder)
    );
    if (!built.ok || !(await validateFile(engine, deck)).ok)
      throw new WorkError(
        'The presentation did not pass validation. Save the picture or PDF instead.'
      );
    const bytes = stampOrdinProperties(await readFile(deck), title);
    const parts = unzipSync(bytes);
    const images = Object.entries(parts).filter(([name]) =>
      name.startsWith('ppt/media/')
    );
    if (
      pages.some(
        (png, i) =>
          !parts['ppt/slides/slide' + (i + 1) + '.xml'] ||
          !images.some(([, data]) => png.equals(data))
      )
    )
      throw new WorkError(
        'The presentation did not preserve the reviewed picture. Save the PDF instead.'
      );
    return bytes;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
