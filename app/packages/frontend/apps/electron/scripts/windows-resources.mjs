import { createHash } from 'node:crypto';

import { checkMediaDigest, mediaEncoder } from './stage-media-tools.mjs';
import { officeEngineDigest } from './stage-office-engine.mjs';

const tools = 'resources/document-tools/';
const media = tools + 'media/';
const office = tools + 'engine/ordin-office.exe';

export const windowsResources = [
  'Ordin.exe',
  office,
  ...['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt'].map(
    name => tools + 'engine/licenses/' + name
  ),
  ...['ffmpeg.exe', 'ffprobe.exe', 'LICENSE.txt', 'NOTICE.txt'].map(
    name => media + name
  ),
];

// Run against both the actual packaged folder and the final ZIP. Staging
// alone cannot catch missing files or resources mixed across build targets.
export function checkWindowsResource(name, data, arch, main) {
  if (!data?.length) throw new Error('Missing Windows resource ' + name);
  if (!name.endsWith('.exe')) return;
  const pe = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const pos = pe.length >= 64 ? pe.readUInt32LE(60) : 0;
  const machine = { arm64: 0xaa64, x64: 0x8664 }[arch];
  if (
    !machine ||
    pos < 64 ||
    pos + 6 > pe.length ||
    pe.readUInt16LE(0) !== 0x5a4d ||
    pe.readUInt32LE(pos) !== 0x4550 ||
    pe.readUInt16LE(pos + 4) !== machine
  )
    throw new Error('Wrong Windows architecture or damaged executable ' + name);
  if (name === 'Ordin.exe') return;
  const digest = createHash('sha256').update(pe).digest('hex');
  if (name === office) {
    if (officeEngineDigest('win32', arch) !== digest)
      throw new Error('Windows resource checksum mismatch ' + name);
    return;
  }
  const key = name === media + 'ffmpeg.exe' ? 'ffmpeg' : 'ffprobe';
  checkMediaDigest(main, key, digest);
  if (name === media + 'ffmpeg.exe') mediaEncoder(pe);
}
