import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The office engine Ordin runs for Word, PowerPoint and Excel work products:
 * OfficeCLI (Apache-2.0, https://github.com/iOfficeAI/OfficeCLI), a single
 * native program per platform. The build downloads the pinned release for the
 * target platform and architecture, checks its SHA-256, and ships it under a
 * neutral name with its license and notice.
 */
export const OFFICE_ENGINE_VERSION = '1.0.164';
const RELEASE =
  'https://github.com/iOfficeAI/OfficeCLI/releases/download/v' +
  OFFICE_ENGINE_VERSION +
  '/';
const LICENSE_BASE =
  'https://raw.githubusercontent.com/iOfficeAI/OfficeCLI/v' +
  OFFICE_ENGINE_VERSION +
  '/';
const ASSETS = {
  'linux-x64': {
    file: 'officecli-linux-x64',
    sha256: '5454cafbe0b923c20f2869e72ec8a01783f523e697e73726bf9f61b1a039fdcd',
  },
  'linux-arm64': {
    file: 'officecli-linux-arm64',
    sha256: '842e35581e9e5936e23e4f0bb5f458c4a92afe84d2a37462d536d5f75ea06c2a',
  },
  'win32-x64': {
    file: 'officecli-win-x64.exe',
    sha256: 'fe24634f2472e95c7a23b98b0a0e9575e59620aa5661c5b3f0600c506972d102',
  },
  'win32-arm64': {
    file: 'officecli-win-arm64.exe',
    sha256: 'f342a997d26e5d42a28f72c7d09b0f03362295bcbd80682dd6716036c0196d07',
  },
  'darwin-x64': {
    file: 'officecli-mac-x64',
    sha256: '1a48d9e3cc666a0650bb321acb158187054dc38377e2cb7262ae87656b85cf77',
  },
  'darwin-arm64': {
    file: 'officecli-mac-arm64',
    sha256: 'b4d2c7d9c331d898a9bc49e25e74d793862f24a8f863f9c5f4675e4c7592fce5',
  },
};

export function officeEngineDigest(platform, arch) {
  return ASSETS[platform + '-' + arch]?.sha256;
}

async function download(url, attempts = 4) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'follow' });
      if (!response.ok) throw new Error(url + ' returned ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      last = error;
      await new Promise(resolve => setTimeout(resolve, 2000 * 2 ** attempt));
    }
  }
  throw last;
}

/**
 * Puts the engine in `<output>/engine/` and its license in
 * `<output>/engine/licenses/`. Downloads are kept in `cache`.
 */
export async function stageOfficeEngine(
  output,
  cache,
  platform = process.platform,
  arch = process.arch
) {
  const asset = ASSETS[platform + '-' + arch];
  if (!asset)
    throw new Error('No office engine is published for ' + platform + ' ' + arch);
  await mkdir(cache, { recursive: true });
  const cached = path.join(cache, OFFICE_ENGINE_VERSION + '-' + asset.file);
  let bytes = existsSync(cached) ? await readFile(cached) : undefined;
  const digest = value => createHash('sha256').update(value).digest('hex');
  if (!bytes || digest(bytes) !== asset.sha256) {
    bytes = await download(RELEASE + asset.file);
    if (digest(bytes) !== asset.sha256)
      throw new Error('The office engine download did not match its checksum: ' + asset.file);
    await writeFile(cached, bytes);
  }
  const folder = path.join(output, 'engine');
  await mkdir(path.join(folder, 'licenses'), { recursive: true });
  const target = path.join(folder, platform === 'win32' ? 'ordin-office.exe' : 'ordin-office');
  await copyFile(cached, target);
  if (platform !== 'win32') await chmod(target, 0o755);
  for (const name of ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt']) {
    const local = path.join(cache, OFFICE_ENGINE_VERSION + '-' + name);
    if (!existsSync(local)) await writeFile(local, await download(LICENSE_BASE + name));
    await copyFile(local, path.join(folder, 'licenses', name));
  }
  return target;
}
