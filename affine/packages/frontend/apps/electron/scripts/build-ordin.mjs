import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const scripts = 'packages/frontend/apps/electron/scripts/';
if (
  !['win32', 'linux', 'darwin'].includes(process.platform) ||
  !['arm64', 'x64'].includes(process.arch)
) {
  throw new Error(
    'Build Ordin on Windows, macOS, or Linux using a native ARM64 or x64 Node.js runtime.'
  );
}
// --platform and --arch build for another system, for example Windows
// ARM64 on Linux x64. Both default to this computer's.
const argv = process.argv.slice(2);
const option = name => {
  const index = argv.findIndex(arg => arg === '--' + name || arg.startsWith('--' + name + '='));
  if (index < 0) return undefined;
  const arg = argv[index];
  return arg.includes('=') ? arg.split('=')[1] : argv[index + 1];
};
const targetPlatform = option('platform') ?? process.platform;
const targetArch = option('arch') ?? process.arch;
if (!['win32', 'linux', 'darwin'].includes(targetPlatform) || !['arm64', 'x64'].includes(targetArch))
  throw new Error('Choose --platform win32, linux or darwin and --arch arm64 or x64.');
const env = {
  ...process.env,
  ORDIN_TARGET_PLATFORM: targetPlatform,
  ORDIN_TARGET_ARCH: targetArch,
};
function run(...args) {
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', env });
}

run(
  '.yarn/releases/yarn-4.18.0.cjs',
  'install',
  '--immutable',
  '--mode=skip-build'
);
run(scripts + 'bundle-ordin.mjs');
run(scripts + 'package-ordin.mjs', ...process.argv.slice(2));
