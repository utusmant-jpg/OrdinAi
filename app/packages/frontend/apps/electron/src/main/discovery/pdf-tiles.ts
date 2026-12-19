import { createCanvas } from '@napi-rs/canvas';
import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { renderPage } from './pdf-reader';
import type { PdfTile } from './run-pdf-worker';
import { encodeVisionRaster } from './vision-raster';

// Estimate a small scan tilt from the concentration of ink on parallel
// lines. Leave natural images and ambiguous pages alone. No text is read.
function scanAngle(canvas: Awaited<ReturnType<typeof renderPage>>['canvas']) {
  const width = 800;
  const height = Math.min(
    1600,
    Math.round((width * canvas.height) / canvas.width)
  );
  if (height < 100 || height === 1600) return 0;
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.drawImage(canvas, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const ink: number[] = [];
  for (let i = 0; i < data.length; i += 4)
    if (data[i] + data[i + 1] + data[i + 2] < 480) ink.push(i / 4);
  if (ink.length < 1000 || ink.length > width * height * 0.18) return 0;
  const score = (angle: number) => {
    const rows = new Uint32Array(height + 66);
    const slope = Math.tan((angle * Math.PI) / 180);
    for (const pixel of ink)
      rows[
        Math.floor(pixel / width) + 33 - Math.round((pixel % width) * slope)
      ]++;
    return rows.reduce((total, n) => total + n * n, 0);
  };
  const baseline = score(0);
  let best = baseline,
    angle = 0;
  for (let i = -8; i <= 8; i++) {
    const value = score(i / 4);
    if (value > best) {
      best = value;
      angle = i / 4;
    }
  }
  return best > baseline * 1.15 ? angle : 0;
}

export async function renderReadingTiles(
  page: PDFPageProxy
): Promise<PdfTile[]> {
  const { canvas } = await renderPage(page, 3200);
  const { width, height } = canvas;
  const skew = scanAngle(canvas);
  const tiles: PdfTile[] = [];
  for (let i = 0; i < 3; i++) {
    const top = Math.max(0, Math.floor(height * (i / 3 - 0.048)));
    const bottom = Math.min(height, Math.ceil(height * ((i + 1) / 3 + 0.048)));
    const h = bottom - top;
    // Pad before rotation to keep marginal annotations in the derivative.
    const pad = Math.ceil(
      (Math.abs(Math.sin((skew * Math.PI) / 180)) * Math.max(width, h)) / 2
    );
    const tile = createCanvas(width + pad * 2, h + pad * 2);
    const ctx = tile.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tile.width, tile.height);
    ctx.translate(tile.width / 2, tile.height / 2);
    ctx.rotate((-skew * Math.PI) / 180);
    ctx.drawImage(canvas, 0, top, width, h, -width / 2, -h / 2, width, h);
    // A monotone, bounded curve darkens faint ink and preserves black/white.
    const pixels = ctx.getImageData(0, 0, tile.width, tile.height);
    for (let j = 0; j < pixels.data.length; j++) {
      if (j % 4 === 3) continue;
      const c = pixels.data[j];
      pixels.data[j] = c - (0.32 * c * (255 - c)) / 255;
    }
    ctx.putImageData(pixels, 0, 0);
    const { bytes, mime } = encodeVisionRaster(tile);
    tiles.push({
      bytes,
      mime,
      skew,
      region: { x: 0, y: top / height, width: 1, height: h / height },
    });
  }
  return tiles;
}
