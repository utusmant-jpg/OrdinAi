// Package a completed Ordin Windows build. The production path requires the
// publisher's certificate in the Windows user store and a trusted timestamp.
import { execFileSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractFile } from '@electron/asar';

import {
  checkWindowsResource,
  windowsResources,
} from './windows-resources.mjs';

const [, , input, dest, arch, mode, ...extra] = process.argv;
if (
  !input ||
  !dest ||
  !['arm64', 'x64'].includes(arch) ||
  (mode !== undefined && mode !== '--unsigned') ||
  extra.length
)
  throw new Error(
    'Usage: npm run windows:installer -- <packaged directory> <output directory> <x64|arm64> [--unsigned]'
  );
const unsigned = mode === '--unsigned';
const signer = fileURLToPath(new URL('./sign-windows.mjs', import.meta.url));
const sign = file =>
  execFileSync(process.execPath, [signer, file], { stdio: 'inherit' });
if (!unsigned && process.platform !== 'win32')
  throw new Error(
    'Signing requires a Windows host with SignTool. Use --unsigned for local tests.'
  );

const folder = path.resolve(input);
const out = path.resolve(dest);
const relative = path.relative(folder, out);
if (
  !relative ||
  (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
)
  throw new Error('Put installer output outside the application directory.');
const { version } = JSON.parse(
  await readFile(
    new URL('../../../../../../package.json', import.meta.url),
    'utf8'
  )
);
const archive = path.join(folder, 'resources/app.asar');
if (
  !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ||
  JSON.parse(extractFile(archive, 'package.json').toString()).version !==
    version
)
  throw new Error('Unexpected Ordin package version.');
const main = extractFile(archive, 'dist/main.js');
for (const name of windowsResources) {
  checkWindowsResource(
    name,
    await readFile(path.join(folder, name)),
    arch,
    main
  );
}

// Only remove shipped files. Files a user adds, including inside the install
// directory, must never be swept up by an upgrade or an uninstall.
const dirs = [];
const files = [];
for (const name of (await readdir(folder, { recursive: true })).sort()) {
  const stat = await lstat(path.join(folder, name));
  if (
    (!stat.isDirectory() && !stat.isFile()) ||
    /["$*\n\r?]/.test(name) ||
    /\.(?:env|pem|p12|pfx|key|sqlite|db)$|ordin-workspace\.json$/i.test(name)
  )
    throw new Error('Unexpected entry in the Windows build: ' + name);
  (stat.isDirectory() ? dirs : files).push(name.split(path.sep).join('\\'));
}

const label = arch === 'arm64' ? 'ARM64' : 'x64';
const filename =
  'Ordin-Setup-' + label + (unsigned ? '-unsigned' : '') + '.exe';
if (!unsigned) sign(path.join(folder, 'Ordin.exe'));
await mkdir(out, { recursive: true });
const staging = await mkdtemp(path.join(out, '.ordin-setup-'));
try {
  const setup = path.join(staging, filename);
  const cleanup = path.join(staging, 'remove.nsh');
  await writeFile(
    cleanup,
    '\uFEFF' +
      [
        ...files.map(name => 'Delete "$Payload\\' + name + '"'),
        ...dirs.reverse().map(name => 'RMDir "$Payload\\' + name + '"'),
      ].join('\r\n') +
      '\r\n'
  );
  const flag = process.platform === 'win32' ? '/' : '-';
  const defines = {
    APP_DIR: folder,
    OUTPUT: setup,
    ARCH: label,
    VERSION: version,
    CLEANUP: cleanup,
    ...(unsigned
      ? { LOCAL_TEST: '1' }
      : { SIGN_NODE: process.execPath, SIGN_SCRIPT: signer }),
  };
  execFileSync(
    'makensis',
    [
      flag + 'V2',
      flag + 'WX',
      ...Object.entries(defines).map(
        ([key, val]) => flag + 'D' + key + '=' + val
      ),
      fileURLToPath(new URL('./ordin-installer.nsi', import.meta.url)),
    ],
    { stdio: 'inherit' }
  );
  if (!unsigned) sign(setup);
  await rename(setup, path.join(out, filename));
  console.log(path.join(out, filename));
} finally {
  await rm(staging, { recursive: true, force: true });
}
