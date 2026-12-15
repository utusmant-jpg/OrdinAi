import type { Place } from './location-records';

// Simple local equirectangular plot. Coordinates are the source observations,
// never interpolated positions. Choose the smallest longitude interval so an
// observation near the dateline does not stretch a local view across the world.
const metres = (6371008.8 * Math.PI) / 180;
const wrapped = (deg: number) => ((deg + 540) % 360) - 180;
export function extent(points: Place[]) {
  let south = 90,
    north = -90;
  const lons = points
    .map(p => {
      north = Math.max(north, p.lat);
      south = Math.min(south, p.lat);
      return p.lon;
    })
    .sort((a, b) => a - b);
  let gap = 360 + lons[0] - lons[lons.length - 1],
    start = lons[0];
  for (let i = 1; i < lons.length; i++) {
    const d = lons[i] - lons[i - 1];
    if (d > gap) {
      gap = d;
      start = lons[i];
    }
  }
  const lat = (south + north) / 2;
  const lon = wrapped(start + (360 - gap) / 2);
  const local = north - south <= 2 && 360 - gap <= 4 && Math.abs(lat) < 80;
  const degX = metres * Math.max(0.001, Math.cos((lat * Math.PI) / 180));
  const xy = points.map(p => ({
    x: wrapped(p.lon - lon) * degX,
    y: (lat - p.lat) * metres,
    r: local ? (p.radius ?? 0) : 0,
  }));
  let width = 125,
    height = 65;
  for (const p of xy) {
    if (p.r > 200000) p.r = 0;
    width = Math.max(width, Math.abs(p.x) + p.r);
    height = Math.max(height, Math.abs(p.y) + p.r);
  }
  return {
    lat,
    lon,
    xy,
    degX,
    local,
    scale: Math.min(310 / width, 126 / height),
  };
}

export function plot(
  bounds: ReturnType<typeof extent>,
  zoom: number,
  index: number
) {
  const { lat, lon, xy, degX, scale, local } = bounds;
  const focus = xy[index],
    ox = zoom > 1 ? focus.x : 0,
    oy = zoom > 1 ? focus.y : 0;
  const factor = scale * zoom;
  const centerX = wrapped(lon + ox / degX);
  const centerY = lat - oy / metres;
  const grid = 10 ** Math.floor(Math.log10(135 / factor));
  const bar = grid * (grid * factor < 24 ? 5 : grid * factor < 57 ? 2 : 1);
  // One representative per display cell. All observations remain accessible
  // through the timeline and the selected record always takes precedence.
  const visible = new Map<
    string,
    { x: number; y: number; r: number; i: number; n: number }
  >();
  for (let i = 0; i < xy.length; i++) {
    const pt = xy[i],
      x = 390 + (pt.x - ox) * factor,
      y = 183 + (pt.y - oy) * factor;
    if (x < 10 || x > 770 || y < 10 || y > 356) continue;
    const key = Math.round(x / 27) + ',' + Math.round(y / 27);
    const previous = visible.get(key);
    if (previous && i !== index) previous.n++;
    else
      visible.set(key, {
        x,
        y,
        r: pt.r * factor,
        i,
        n: (previous?.n ?? 0) + 1,
      });
  }
  return {
    points: Array.from(visible.values()).sort(
      (a, b) => Number(a.i === index) - Number(b.i === index)
    ),
    bar: local
      ? {
          width: bar * factor,
          label: bar >= 1000 ? bar / 1000 + ' km' : bar + ' m',
        }
      : undefined,
    meridians: Array.from({ length: 7 }, (_, i) => ({
      x: 90 + 100 * i,
      degree: wrapped(centerX + (100 * (i - 3)) / factor / degX),
    })),
    parallels: Array.from({ length: 5 }, (_, i) => ({
      y: 53 + 65 * i,
      degree: centerY - (65 * (i - 2)) / factor / metres,
    })).filter(v => Math.abs(v.degree) <= 90),
  };
}

// Great-circle separation of the supplied coordinates. This calculation says
// nothing about the route or identity of a person travelling between them.
export function comparePlaces(a: Place, b: Place) {
  const rad = Math.PI / 180;
  const halfChordSquared =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  const distance =
    2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(halfChordSquared)));
  const time =
    a.instant !== undefined && b.instant !== undefined
      ? Math.abs(a.instant - b.instant) / 1000
      : undefined;
  const elapsed =
    time === undefined
      ? undefined
      : [
          Math.floor(time / 3600),
          Math.floor(time / 60) % 60,
          Math.floor(time % 60),
        ]
          .map(n => String(n).padStart(2, '0'))
          .join(':');
  return { distance, elapsed };
}
