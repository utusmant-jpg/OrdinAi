import type { RouteResult } from '../../shared/ordin-work';
import { renderDrawing } from './render';

/**
 * A clean map picture of a route: the area's OpenStreetMap tiles in quiet
 * grey, the route in Ordin red, the start and end marked A and B. The tiles
 * are fetched only after counsel allowed the route lookup, and only for the
 * area the route covers. OpenStreetMap's licence asks for its credit on the
 * map; it is shown small in a corner.
 */
export const MAP_WIDTH = 1200;
export const MAP_HEIGHT = 700;
const TILE = 128; // tiles one zoom level deeper, drawn at half size, stay sharp at 2x
const PAD = 110;
const LEGEND_WIDTH = 400;
const MAX_TILES = 140;
const ATTRIBUTION = '© OpenStreetMap contributors';
const USER_AGENT = 'Ordin-desktop/0.27 (open-source legal workspace)';
type Transport = typeof fetch;

/** Web Mercator pixels at a zoom level, with the standard 256-pixel tiles. */
export function project(lon: number, lat: number, zoom: number) {
  const scale = 256 * 2 ** zoom;
  const sin = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return {
    x: ((lon + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

/** The deepest zoom at which every point fits inside the padded picture. */
export function fitZoom(
  points: [number, number][],
  width = MAP_WIDTH,
  height = MAP_HEIGHT
) {
  for (let zoom = 17; zoom >= 1; zoom--) {
    const p = points.map(([lon, lat]) => project(lon, lat, zoom));
    const w = Math.max(...p.map(q => q.x)) - Math.min(...p.map(q => q.x));
    const h = Math.max(...p.map(q => q.y)) - Math.min(...p.map(q => q.y));
    if (w <= width - LEGEND_WIDTH - 2 * PAD && h <= height - 2 * PAD)
      return zoom;
  }
  return 1;
}

function escape(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function tile(transport: Transport, z: number, x: number, y: number) {
  const max = 2 ** z;
  const url =
    'https://tile.openstreetmap.org/' +
    z +
    '/' +
    (((x % max) + max) % max) +
    '/' +
    y +
    '.png';
  try {
    const response = await transport(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    if (!response.ok) return undefined;
    return (
      'data:image/png;base64,' +
      Buffer.from(await response.arrayBuffer()).toString('base64')
    );
  } catch {
    return undefined;
  }
}

export async function routeMap(route: RouteResult, transport: Transport) {
  const points: [number, number][] = [
    ...route.shape,
    ...route.places.map(place => [place.lon, place.lat] as [number, number]),
  ];
  if (points.length < 2) throw new Error('Nothing to map.');
  // The tiles are one level deeper than the fit, drawn at half size.
  const fit = Math.min(18, fitZoom(points));
  const zoom = fit;
  const tileZoom = zoom + 1;
  const projected = points.map(([lon, lat]) => project(lon, lat, zoom));
  const cx =
    (Math.max(...projected.map(p => p.x)) +
      Math.min(...projected.map(p => p.x))) /
    2;
  const cy =
    (Math.max(...projected.map(p => p.y)) +
      Math.min(...projected.map(p => p.y))) /
    2;
  // The route sits in the part of the picture right of the legend.
  const left = cx - (LEGEND_WIDTH + (MAP_WIDTH - LEGEND_WIDTH) / 2);
  const top = cy - MAP_HEIGHT / 2;
  // In tile-zoom pixels every tile is 256 wide; on the picture it is TILE.
  const scale = 2;
  const firstX = Math.floor((left * scale) / 256);
  const firstY = Math.floor((top * scale) / 256);
  const lastX = Math.floor(((left + MAP_WIDTH) * scale) / 256);
  const lastY = Math.floor(((top + MAP_HEIGHT) * scale) / 256);
  const wanted: { x: number; y: number }[] = [];
  for (
    let y = Math.max(0, firstY);
    y <= Math.min(2 ** tileZoom - 1, lastY);
    y++
  )
    for (let x = firstX; x <= lastX; x++) wanted.push({ x, y });
  if (wanted.length > MAX_TILES)
    throw new Error('The area is too large to map.');
  const images: (string | undefined)[] = Array.from(
    { length: wanted.length },
    () => undefined
  );
  for (let start = 0; start < wanted.length; start += 4)
    await Promise.all(
      wanted.slice(start, start + 4).map(async (t, i) => {
        images[start + i] = await tile(transport, tileZoom, t.x, t.y);
      })
    );
  if (!images.some(Boolean))
    throw new Error('No map tiles could be downloaded.');
  const tiles = wanted
    .map((t, i) =>
      images[i]
        ? `<img src="${images[i]}" style="position:absolute;left:${(t.x * 256) / scale - left}px;top:${(t.y * 256) / scale - top}px;width:${TILE}px;height:${TILE}px">`
        : ''
    )
    .join('');
  const at = (lon: number, lat: number) => {
    const p = project(lon, lat, zoom);
    return { x: p.x - left, y: p.y - top };
  };
  const line = route.shape
    .map(([lon, lat]) => at(lon, lat))
    .map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1))
    .join(' ');
  const markers = route.places
    .map((place, index) => {
      const p = at(place.lon, place.lat);
      const letter = String.fromCharCode(65 + index);
      const last = index === route.places.length - 1;
      return `<div style="position:absolute;left:${p.x - 17}px;top:${p.y - 17}px;width:34px;height:34px;border-radius:50%;background:${last ? '#C8102E' : '#1d1d1b'};color:#fff;font:700 17px/34px Arial,sans-serif;text-align:center;border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35)">${letter}</div>`;
    })
    .join('');
  const miles = (route.meters / 1609.344).toFixed(1);
  const minutes = Math.max(1, Math.round(route.seconds / 60));
  const legend = `
    <div style="position:absolute;left:28px;top:28px;width:${LEGEND_WIDTH - 56}px;padding:22px 24px;border-radius:12px;background:rgba(255,255,255,.97);box-shadow:0 4px 18px rgba(0,0,0,.18);font-family:Arial,sans-serif;color:#1d1d1b">
      <div style="font:700 12px/16px Arial,sans-serif;letter-spacing:.12em;color:#C8102E">ROUTE</div>
      <div style="margin:6px 0 16px;font:700 34px/40px Arial,sans-serif">${miles} mi <span style="font-weight:400;color:#555">· ${minutes} min</span></div>
      ${route.places
        .map((place, index) => {
          const last = index === route.places.length - 1;
          return `<div style="display:flex;gap:12px;align-items:flex-start;margin-top:12px">
            <div style="flex:none;width:26px;height:26px;border-radius:50%;background:${last ? '#C8102E' : '#1d1d1b'};color:#fff;font:700 14px/26px Arial,sans-serif;text-align:center">${String.fromCharCode(65 + index)}</div>
            <div style="font:15px/21px Arial,sans-serif">${escape(place.query)}</div></div>`;
        })
        .join('')}
      <div style="margin-top:16px;padding-top:12px;border-top:1px solid #e4e2dd;font:12px/17px Arial,sans-serif;color:#666">Estimated ${route.legs.length > 1 ? 'route' : 'driving route'} from public map data. Not the route actually taken.</div>
    </div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">
    <div style="position:relative;width:${MAP_WIDTH}px;height:${MAP_HEIGHT}px;overflow:hidden;background:#eceae5">
      <div style="position:absolute;inset:0;filter:grayscale(1) contrast(.92) brightness(1.06)">${tiles}</div>
      <svg width="${MAP_WIDTH}" height="${MAP_HEIGHT}" style="position:absolute;inset:0">
        <polyline points="${line}" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
        <polyline points="${line}" fill="none" stroke="#C8102E" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      ${markers}
      ${legend}
      <div style="position:absolute;right:0;bottom:0;padding:3px 8px;background:rgba(255,255,255,.85);color:#555;font:11px Arial,sans-serif">${ATTRIBUTION}</div>
    </div></body></html>`;
  const rendered = await renderDrawing(html, MAP_WIDTH, MAP_HEIGHT);
  return {
    png: rendered.png,
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    attribution: ATTRIBUTION,
  };
}
