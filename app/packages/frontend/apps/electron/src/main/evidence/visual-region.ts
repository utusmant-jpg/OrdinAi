import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { imageSize } from 'image-size';

import type { EvidenceRegion } from '../../shared/ordin-discovery';
import { ImageOcr } from '../discovery/image-ocr';
import { documentToolPath, verifyCropText } from '../discovery/run-pdf-worker';
import { mediaTool } from '../media-tool';

type Rgba = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

function runPipe(args: string[], input: Buffer, signal?: AbortSignal) {
  return new Promise<Buffer | undefined>(resolve => {
    let done = false;
    const finish = (value?: Buffer) => {
      if (!done) {
        done = true;
        resolve(value);
      }
    };
    const child = spawn(mediaTool('ffmpeg'), args, {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    const stop = () => {
      child.kill('SIGKILL');
      finish();
    };
    const timeout = setTimeout(stop, 10000);
    const abort = () => stop();
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.on('error', () => finish());
    child.on('close', code => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      finish(code === 0 ? Buffer.concat(chunks) : undefined);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function enlargedHeader(
  bytes: Buffer,
  signal: AbortSignal,
  closer = false
) {
  const result = await runPipe(
    [
      '-nostdin',
      '-v',
      'error',
      '-noautorotate',
      '-f',
      'image2pipe',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      closer
        ? 'crop=iw*0.55:ih*0.055:0:0,scale=2400:-1:flags=bicubic,pad=iw:ih+120:0:60:white'
        : 'crop=iw:ih*0.08:0:0,scale=3000:-1:flags=lanczos,pad=iw:ih+100:0:50:white',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    bytes,
    signal
  );
  signal.throwIfAborted();
  if (result?.length && result.length <= 3500000) return result;
  return undefined;
}

/** Detail questions use a real crop of the rendered original. Keep the
 * full page for questions spanning several sides or without a direction. */
export async function questionCrop(
  bytes: Buffer,
  question: string,
  signal: AbortSignal
) {
  const left = /\bleft\b/i.test(question),
    right = /\bright\b/i.test(question);
  const top = /\b(top|upper)\b/i.test(question),
    bottom = /\b(bottom|lower)\b/i.test(question);
  if (
    !/\b(corner|edge|margin|side|quadrant|top|bottom|upper|lower)\b/i.test(
      question
    ) ||
    (left === right && top === bottom) ||
    (left && right) ||
    (top && bottom)
  )
    return;
  const x = right ? 'iw-ow' : '0',
    y = bottom ? 'ih-oh' : '0';
  const width = left || right ? 'iw*0.55' : 'iw',
    height = top || bottom ? 'ih*0.55' : 'ih';
  const crop = await runPipe(
    [
      '-nostdin',
      '-v',
      'error',
      '-noautorotate',
      '-f',
      'image2pipe',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      'crop=' +
        width +
        ':' +
        height +
        ':' +
        x +
        ':' +
        y +
        ",scale='min(iw*2,1800)':'min(ih*2,1800)':force_original_aspect_ratio=decrease",
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    bytes,
    signal
  );
  signal.throwIfAborted();
  if (crop?.length)
    return {
      bytes: crop,
      area: [
        top ? 'top' : bottom ? 'bottom' : '',
        left ? 'left' : right ? 'right' : '',
      ]
        .filter(Boolean)
        .join(' '),
    };
  return undefined;
}

function decodeOriginal(bytes: Buffer, signal?: AbortSignal) {
  return runPipe(
    [
      '-nostdin',
      '-v',
      'error',
      '-noautorotate',
      '-f',
      'image2pipe',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    bytes,
    signal
  );
}

function encodePng(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  signal?: AbortSignal
) {
  const upscale = width < 500 ? 3 : 1;
  return runPipe(
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      width + 'x' + height,
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      upscale === 1 ? 'null' : 'scale=iw*' + upscale + ':ih*' + upscale,
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    signal
  );
}

function wordsIn(text: string) {
  return (text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(word => word.toLowerCase())
    .filter(word => word.length >= 2 || /\d/.test(word));
}
function expectedText(observation: string | undefined) {
  if (!observation) return [];
  const plain = observation.replace(/\*+/g, '');
  const quoted = [...plain.matchAll(/“([^”]+)”|"([^"]+)"|`([^`]+)`/g)].map(
    match => match[1] ?? match[2] ?? match[3]
  );
  const labeled = [
    ...plain.matchAll(
      /\b(?:transcribed text|legible text|text)\s*:\s*([^\n.]{2,120})/gi
    ),
  ].map(match => match[1]);
  const read = [
    ...plain.matchAll(/\b(?:reads?|says?)\s+([^\n.]{2,120})/gi),
  ].map(match => match[1]);
  const candidates = quoted.length ? quoted : labeled.length ? labeled : read;
  const words = [
    ...new Set(candidates.flatMap(candidate => wordsIn(candidate))),
  ].filter(
    word =>
      !/^(?:the|and|with|text|transcribed|visible|sign|image|frame|illegible)$/.test(
        word
      )
  );
  return words.slice(0, 12);
}
function editDistanceAtMostOne(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0,
    j = 0,
    edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    edits++;
    if (edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
function wordMatches(expected: string, actual: string) {
  return (
    expected === actual ||
    (expected.length >= 5 &&
      actual.length >= 4 &&
      editDistanceAtMostOne(expected, actual))
  );
}
function textMatches(expected: string[], actual: string) {
  if (!expected.length) return false;
  const actualWords = new Set(wordsIn(actual));
  const matches = expected.filter(word =>
    [...actualWords].some(actual => wordMatches(word, actual))
  );
  const digits = expected.filter(word => /\d/.test(word));
  return (
    matches.length / expected.length >= 0.6 &&
    matches.some(word => word.length >= 4) &&
    // Numeric identifiers must match digit-for-digit: a crop reading
    // 447 is not evidence of access code 4471.
    digits.every(word => actualWords.has(word))
  );
}
async function cropText(
  image: Rgba,
  region: EvidenceRegion,
  expected: string[],
  signal?: AbortSignal
) {
  const pad = 4;
  const x0 = Math.max(0, Math.floor(region.x * image.width) - pad);
  const y0 = Math.max(0, Math.floor(region.y * image.height) - pad);
  const x1 = Math.min(
    image.width,
    Math.ceil((region.x + region.width) * image.width) + pad
  );
  const y1 = Math.min(
    image.height,
    Math.ceil((region.y + region.height) * image.height) + pad
  );
  const width = x1 - x0,
    height = y1 - y0;
  if (width < 3 || height < 3) return '';
  const crop = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    crop.set(
      image.data.subarray(
        ((y0 + y) * image.width + x0) * 4,
        ((y0 + y) * image.width + x0 + width) * 4
      ),
      y * width * 4
    );
  const png = await encodePng(crop, width, height, signal);
  if (!png) return '';
  if (process.versions.electron) {
    const readings = await verifyCropText(png, signal).catch(() => []);
    return readings.find(value => textMatches(expected, value)) ?? '';
  }
  const ocr = new ImageOcr(createRequire(documentToolPath('package.json')));
  try {
    // the crop is verified against the expected transcript below, so the
    // indexing noise filter would only drop the very letters being matched
    const sparse = (await ocr.read(png, true, false)).text;
    if (textMatches(expected, sparse)) return sparse;
    return (await ocr.read(png, false, false)).text || sparse;
  } catch {
    return '';
  } finally {
    await ocr.close().catch(() => {});
  }
}

function scaleDown(
  data: Buffer,
  width: number,
  height: number,
  scaledWidth: number,
  scaledHeight: number
) {
  if (width === scaledWidth && height === scaledHeight)
    return new Uint8ClampedArray(data);
  const scaled = new Uint8ClampedArray(scaledWidth * scaledHeight * 4);
  for (let y = 0; y < scaledHeight; y++) {
    const sourceY = Math.min(
      height - 1,
      Math.floor((y * height) / scaledHeight)
    );
    for (let x = 0; x < scaledWidth; x++) {
      const sourceX = Math.min(
        width - 1,
        Math.floor((x * width) / scaledWidth)
      );
      scaled.set(
        data.subarray(
          (sourceY * width + sourceX) * 4,
          (sourceY * width + sourceX) * 4 + 4
        ),
        (y * scaledWidth + x) * 4
      );
    }
  }
  return scaled;
}

async function decodeScaled(
  bytes: Buffer,
  signal?: AbortSignal
): Promise<Rgba | undefined> {
  try {
    const dimensions = imageSize(bytes);
    const width = dimensions.width,
      height = dimensions.height;
    if (
      !width ||
      !height ||
      width * height > 24_000_000 ||
      (dimensions.type !== 'png' &&
        dimensions.type !== 'jpg' &&
        dimensions.type !== 'webp')
    )
      return undefined;
    const decoded = await decodeOriginal(bytes, signal);
    if (!decoded || decoded.length !== width * height * 4) return undefined;
    const scale = Math.min(1, 1200 / Math.max(width, height));
    const scaledWidth = Math.max(1, Math.round(width * scale));
    const scaledHeight = Math.max(1, Math.round(height * scale));
    return {
      width: scaledWidth,
      height: scaledHeight,
      data: scaleDown(decoded, width, height, scaledWidth, scaledHeight),
    };
  } catch {
    return undefined;
  }
}

function colorDistance(
  data: Uint8ClampedArray,
  at: number,
  background: [number, number, number]
) {
  const red = data[at] - background[0];
  const green = data[at + 1] - background[1];
  const blue = data[at + 2] - background[2];
  return Math.sqrt(red * red + green * green + blue * blue);
}

function dominantBackground(image: Rgba): [number, number, number] {
  const bins = new Map<
    number,
    { count: number; red: number; green: number; blue: number }
  >();
  const add = (x: number, y: number) => {
    const at = (y * image.width + x) * 4;
    if (image.data[at + 3] < 32) return;
    const red = image.data[at],
      green = image.data[at + 1],
      blue = image.data[at + 2];
    const key = ((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4);
    const bin = bins.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
    bin.count++;
    bin.red += red;
    bin.green += green;
    bin.blue += blue;
    bins.set(key, bin);
  };
  const stepX = Math.max(1, Math.floor(image.width / 120));
  const stepY = Math.max(1, Math.floor(image.height / 120));
  for (let x = 0; x < image.width; x += stepX) {
    add(x, 0);
    add(x, image.height - 1);
  }
  for (let y = 0; y < image.height; y += stepY) {
    add(0, y);
    add(image.width - 1, y);
  }
  const dominant = [...bins.values()].sort((a, b) => b.count - a.count)[0];
  return dominant
    ? [
        dominant.red / dominant.count,
        dominant.green / dominant.count,
        dominant.blue / dominant.count,
      ]
    : [0, 0, 0];
}

function overlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number }
) {
  const width = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const height = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return width * height;
}

/**
 * Vision models are useful at naming a feature but unreliable at returning
 * exact image coordinates. Treat their box as a weak prior, then keep it only
 * when nearby high-contrast pixels form a bounded feature. Otherwise the
 * renderer must not present a machine box as evidence.
 */
export async function supportedEvidenceRegion(
  bytes: Buffer,
  region: EvidenceRegion | undefined,
  observation?: string,
  signal?: AbortSignal
): Promise<EvidenceRegion | undefined> {
  if (!region) return undefined;
  const image = await decodeScaled(bytes, signal);
  if (!image) return undefined;
  const { width, height, data } = image;
  const initial = {
    x0: region.x * width,
    y0: region.y * height,
    x1: (region.x + region.width) * width,
    y1: (region.y + region.height) * height,
  };
  const initialWidth = Math.max(1, initial.x1 - initial.x0);
  const initialHeight = Math.max(1, initial.y1 - initial.y0);
  const padX = Math.max(width * 0.06, initialWidth * 1.2);
  const padY = Math.max(height * 0.06, initialHeight * 3);
  const sx0 = Math.max(0, Math.floor(initial.x0 - padX));
  const sy0 = Math.max(0, Math.floor(initial.y0 - padY));
  const sx1 = Math.min(width, Math.ceil(initial.x1 + padX));
  const sy1 = Math.min(height, Math.ceil(initial.y1 + padY));
  const searchWidth = sx1 - sx0,
    searchHeight = sy1 - sy0;
  if (searchWidth < 3 || searchHeight < 3) return undefined;
  const background = dominantBackground(image);
  const cell = 4;
  const cols = Math.ceil(searchWidth / cell),
    rows = Math.ceil(searchHeight / cell);
  const counts = Array.from({ length: cols * rows }, () => 0);
  const totals = Array.from({ length: cols * rows }, () => 0);
  const pixels: {
    x: number;
    y: number;
    cell: number;
    distance: number;
  }[] = [];
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) {
      const cx = Math.min(cols - 1, Math.floor((x - sx0) / cell));
      const cy = Math.min(rows - 1, Math.floor((y - sy0) / cell));
      const cellIndex = cy * cols + cx;
      totals[cellIndex]++;
      const at = (y * width + x) * 4;
      if (data[at + 3] < 32) continue;
      const distance = colorDistance(data, at, background);
      if (distance >= 45) {
        counts[cellIndex]++;
        pixels.push({ x, y, cell: cellIndex, distance });
      }
    }
  }
  if (pixels.length < 16) return undefined;
  const occupied = counts.map((count, index) => count / totals[index] >= 0.08);
  const radiusX = Math.max(
    2,
    Math.min(10, Math.round(searchWidth / cell / 25))
  );
  const radiusY = 1;
  const dilated = Array.from({ length: cols * rows }, () => false);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      if (!occupied[y * cols + x]) continue;
      for (let dy = -radiusY; dy <= radiusY; dy++)
        for (let dx = -radiusX; dx <= radiusX; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < cols && ny < rows)
            dilated[ny * cols + nx] = true;
        }
    }
  const componentOf = Array.from({ length: cols * rows }, () => -1);
  const components: number[][] = [];
  for (let start = 0; start < dilated.length; start++) {
    if (!dilated[start] || componentOf[start] !== -1) continue;
    const id = components.length;
    const cells: number[] = [];
    const queue = [start];
    componentOf[start] = id;
    let at = 0;
    while (at < queue.length) {
      const current = queue[at++];
      cells.push(current);
      const x = current % cols,
        y = Math.floor(current / cols);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx,
            ny = y + dy,
            next = ny * cols + nx;
          if (
            nx >= 0 &&
            ny >= 0 &&
            nx < cols &&
            ny < rows &&
            dilated[next] &&
            componentOf[next] === -1
          ) {
            componentOf[next] = id;
            queue.push(next);
          }
        }
    }
    components.push(cells);
  }
  type Candidate = {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    count: number;
    contrast: number;
    score: number;
  };
  const summaries = components.map(() => ({
    x0: width,
    y0: height,
    x1: -1,
    y1: -1,
    count: 0,
    contrast: 0,
  }));
  for (const pixel of pixels) {
    const id = componentOf[pixel.cell];
    if (id < 0) continue;
    const summary = summaries[id];
    summary.x0 = Math.min(summary.x0, pixel.x);
    summary.y0 = Math.min(summary.y0, pixel.y);
    summary.x1 = Math.max(summary.x1, pixel.x + 1);
    summary.y1 = Math.max(summary.y1, pixel.y + 1);
    summary.count++;
    summary.contrast += pixel.distance;
  }
  const initialCenterX = (initial.x0 + initial.x1) / 2;
  const initialCenterY = (initial.y0 + initial.y1) / 2;
  const initialDiagonal = Math.hypot(initialWidth, initialHeight);
  const candidates: Candidate[] = [];
  for (const summary of summaries) {
    if (summary.count < 16 || summary.x1 < 0) continue;
    const box = {
      x0: summary.x0,
      y0: summary.y0,
      x1: summary.x1,
      y1: summary.y1,
    };
    const boxWidth = box.x1 - box.x0,
      boxHeight = box.y1 - box.y0;
    const area = boxWidth * boxHeight;
    if (boxWidth < 3 || boxHeight < 3) continue;
    if (area > width * height * 0.45) continue;
    if (boxWidth > width * 0.92 && boxHeight > height * 0.65) continue;
    if (area > initialWidth * initialHeight * 36) continue;
    const density = summary.count / area;
    if (density < 0.015) continue;
    const contrast = summary.contrast / summary.count;
    if (contrast < 35) continue;
    const centerX = (box.x0 + box.x1) / 2,
      centerY = (box.y0 + box.y1) / 2;
    const centerDistance = Math.hypot(
      centerX - initialCenterX,
      centerY - initialCenterY
    );
    if (centerDistance > Math.max(width * 0.25, initialDiagonal * 2.5))
      continue;
    const intersection = overlap(box, initial);
    const overlapRatio =
      intersection / Math.max(1, Math.min(area, initialWidth * initialHeight));
    candidates.push({
      ...box,
      count: summary.count,
      contrast,
      score:
        overlapRatio * 3 -
        centerDistance / Math.max(1, initialDiagonal) +
        Math.min(1, summary.count / 500) * 0.3,
    });
  }
  const best = candidates.sort((a, b) => b.score - a.score)[0];
  if (!best) return undefined;
  const padding = 2;
  const result = {
    x: Math.max(0, best.x0 - padding) / width,
    y: Math.max(0, best.y0 - padding) / height,
    width:
      (Math.min(width, best.x1 + padding) - Math.max(0, best.x0 - padding)) /
      width,
    height:
      (Math.min(height, best.y1 + padding) - Math.max(0, best.y0 - padding)) /
      height,
  };
  if (
    result.width <= 0 ||
    result.height <= 0 ||
    result.x + result.width > 1.000001 ||
    result.y + result.height > 1.000001
  )
    return undefined;
  const expected = expectedText(observation);
  if (expected.length) {
    const actual = await cropText(image, result, expected, signal);
    if (!textMatches(expected, actual)) return undefined;
  } else {
    const boxCenterX = ((best.x0 + best.x1) / 2 - initial.x0) / initialWidth;
    const boxCenterY = ((best.y0 + best.y1) / 2 - initial.y0) / initialHeight;
    const intersection = overlap(best, initial);
    const consistentOverlap =
      intersection / Math.max(1, initialWidth * initialHeight);
    if (
      consistentOverlap < 0.65 ||
      boxCenterX < -0.1 ||
      boxCenterX > 1.1 ||
      boxCenterY < -0.1 ||
      boxCenterY > 1.1
    )
      return undefined;
  }
  return result;
}
