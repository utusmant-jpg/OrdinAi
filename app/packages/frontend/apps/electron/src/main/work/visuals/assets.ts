import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { documentToolPath } from '../../discovery/run-pdf-worker';

/**
 * The libraries and font Ordin's visuals are drawn with. A build stages them
 * in document-tools/visual-kit; in development and tests they are read from
 * the installed packages. Each is read once.
 */
const STAGED: Record<VisualAsset, string> = {
  maplibreJs: 'maplibre-gl.js',
  maplibreCss: 'maplibre-gl.css',
  plotJs: 'plot.umd.min.js',
  d3Js: 'd3.min.js',
  geist: 'Geist.woff2',
};
export type VisualAsset =
  | 'maplibreJs'
  | 'maplibreCss'
  | 'plotJs'
  | 'd3Js'
  | 'geist';

/** Node's package lookup, done by hand: some packages do not export package.json. */
function packageDir(name: string, start = __dirname) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === path.dirname(dir)) return undefined;
  }
}

function installed(asset: VisualAsset) {
  const from = (pkg: string, file: string, base?: string) => {
    const dir = packageDir(pkg, base);
    return dir ? path.join(dir, file) : undefined;
  };
  switch (asset) {
    case 'maplibreJs':
      return from('maplibre-gl', 'dist/maplibre-gl.js');
    case 'maplibreCss':
      return from('maplibre-gl', 'dist/maplibre-gl.css');
    case 'plotJs':
      return from('@observablehq/plot', 'dist/plot.umd.min.js');
    case 'd3Js': {
      const plot = packageDir('@observablehq/plot');
      return (
        (plot && from('d3', 'dist/d3.min.js', plot)) ??
        from('d3', 'dist/d3.min.js')
      );
    }
    case 'geist': {
      // The repository keeps the font with the component package.
      for (
        let dir = __dirname;
        dir !== path.dirname(dir);
        dir = path.dirname(dir)
      ) {
        const file = path.join(
          dir,
          'packages/frontend/component/src/fonts/geist/Geist-latin-VariableFont_wght.woff2'
        );
        if (existsSync(file)) return file;
      }
      return undefined;
    }
  }
}

const cache = new Map<VisualAsset, Buffer>();
export function visualAsset(asset: VisualAsset): Buffer {
  const known = cache.get(asset);
  if (known) return known;
  const staged = documentToolPath(path.join('visual-kit', STAGED[asset]));
  const file = existsSync(staged) ? staged : installed(asset);
  if (!file || !existsSync(file))
    throw new Error(
      'A drawing library is missing from this installation: ' + asset
    );
  const bytes = readFileSync(file);
  cache.set(asset, bytes);
  return bytes;
}
export const visualText = (asset: VisualAsset) =>
  visualAsset(asset).toString('utf8');

/** Where the build copies each asset from, for stage-document-tools. */
export const VISUAL_ASSET_FILES = STAGED;
