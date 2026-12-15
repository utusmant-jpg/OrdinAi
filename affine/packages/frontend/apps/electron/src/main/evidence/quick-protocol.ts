import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

import { recordingKind } from '../../shared/ordin-recordings';
import { mediaTool, webmVideo } from '../media-tool';
import { getQuickStore, quickFile } from './quick-store';
import { recordingInput } from './recording-plan';

const types: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};
const exec = promisify(execFile);
const previews = new Map<string, Promise<void>>();

// Some native Electron players do not have the required codec. Only if
// requested, transcode a seekable derivative alongside the immutable source.
// Concurrent media requests share one job; never publish partial output.
async function preview(filename: string, video: boolean) {
  const output = path.join(path.dirname(filename), 'preview.webm');
  try {
    const cached = await quickFile(output);
    await cached.handle.close();
    if (cached.size) return output;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let running = previews.get(output);
  if (!running) {
    const temp = path.join(path.dirname(output), randomUUID() + '.webm');
    running = (async () => {
      try {
        await exec(
          mediaTool('ffmpeg'),
          [
            '-nostdin',
            '-n',
            '-hide_banner',
            '-v',
            'error',
            '-nostats',
            ...recordingInput,
            '-threads',
            '2',
            '-i',
            filename,
            ...(video
              ? [
                  '-map',
                  '0:V:0?',
                  ...webmVideo('quick', "scale=w='min(iw,1280)':h=-2"),
                ]
              : []),
            '-map',
            '0:a:0?',
            '-ac',
            '2',
            '-c:a',
            'libopus',
            '-b:a',
            '96k',
            '-map_metadata',
            '-1',
            '-map_chapters',
            '-1',
            temp,
          ],
          { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 3600000 }
        );
        await rename(temp, output);
      } finally {
        previews.delete(output);
        await rm(temp, { force: true }).catch(() => {});
      }
    })();
    previews.set(output, running);
  }
  await running;
  return output;
}

function byteRange(value: string | null, size: number) {
  if (value === null) return { start: 0, end: size - 1 };
  const m = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!m || (!m[1] && !m[2])) return;
  const a = Number(m[1]),
    b = Number(m[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return;
  const start = m[1] ? a : Math.max(0, size - b);
  const end = m[1] && m[2] ? Math.min(size - 1, b) : size - 1;
  return start <= end ? { start, end } : undefined;
}

export async function quickResponse(
  request: Request,
  id: string,
  store = getQuickStore()
) {
  let input: Awaited<ReturnType<typeof quickFile>> | undefined;
  try {
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405 });
    request.signal.throwIfAborted();
    const source = await store.original(id);
    const kind = recordingKind(source.name);
    const convert =
      kind && new URL(request.url).searchParams.get('playable') === '1';
    const mime = convert
      ? kind + '/webm'
      : types[path.extname(source.name).toLowerCase()];
    if (!mime) return new Response(null, { status: 415 });
    input = await quickFile(
      convert ? await preview(source.path, kind === 'video') : source.path
    );
    if (!convert && input.stamp !== source.stamp)
      return new Response(null, { status: 409 });
    const { size, handle } = input;
    const range = request.headers.get('Range');
    const bounds = byteRange(range, size);
    if (!bounds)
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': 'bytes */' + size },
      });
    const { start, end } = bounds;
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
      'Content-Type': mime,
      'Content-Length': String(end - start + 1),
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (range)
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    const status = range ? 206 : 200;
    if (request.method === 'HEAD')
      return new Response(null, { status, headers });
    request.signal.throwIfAborted();
    // Bound read-ahead in chunks, rather than buffering a recording on seek.
    const stream = handle.createReadStream({
      start,
      end,
      highWaterMark: 256 * 1024,
      autoClose: true,
      signal: request.signal,
    });
    const body = Readable.toWeb(stream, {
      strategy: { highWaterMark: 1 },
    }) as ReadableStream<Uint8Array>;
    input = undefined;
    return new Response(body, { status, headers });
  } catch {
    return new Response(null, { status: 404 });
  } finally {
    await input?.handle.close().catch(() => {});
  }
}
