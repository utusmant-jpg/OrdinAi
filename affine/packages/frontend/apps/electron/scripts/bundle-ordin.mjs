import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { stageDocumentTools } from './stage-document-tools.mjs';
import { stageMediaTools } from './stage-media-tools.mjs';
import { stageOfficeEngine } from './stage-office-engine.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(desktop, '../../../..');
const output = path.join(desktop, 'dist/ordin');
await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, 'renderer'), { recursive: true });

// The platform and architecture the build is for, which may differ from this
// computer's (for example Windows ARM64 built on Linux x64).
const targetPlatform = process.env.ORDIN_TARGET_PLATFORM || process.platform;
const targetArch = process.env.ORDIN_TARGET_ARCH || process.arch;
const buildCache = path.join(desktop, 'dist/ordin-build-cache');
const media = await stageMediaTools(
  path.join(output, 'document-tools'),
  buildCache,
  targetPlatform,
  targetArch
);

await build({
  entryPoints: {
    main: path.join(desktop, 'src/main/index.ts'),
    'review-worker': path.join(desktop, 'src/main/evidence/review-worker.ts'),
    'discovery-worker': path.join(desktop, 'src/main/discovery/worker.ts'),
    'text-scan-worker': path.join(
      desktop,
      'src/main/discovery/text-scan-worker.ts'
    ),
    'scan-reader-worker': path.join(
      desktop,
      'src/main/discovery/scan-reader-worker.ts'
    ),
    'text-index-worker': path.join(
      desktop,
      'src/main/discovery/text-index-worker.ts'
    ),
    'model-preload': path.join(desktop, 'src/preload/ordin-models.ts'),
    'presentation-preload': path.join(
      desktop,
      'src/preload/ordin-presentation-preload.ts'
    ),
  },
  outdir: output,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  bundle: true,
  external: ['electron'],
  // Shared main-process modules (the logger reads config.ts) expect the
  // release channel the upstream build injects.
  define: {
    ORDIN_MEDIA_DIGESTS: JSON.stringify(media?.digests ?? null),
    ORDIN_WEBM_ENCODER: JSON.stringify(media?.encoder ?? 'libvpx'),
    REPLACE_ME_BUILD_ENV: JSON.stringify('stable'),
    ORDIN_RELEASE_PUBLIC_KEY: JSON.stringify(
      await readFile(new URL('./ordin-release.pub', import.meta.url), 'utf8')
    ),
    ORDIN_DOWNLOAD_KEY: JSON.stringify(process.env.ORDIN_DOWNLOAD_KEY || ''),
  },
});
await cp(
  createRequire(import.meta.url).resolve('@toeverything/pdfium/wasm'),
  path.join(output, 'pdfium.wasm')
);
await stageDocumentTools(
  path.join(output, 'document-tools'),
  targetPlatform,
  targetArch,
  buildCache
);
await stageOfficeEngine(
  path.join(output, 'document-tools'),
  buildCache,
  targetPlatform,
  targetArch
);
// The spell-check dictionary ships with Ordin so Chromium never downloads
// one from Google at launch.
await cp(
  path.join(desktop, 'resources/dictionaries/en-US-10-1.bdic'),
  path.join(output, 'dictionaries/en-US-10-1.bdic')
);
const env = {
  ...process.env,
  BUILD_TYPE: 'stable',
  NODE_ENV: 'production',
  PUBLIC_PATH: '/',
  GITHUB_SHA:
    process.env.GITHUB_SHA ||
    execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
};
delete env.R2_SECRET_ACCESS_KEY;
delete env.SENTRY_AUTH_TOKEN;
execFileSync(
  process.execPath,
  [
    'tools/cli/bin/runner.js',
    'affine.ts',
    'bundle',
    '--package',
    '@affine/electron-renderer',
  ],
  {
    cwd: root,
    env,
    stdio: 'inherit',
  }
);
await cp(
  path.resolve(desktop, '../electron-renderer/dist'),
  path.join(output, 'renderer'),
  { recursive: true }
);
