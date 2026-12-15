import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { extractFile } from '@electron/asar';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { packager } from '@electron/packager';

import {
  macExtendInfo,
  macSigningIdentity,
  ordinMacSignOptions,
} from './mac-packaging.mjs';
import { verifyPackagedMacMedia } from './stage-media-tools.mjs';
import {
  checkWindowsResource,
  windowsResources,
} from './windows-resources.mjs';

const execFileAsync = promisify(execFile);

const electronDir = fileURLToPath(new URL('../', import.meta.url));
const repo = path.resolve(electronDir, '../../../..');
const require = createRequire(import.meta.url);
const appVersion = require(path.join(repo, '../package.json')).version;
const electronVersion = require('electron/package.json').version;
const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    platform: {
      type: 'string',
      default: process.env.ORDIN_TARGET_PLATFORM || process.platform,
    },
    arch: {
      type: 'string',
      default: process.env.ORDIN_TARGET_ARCH || process.arch,
    },
  },
});
const platform = values.platform;
const arch = values.arch;
// rcedit, which sets a Windows program's icon and details, needs Windows (or
// Wine). Elsewhere Ordin writes them itself after packaging.
const windowsResourcesLater =
  platform === 'win32' && process.platform !== 'win32';
const outputDirectory = values.out
  ? path.resolve(values.out)
  : path.join(electronDir, 'out');
const bundled = path.join(electronDir, 'dist/ordin');
const documentTools = path.join(bundled, 'document-tools');
const windows = platform === 'win32';
const darwin = platform === 'darwin';
const macIdentity = darwin ? macSigningIdentity() : undefined;
if (macIdentity) {
  // Signing after bundling would invalidate the embedded media digests.
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try {
      await execFileAsync('codesign', [
        '--verify',
        '--strict',
        '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
        path.join(documentTools, 'media', tool),
      ]);
    } catch (cause) {
      throw new Error(
        `Rebuild with ORDIN_MAC_SIGN_IDENTITY set before packaging: ${tool} needs a Developer ID signature.`,
        { cause }
      );
    }
  }
}
const fuseConfig = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
};
const stage = await mkdtemp(path.join(tmpdir(), 'ordin-package-'));
try {
  await writeFile(
    path.join(stage, 'package.json'),
    JSON.stringify(
      {
        name: 'ordin',
        productName: 'Ordin',
        version: appVersion,
        main: 'dist/main.js',
        description: 'Ordin desktop workspace',
        license: 'SEE LICENSE IN LICENSE',
      },
      null,
      2
    )
  );
  await cp(bundled, path.join(stage, 'dist'), {
    recursive: true,
    filter: file => file !== documentTools && !file.endsWith('.map'),
  });
  await cp(path.join(repo, 'LICENSE'), path.join(stage, 'LICENSE'));
  await cp(path.join(repo, 'LICENSE-MIT'), path.join(stage, 'LICENSE-MIT'));
  await cp(
    path.join(electronDir, 'resources/pdfium-licenses'),
    path.join(stage, 'licenses/pdfium'),
    { recursive: true }
  );
  await cp(
    path.resolve(repo, '../LICENSE'),
    path.join(stage, 'licenses/Ordin-AGPL.txt')
  );
  await cp(
    path.join(electronDir, 'resources/dictionaries/LICENSE'),
    path.join(stage, 'licenses/spellcheck-dictionaries/LICENSE')
  );
  // The office engine's Apache-2.0 license and notice (section 4).
  await cp(
    path.join(documentTools, 'engine/licenses'),
    path.join(stage, 'licenses/office-engine'),
    { recursive: true }
  );
  // The map, chart and graph libraries the visuals are drawn with.
  await cp(
    path.join(documentTools, 'visual-kit/licenses'),
    path.join(stage, 'licenses/visual-kit'),
    { recursive: true }
  );
  const licenseFiles = [
    'packages/frontend/component/src/fonts/inter/OFL.txt',
    'packages/frontend/component/src/fonts/geist/OFL.txt',
    'packages/frontend/component/src/fonts/tiktok-sans/OFL.txt',
    'node_modules/@toeverything/theme/LICENSE',
    'node_modules/@xmldom/xmldom/LICENSE',
    'node_modules/yauzl/LICENSE',
    'node_modules/buffer-crc32/LICENSE',
    'node_modules/fd-slicer/LICENSE',
    'node_modules/pend/LICENSE',
    'node_modules/react/LICENSE',
    'node_modules/react-dom/LICENSE',
    'node_modules/@anthropic-ai/sdk/LICENSE',
    'node_modules/@anthropic-ai/sdk/LICENSE-MIT',
  ];
  for (const file of licenseFiles) {
    await cp(path.join(repo, file), path.join(stage, 'licenses', file));
  }
  const [output] = await packager({
    dir: stage,
    out: outputDirectory,
    name: 'Ordin',
    executableName: 'Ordin',
    platform,
    arch,
    electronVersion,
    overwrite: true,
    prune: false,
    asar: true,
    extraResource: [documentTools],
    electronZipDir: process.env.ELECTRON_FORGE_ELECTRON_ZIP_DIR,
    ...(darwin
      ? {
          // Fuses must be flipped before macOS signing. Modifying the Mach-O
          // executable after codesigning would invalidate the signature.
          afterCopy: [
            (
              resourcesAppDirectory,
              _electronVersion,
              _platform,
              _arch,
              done
            ) => {
              const contentsPath = path.resolve(resourcesAppDirectory, '../..');
              flipFuses(path.join(contentsPath, 'MacOS', 'Electron'), {
                ...fuseConfig,
              }).then(
                () => done(),
                error => done(error)
              );
            },
          ],
        }
      : {}),
    ...(windows && !windowsResourcesLater
      ? {
          icon: path.join(electronDir, 'resources/icons/icon.ico'),
          win32metadata: {
            CompanyName: 'Ordin',
            ProductName: 'Ordin',
            FileDescription: 'Ordin desktop workspace',
          },
        }
      : {}),
    ...(darwin
      ? {
          icon: path.join(electronDir, 'resources/icons/icon.icns'),
          appBundleId: 'org.ordin.desktop',
          appCategoryType: 'public.app-category.productivity',
          extendInfo: macExtendInfo,
          ...(process.platform === 'darwin' && macIdentity
            ? {
                osxSign: ordinMacSignOptions(macIdentity),
                osxNotarize: process.env.APPLE_ID
                  ? {
                      tool: 'notarytool',
                      appleId: process.env.APPLE_ID,
                      appleIdPassword: process.env.APPLE_PASSWORD,
                      teamId: process.env.APPLE_TEAM_ID,
                    }
                  : undefined,
              }
            : {}),
        }
      : {}),
  });
  const executable = path.join(
    output,
    platform === 'win32'
      ? 'Ordin.exe'
      : platform === 'darwin'
        ? 'Ordin.app/Contents/MacOS/Ordin'
        : 'Ordin'
  );
  if (darwin) {
    if (
      process.platform === 'darwin' &&
      !macIdentity &&
      process.arch === 'arm64'
    ) {
      // Electron's arm64 distribution is ad-hoc signed, but flipping fuses
      // modifies the framework binary. Re-sign only after packager finishes
      // all plist, icon, rename and resource updates.
      await execFileAsync('codesign', [
        '--sign',
        '-',
        '--force',
        '--preserve-metadata=entitlements,requirements,flags,runtime',
        '--deep',
        path.join(output, 'Ordin.app'),
      ]);
    }
    const resources = path.join(output, 'Ordin.app', 'Contents', 'Resources');
    await verifyPackagedMacMedia(
      resources,
      extractFile(path.join(resources, 'app.asar'), 'dist/main.js')
    );
  } else {
    if (windowsResourcesLater)
      await setWindowsResources(
        executable,
        path.join(electronDir, 'resources/icons/icon.ico')
      );
    await flipFuses(executable, fuseConfig);
  }
  if (platform === 'win32') {
    const main = extractFile(
      path.join(output, 'resources/app.asar'),
      'dist/main.js'
    );
    for (const name of windowsResources)
      checkWindowsResource(
        name,
        await readFile(path.join(output, name)),
        arch,
        main
      );
  }
  console.log(executable);
} finally {
  await rm(stage, { recursive: true, force: true, maxRetries: 3 });
}

/** The icon and file details of Ordin.exe, written without rcedit. */
async function setWindowsResources(executable, icon) {
  const ResEdit = await import('resedit');
  const exe = ResEdit.NtExecutable.from(await readFile(executable), {
    ignoreCert: true,
  });
  const resources = ResEdit.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(await readFile(icon));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  const group = groups[0];
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    group ? group.id : 1,
    group ? group.lang : 1033,
    iconFile.icons.map(item => item.data)
  );
  const [info] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  const version = info ?? ResEdit.Resource.VersionInfo.createEmpty();
  const language = version.getAllLanguagesForStringValues()[0] ?? {
    lang: 1033,
    codepage: 1200,
  };
  version.setStringValues(language, {
    ProductVersion: appVersion,
    FileVersion: appVersion,
    CompanyName: 'Ordin',
    ProductName: 'Ordin',
    FileDescription: 'Ordin desktop workspace',
    InternalName: 'Ordin',
    OriginalFilename: 'Ordin.exe',
    LegalCopyright: '',
  });
  version.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  await writeFile(executable, Buffer.from(exe.generate()));
}
