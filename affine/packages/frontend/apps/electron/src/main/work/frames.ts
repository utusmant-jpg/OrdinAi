import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { validEvidenceRegion } from '../../shared/ordin-discovery';
import { recordingKind } from '../../shared/ordin-recordings';
import type { FrameRequest } from '../../shared/ordin-work';
import { probeRecording } from '../evidence/recording-plan';
import { originalFrame } from '../evidence/recording-playback';
import { mediaTool } from '../media-tool';

const exec = promisify(execFile);

export type Crop = { x: number; y: number; width: number; height: number };

/** A crop from 0 to 1 on each side, widened a little so a face is not cut off. */
export function cropFilter(crop: Crop | undefined) {
  if (!crop) return "scale=w='min(1600,iw)':h=-2";
  if (!validEvidenceRegion(crop)) throw new Error('The region is invalid.');
  const pad = 0.04;
  const x = Math.max(0, Math.min(1, crop.x - pad));
  const y = Math.max(0, Math.min(1, crop.y - pad));
  const w = Math.max(0.02, Math.min(1 - x, crop.width + 2 * pad));
  const h = Math.max(0.02, Math.min(1 - y, crop.height + 2 * pad));
  const f = (v: number) => v.toFixed(4);
  return (
    `crop=w=iw*${f(w)}:h=ih*${f(h)}:x=iw*${f(x)}:y=ih*${f(y)},` +
    "scale=w='max(480,min(1200,iw))':h=-2:flags=lanczos"
  );
}

/** FFmpeg writes PNG stills. Store the encoded dimensions, after scaling and cropping. */
export function frameSize(png: Uint8Array) {
  const view = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (
    view.length < 24 ||
    view.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    view.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw new Error('The captured frame is not a PNG image.');
  const width = view.readUInt32BE(16);
  const height = view.readUInt32BE(20);
  if (!width || !height) throw new Error('The captured frame is empty.');
  return { width, height };
}

/** One still from a video or photo original, optionally cropped. */
export async function captureFrame(
  filename: string,
  originalName: string,
  seconds: number,
  crop: Crop | undefined,
  source?: Pick<FrameRequest, 'sampled' | 'track'>,
  signal = new AbortController().signal
) {
  const kind = recordingKind(originalName);
  const photo = /\.(?:png|jpe?g|webp|gif|bmp|tiff?)$/i.test(originalName);
  if (kind !== 'video' && !photo)
    throw new Error('Stills come from a video or a photo.');
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new Error('Give a time in seconds.');
  if (kind === 'video') {
    const plan = await probeRecording(filename, signal);
    if (seconds >= plan.duration + (source?.sampled ? 0.0005 : 0))
      throw new Error('That time is after the end of the recording.');
    const video = plan.tracks.find(
      track =>
        track.kind === 'video' &&
        (source?.track === undefined || track.index === source.track)
    );
    if (!video) throw new Error('This recording has no picture.');
    const decoded = await originalFrame(
      filename,
      seconds,
      1,
      video.index,
      signal,
      source?.sampled === true,
      cropFilter(crop)
    );
    return {
      bytes: decoded.bytes,
      at: Number(decoded.frame.at.toFixed(6)),
      track: video.index,
    };
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'ordin-still-'));
  const output = path.join(directory, 'still.png');
  try {
    await exec(
      mediaTool('ffmpeg'),
      [
        '-nostdin',
        '-hide_banner',
        '-xerror',
        '-v',
        'error',
        '-nostats',
        '-i',
        filename,
        '-frames:v',
        '1',
        '-vf',
        cropFilter(crop),
        '-c:v',
        'png',
        output,
      ],
      { windowsHide: true, signal, timeout: 30000, maxBuffer: 1024 * 1024 }
    );
    const { size } = await stat(output);
    if (!size || size > 16 * 1024 * 1024)
      throw new Error('The frame could not be decoded.');
    return {
      bytes: new Uint8Array(await readFile(output)),
      at: 0,
      track: undefined,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
