import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import extract from 'extract-zip';

import { macSigningIdentity } from './mac-packaging.mjs';

// Pin a monthly build rather than the mutable latest archive. Only the native
// LGPL command-line programs and notices go into the package, never ffplay.
const release =
  'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/';
const targets = {
  x64: {
    platform: 'win64',
    sha256: 'a38f0e8a61686838186ac51e7b81afe3e23a5950b5e9346b38114689da8e02bc',
  },
  arm64: {
    platform: 'winarm64',
    sha256: '7d0f869d152036dab6d8e5ec3ca4cf3a576a365721c7772dd282042873573e23',
  },
};
async function hash(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

// Match the command and its digest together. Both hashes occur in main.js,
// so looking for the hash alone would accept swapped programs.
export function checkMediaDigest(main, command, digest) {
  const expected = new RegExp(
    String.raw`[,{]\s*["']?${command}["']?\s*:\s*["']${digest}["']`
  );
  if (!expected.test(main.toString('utf8')))
    throw new Error('Packaged media checksum mismatch for ' + command);
}

export async function verifyPackagedMacMedia(resources, main) {
  // Check the final signed bytes against exactly what Ordin will trust.
  // Start both helpers with the system path a Finder launch supplies.
  for (const command of ['ffmpeg', 'ffprobe']) {
    const file = path.join(resources, 'document-tools', 'media', command);
    checkMediaDigest(main, command, await hash(file));
    execFileSync(file, ['-version'], {
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 15000,
    });
  }
}

// The Windows ARM64 archive has no VP8/VP9 encoder. Bind the choice
// to the verified target binary, including when packaging on another host.
export function mediaEncoder(binary) {
  const enabled = name => binary.includes('--enable-' + name);
  for (const library of ['libmp3lame', 'libopus', 'libvorbis']) {
    if (!enabled(library)) throw new Error('FFmpeg is missing ' + library);
  }
  if (enabled('libvpx')) return 'libvpx';
  if (enabled('libsvtav1')) return 'libsvtav1';
  throw new Error('FFmpeg has no supported WebM video encoder.');
}

async function stageMacMedia(output, cache, arch) {
  if (process.platform !== 'darwin' || process.arch !== arch)
    throw new Error('Build Mac recording tools on a native ' + arch + ' Mac.');
  const script = fileURLToPath(
    new URL('./build-mac-media.sh', import.meta.url)
  );
  const built = path.join(cache, 'media-' + arch + '-' + (await hash(script)));
  if (!existsSync(built)) {
    await mkdir(cache, { recursive: true });
    const temp = await mkdtemp(path.join(cache, 'media-'));
    try {
      execFileSync('/bin/bash', [script, temp], { stdio: 'inherit' });
      await rename(temp, built);
    } finally {
      await rm(temp, { force: true, recursive: true });
    }
  }
  const dest = path.join(output, 'media');
  await cp(built, dest, { recursive: true });
  const identity = macSigningIdentity();
  const digests = {};
  for (const name of ['ffmpeg', 'ffprobe']) {
    const file = path.join(dest, name);
    execFileSync('lipo', [
      file,
      '-verify_arch',
      arch === 'x64' ? 'x86_64' : arch,
    ]);
    if (identity)
      execFileSync('codesign', [
        '--force',
        '--timestamp',
        '--options',
        'runtime',
        '--sign',
        identity,
        file,
      ]);
    digests[name] = await hash(file);
  }
  const encoder = mediaEncoder(await readFile(path.join(dest, 'ffmpeg')));
  await writeFile(
    path.join(dest, 'NOTICE.txt'),
    [
      'Ordin invokes FFmpeg and ffprobe as separate programs under LGPL 2.1 or later.',
      'Sources, checksums and build instructions: see build-mac-media.sh.',
      'Run /bin/bash build-mac-media.sh /absolute/output/directory on macOS to rebuild.',
      'See licenses/ for FFmpeg, LAME, Ogg, Vorbis, Opus and libvpx notices.',
      '',
    ].join('\n')
  );
  return { digests, encoder };
}

export async function stageMediaTools(output, cache, platform, arch) {
  if (platform === 'darwin') return stageMacMedia(output, cache, arch);
  if (platform !== 'win32') return null;
  const target = targets[arch];
  if (!target)
    throw new Error('Unsupported Windows media architecture ' + arch);
  const base =
    'ffmpeg-n8.1.3-1018-g945159fc5b-' + target.platform + '-lgpl-8.1';
  const archive = path.join(cache, base + '.zip');
  const url = release + base + '.zip';
  await mkdir(cache, { recursive: true });
  if ((await hash(archive).catch(() => null)) !== target.sha256) {
    const temp = archive + '.' + randomUUID();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(300000) });
      if (!res.ok || !res.body)
        throw new Error('Could not download media tools, status ' + res.status);
      await pipeline(res.body, createWriteStream(temp, { flags: 'wx' }));
      if ((await hash(temp)) !== target.sha256)
        throw new Error('Media archive checksum mismatch');
      await rename(temp, archive);
    } finally {
      await rm(temp, { force: true });
    }
  }
  const staging = await mkdtemp(path.join(tmpdir(), 'ordin-media-'));
  try {
    await extract(archive, { dir: staging });
    const src = path.join(staging, base);
    const dest = path.join(output, 'media');
    await mkdir(dest, { recursive: true });
    await copyFile(
      path.join(src, 'LICENSE.txt'),
      path.join(dest, 'LICENSE.txt')
    );
    await writeFile(
      path.join(dest, 'NOTICE.txt'),
      [
        'Ordin runs these unmodified FFmpeg command-line programs as separate processes.',
        'FFmpeg is distributed under the GNU Lesser General Public License v3. See LICENSE.txt.',
        'https://ffmpeg.org/',
        'Binaries: ' + url,
        'Archive SHA-256: ' + target.sha256,
        'FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/945159fc5b',
        'Build scripts: https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/autobuild-2026-11-30-12-45',
        '',
      ].join('\n')
    );
    const digests = {};
    for (const name of ['ffmpeg', 'ffprobe']) {
      const file = path.join(dest, name + '.exe');
      await copyFile(path.join(src, 'bin', name + '.exe'), file);
      digests[name] = await hash(file);
    }
    const encoder = mediaEncoder(await readFile(path.join(dest, 'ffmpeg.exe')));
    console.log('Verified Windows media tools for ' + arch + ' · ' + encoder);
    return { digests, encoder };
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}
