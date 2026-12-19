import { readFile, stat } from 'node:fs/promises';

import { type Canvas, createCanvas, loadImage } from '@napi-rs/canvas';
import { imageSize } from 'image-size';

import { PhotoInputError } from './photo-error';
import type { VisionRaster } from './run-pdf-worker';

// Decode only in the isolated document utility. Never forward archival bytes,
// comments, embedded thumbnails or RGB values hidden behind alpha to vision.
const maxBytes = 3.5 * 1024 * 1024;
const maxPhotoBytes = 12 * 1024 * 1024;
export function encodeVisionRaster(canvas: Canvas): VisionRaster {
  const png = canvas.toBuffer('image/png');
  if (png.length <= maxBytes)
    return {
      mime: 'image/png',
      bytes: png,
      width: canvas.width,
      height: canvas.height,
    };
  for (const quality of [94, 86, 78]) {
    const bytes = canvas.toBuffer('image/jpeg', quality);
    if (bytes.length <= maxBytes)
      return {
        mime: 'image/jpeg',
        bytes,
        width: canvas.width,
        height: canvas.height,
      };
  }
  // Very noisy, large images may exceed the gateway even as JPEGs.
  const reduction = Math.min(
    0.85,
    2048 / Math.max(canvas.width, canvas.height)
  );
  const smaller = createCanvas(
    Math.max(1, Math.round(canvas.width * reduction)),
    Math.max(1, Math.round(canvas.height * reduction))
  );
  smaller
    .getContext('2d')
    .drawImage(canvas, 0, 0, smaller.width, smaller.height);
  return encodeVisionRaster(smaller);
}
function animated(bytes: Buffer, type: string) {
  if (type === 'webp')
    return bytes.toString('ascii', 12, 16) === 'VP8X' && !!(bytes[20] & 2);
  if (type !== 'png') return false;
  for (
    let offset = 8;
    offset + 12 <= bytes.length;
    offset += 12 + bytes.readUInt32BE(offset)
  ) {
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    if (kind === 'acTL') return true;
    if (kind === 'IDAT') break;
  }
  return false;
}
export async function renderPhoto(filename: string): Promise<VisionRaster> {
  if ((await stat(filename)).size > maxPhotoBytes)
    throw new PhotoInputError('size');
  const bytes = await readFile(filename);
  if (bytes.length > maxPhotoBytes) throw new PhotoInputError('size');
  const { type, width, height } = imageSize(bytes);
  if (!type || !['jpg', 'png', 'webp'].includes(type) || !width || !height)
    throw new PhotoInputError('decode');
  if (width * height > 48_000_000 || Math.max(width, height) > 16384)
    throw new PhotoInputError('dimensions');
  if (animated(bytes, type)) throw new PhotoInputError('animated');
  const image = await loadImage(bytes);
  const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
  const canvas = createCanvas(
    Math.max(1, Math.round(image.width * scale)),
    Math.max(1, Math.round(image.height * scale))
  );
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return encodeVisionRaster(canvas);
}

// Geometry only. A scan can contain a horizontal filing stamp over sideways
// handwriting. Never use this hint to skip a page or extract searchable text.
export function encodeVisionPage(
  canvas: Canvas,
  quarterTurn?: -1 | 1
): VisionRaster {
  const { width, height } = canvas;
  if (quarterTurn) {
    const turned = createCanvas(height, width);
    const ctx = turned.getContext('2d');
    ctx.translate(height / 2, width / 2);
    ctx.rotate((quarterTurn * Math.PI) / 2);
    ctx.drawImage(canvas, -width / 2, -height / 2);
    return encodeVisionRaster(turned);
  }
  const scale = Math.min(1, 600 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale));
  const ctx = createCanvas(w, h).getContext('2d');
  ctx.drawImage(canvas, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const rows = new Float64Array(h),
    cols = new Float64Array(w);
  let ink = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      if (data[i] + data[i + 1] + data[i + 2] < 480) {
        rows[y]++;
        cols[x]++;
        ink++;
      }
    }
  const concentration = (lines: Float64Array, span: number) =>
    lines.reduce((sum, n) => sum + (n / span) ** 2, 0) / lines.length;
  const sideways =
    ink > 100 &&
    ink < w * h * 0.18 &&
    concentration(cols, h) > 1.25 * concentration(rows, w);
  return {
    ...encodeVisionRaster(canvas),
    ...(sideways ? { sideways: true } : {}),
  };
}
