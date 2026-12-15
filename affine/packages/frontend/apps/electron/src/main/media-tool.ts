import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { ModelError } from './models/model-error';

type Command = 'ffmpeg' | 'ffprobe';
declare const ORDIN_MEDIA_DIGESTS: Record<Command, string> | null;
const verified = new Map<string, string>();

export function verifiedMediaTool(
  root: string,
  name: Command,
  expected: string,
  platform: NodeJS.Platform
) {
  const file = path.join(
    root,
    'document-tools',
    'media',
    platform === 'darwin' ? name : name + '.exe'
  );
  try {
    const info = statSync(file, { bigint: true });
    const version = [
      expected,
      info.ino,
      info.size,
      info.mtimeNs,
      info.ctimeNs,
    ].join(':');
    if (verified.get(file) === version) return file;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const fd = openSync(file, 'r');
    try {
      let read;
      while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0)
        hash.update(buffer.subarray(0, read));
    } finally {
      closeSync(fd);
    }
    if (hash.digest('hex') !== expected) throw new Error('Unexpected program');
    verified.set(file, version);
    return file;
  } catch {
    throw new ModelError(
      'The recording tools are missing or damaged. Reinstall Ordin to restore them.'
    );
  }
}

export function mediaRoot(bundle: string, resources: string) {
  return bundle.split(path.sep).includes('app.asar') ? resources : bundle;
}

export function mediaTool(name: Command) {
  if (typeof ORDIN_MEDIA_DIGESTS !== 'object' || !ORDIN_MEDIA_DIGESTS)
    return name;
  return verifiedMediaTool(
    mediaRoot(__dirname, process.resourcesPath),
    name,
    ORDIN_MEDIA_DIGESTS[name],
    process.platform
  );
}

declare const ORDIN_WEBM_ENCODER: 'libvpx' | 'libsvtav1';
const useAV1 = () =>
  typeof ORDIN_WEBM_ENCODER === 'string' && ORDIN_WEBM_ENCODER === 'libsvtav1';
export const previewCodec = () => (useAV1() ? 'av01.0.05M.08' : 'vp9');

// Keep WebM seeking, timing filters and audio mapping the same across
// recording previews, Quick Chat and exported clips. Only the encoder
// options and its minimum frame dimensions differ by target.
export function webmVideo(mode: 'preview' | 'quick' | 'clip', filter: string) {
  if (useAV1()) {
    // SVT requires even dimensions at least 64 pixels wide and high.
    // Pad the edges without cropping any source pixels.
    return [
      '-vf',
      filter + ",pad=w='max(64,ceil(iw/2)*2)':h='max(64,ceil(ih/2)*2)'",
      '-c:v',
      'libsvtav1',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      '11',
      '-crf',
      '30',
      '-svtav1-params',
      'lp=2',
    ];
  }
  const preview = mode === 'preview';
  return [
    '-vf',
    filter,
    '-c:v',
    preview ? 'libvpx-vp9' : 'libvpx',
    ...(mode === 'clip'
      ? []
      : [
          '-threads:v',
          '2',
          '-deadline',
          'realtime',
          '-cpu-used',
          preview ? '5' : '6',
        ]),
    '-b:v',
    preview ? '600k' : '1200k',
    ...(mode === 'quick' ? ['-pix_fmt', 'yuv420p'] : []),
  ];
}
