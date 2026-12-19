import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const require = createRequire(import.meta.url);

function manifest(resolveFrom, name) {
  try {
    return resolveFrom.resolve(name + '/package.json');
  } catch {
    // Some packages only export their entry point.
    let dir = path.dirname(resolveFrom.resolve(name));
    const marker = path.join('node_modules', name);
    while (!dir.endsWith(path.sep + marker)) {
      const parent = path.dirname(dir);
      if (parent === dir) throw new Error('Cannot locate ' + name);
      dir = parent;
    }
    return path.join(dir, 'package.json');
  }
}

async function copyTree(resolveFrom, name, modules) {
  const file = manifest(resolveFrom, name);
  const target = path.join(modules, name);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.dirname(file), target, {
    recursive: true,
    filter: source =>
      !path
        .relative(path.dirname(file), source)
        .split(path.sep)
        .includes('node_modules'),
  });
  const meta = JSON.parse(await readFile(file, 'utf8'));
  for (const dependency of Object.keys(meta.dependencies ?? {}))
    await copyTree(
      createRequire(file),
      dependency,
      path.join(target, 'node_modules')
    );
}

/**
 * The native canvas binding for another platform is not installed by Yarn
 * on this computer; fetch the published package at the same version.
 */
async function stageForeignBinding(name, version, modules, cache) {
  const target = path.join(modules, name);
  await mkdir(cache, { recursive: true });
  const tarball = path.join(
    cache,
    name.replace(/[@/]/g, '_') + '-' + version + '.tgz'
  );
  if (!existsSync(tarball)) {
    const url =
      'https://registry.npmjs.org/' +
      name +
      '/-/' +
      name.split('/').pop() +
      '-' +
      version +
      '.tgz';
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not download ' + url);
    await writeFile(tarball, Buffer.from(await response.arrayBuffer()));
  }
  await mkdir(target, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', target, '--strip-components=1']);
}

/** The libraries and font Ordin's visuals are drawn with (work/visuals). */
async function stageVisualKit(output) {
  const folder = path.join(output, 'visual-kit');
  await mkdir(path.join(folder, 'licenses'), { recursive: true });
  // Node's own lookup, done by hand: some packages do not export package.json.
  const pkg = (name, from = fileURLToPath(import.meta.url)) => {
    for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', name);
      if (existsSync(path.join(candidate, 'package.json'))) return candidate;
      if (dir === path.dirname(dir)) throw new Error('Missing package ' + name);
    }
  };
  const maplibre = pkg('maplibre-gl');
  const plot = pkg('@observablehq/plot');
  const d3 = pkg('d3', path.join(plot, 'package.json'));
  const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
  await Promise.all([
    cp(path.join(maplibre, 'dist/maplibre-gl.js'), path.join(folder, 'maplibre-gl.js')),
    cp(path.join(maplibre, 'dist/maplibre-gl.css'), path.join(folder, 'maplibre-gl.css')),
    cp(path.join(maplibre, 'LICENSE.txt'), path.join(folder, 'licenses/maplibre-gl.txt')),
    cp(path.join(plot, 'dist/plot.umd.min.js'), path.join(folder, 'plot.umd.min.js')),
    cp(path.join(plot, 'LICENSE'), path.join(folder, 'licenses/observablehq-plot.txt')),
    cp(path.join(d3, 'dist/d3.min.js'), path.join(folder, 'd3.min.js')),
    cp(path.join(d3, 'LICENSE'), path.join(folder, 'licenses/d3.txt')),
    cp(
      path.join(repo, 'packages/frontend/component/src/fonts/geist/Geist-latin-VariableFont_wght.woff2'),
      path.join(folder, 'Geist.woff2')
    ),
  ]);
}

export async function stageDocumentTools(
  output,
  targetPlatform = process.platform,
  targetArch = process.arch,
  cache = path.join(path.dirname(output), 'ordin-build-cache')
) {
  const modules = path.join(output, 'node_modules');
  await mkdir(modules, { recursive: true });
  const platform =
    targetPlatform === 'win32'
      ? 'msvc'
      : targetPlatform === 'linux'
        ? 'gnu'
        : null;
  const canvasBinding =
    '@napi-rs/canvas-' +
    targetPlatform +
    '-' +
    targetArch +
    (platform ? '-' + platform : '');
  const canvas = manifest(require, '@napi-rs/canvas');
  const canvasVersion = JSON.parse(await readFile(canvas, 'utf8')).version;
  const native =
    targetPlatform === process.platform && targetArch === process.arch;
  await stageVisualKit(output);
  await Promise.all([
    copyTree(require, 'pdfjs-dist', modules),
    copyTree(require, 'pdf-lib', modules),
    copyTree(require, '@foliojs-fork/fontkit', modules),
    copyTree(require, '@napi-rs/canvas', modules),
    native
      ? copyTree(createRequire(canvas), canvasBinding, modules)
      : stageForeignBinding(canvasBinding, canvasVersion, modules, cache),
    // Required for redaction safety and checking highlight coordinates only.
    copyTree(require, 'tesseract.js', modules),
    copyTree(require, '@tesseract.js-data/eng', modules),
    copyTree(require, 'image-size', modules),
    build({
      entryPoints: ['pdf-process', 'pdf-worker'].map(entry =>
        fileURLToPath(
          new URL('../src/main/discovery/' + entry + '.ts', import.meta.url)
        )
      ),
      outdir: output,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      packages: 'external',
    }),
  ]);
}
