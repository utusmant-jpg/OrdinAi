import type {
  LocateRequest,
  PlaceSet,
  RouteRequest,
  RouteResult,
} from '../../shared/ordin-work';

/**
 * Distance and travel time between places, from OpenStreetMap services:
 * Nominatim finds each place, and the FOSSGIS routing service (OSRM) gives
 * the route. Only the place text counsel approved is sent; nothing else from
 * the matter leaves the computer.
 */
export const PLACE_SERVICE =
  'OpenStreetMap (nominatim.openstreetmap.org, routing.openstreetmap.de)';
const USER_AGENT = 'Ordin-desktop/0.27 (open-source legal workspace)';
type Transport = typeof fetch;

export class PlaceError extends Error {}

async function getJson(
  transport: Transport,
  url: string,
  signal?: AbortSignal
) {
  let response: Response;
  try {
    response = await transport(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(20000)])
        : AbortSignal.timeout(20000),
      redirect: 'error',
    });
  } catch {
    throw new PlaceError(
      'The map service could not be reached. Check the connection.'
    );
  }
  if (!response.ok)
    throw new PlaceError(
      'The map service refused the request (' + response.status + ').'
    );
  return (await response.json()) as unknown;
}

/** Shortens a route to at most `limit` points, keeping its ends. */
export function simplify(points: [number, number][], limit = 400) {
  if (points.length <= limit) return points;
  const step = (points.length - 1) / (limit - 1);
  const out: [number, number][] = [];
  for (let i = 0; i < limit; i++) out.push(points[Math.round(i * step)]);
  return out;
}

export function checkRoute(request: RouteRequest) {
  if (
    !Array.isArray(request.places) ||
    request.places.length < 2 ||
    request.places.length > 8
  )
    throw new PlaceError('Give between two and eight places.');
  const places = request.places.map(place => {
    const query =
      typeof place?.query === 'string'
        ? place.query.trim().replace(/\s+/g, ' ')
        : '';
    if (!query || query.length > 200)
      throw new PlaceError('Each place needs an address or a name.');
    return { query };
  });
  const mode = request.mode === 'walking' ? 'walking' : 'driving';
  return { places, mode } as const;
}

/** Finds each place with Nominatim, at most one request a second as it asks. */
async function geocode(
  queries: string[],
  transport: Transport,
  signal?: AbortSignal
) {
  const found: RouteResult['places'] = [];
  for (const query of queries) {
    if (found.length) await new Promise(resolve => setTimeout(resolve, 1100));
    const url =
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' +
      encodeURIComponent(query);
    const results = await getJson(transport, url, signal);
    const first = Array.isArray(results)
      ? (results[0] as Record<string, unknown> | undefined)
      : undefined;
    const lat = Number(first?.lat);
    const lon = Number(first?.lon);
    if (!first || !Number.isFinite(lat) || !Number.isFinite(lon))
      throw new PlaceError(
        'No place was found for "' + query + '". Give a fuller address.'
      );
    found.push({
      query,
      label:
        typeof first.display_name === 'string'
          ? first.display_name.slice(0, 200)
          : query,
      lat,
      lon,
    });
  }
  return found;
}

export function checkLocate(request: LocateRequest) {
  if (
    !Array.isArray(request.places) ||
    request.places.length < 1 ||
    request.places.length > 12
  )
    throw new PlaceError('Give between one and twelve places.');
  return request.places.map(place => {
    const query =
      typeof place?.query === 'string'
        ? place.query.trim().replace(/\s+/g, ' ')
        : '';
    if (!query || query.length > 200)
      throw new PlaceError('Each place needs an address or a name.');
    const note =
      typeof place.note === 'string'
        ? place.note.trim().slice(0, 200)
        : undefined;
    const cite =
      typeof place.cite === 'string'
        ? place.cite.trim().slice(0, 40)
        : undefined;
    return { query, note: note || undefined, cite: cite || undefined };
  });
}

/** Where each place is, for a places or radius map. */
export async function locate(
  request: LocateRequest,
  transport: Transport,
  signal?: AbortSignal
): Promise<PlaceSet> {
  const asked = checkLocate(request);
  const found = await geocode(
    asked.map(p => p.query),
    transport,
    signal
  );
  return {
    places: found.map((p, i) => ({
      ...p,
      note: asked[i].note,
      cite: asked[i].cite,
    })),
  };
}

export async function route(
  request: RouteRequest,
  transport: Transport,
  signal?: AbortSignal
): Promise<RouteResult> {
  const { places, mode } = checkRoute(request);
  const found = await geocode(
    places.map(p => p.query),
    transport,
    signal
  );
  const profile =
    mode === 'walking'
      ? 'routed-foot/route/v1/foot'
      : 'routed-car/route/v1/driving';
  const coordinates = found
    .map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6))
    .join(';');
  const data = (await getJson(
    transport,
    'https://routing.openstreetmap.de/' +
      profile +
      '/' +
      coordinates +
      '?overview=full&geometries=geojson&steps=false',
    signal
  )) as Record<string, unknown>;
  const best = Array.isArray(data.routes)
    ? (data.routes[0] as Record<string, unknown>)
    : undefined;
  if (data.code !== 'Ok' || !best)
    throw new PlaceError('No route was found between those places.');
  const legs = Array.isArray(best.legs)
    ? (best.legs as Record<string, unknown>[])
    : [];
  const geometry = (best.geometry as { coordinates?: unknown })?.coordinates;
  return {
    places: found,
    legs: legs.map((leg, index) => ({
      from: index,
      to: index + 1,
      meters: Math.round(Number(leg.distance) || 0),
      seconds: Math.round(Number(leg.duration) || 0),
    })),
    meters: Math.round(Number(best.distance) || 0),
    seconds: Math.round(Number(best.duration) || 0),
    shape: simplify(
      Array.isArray(geometry)
        ? (geometry as unknown[]).filter(
            (p): p is [number, number] =>
              Array.isArray(p) &&
              p.length >= 2 &&
              p.every(n => typeof n === 'number')
          )
        : []
    ),
    service: PLACE_SERVICE,
  };
}
