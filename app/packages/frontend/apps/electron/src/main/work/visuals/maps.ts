import { visualText } from './assets';
import type { VisualInput } from './theme';
import { arr, cite, esc, num, page, PALETTE as P, rich, str } from './theme';
import type { BuiltVisual, PlaceSet, Template, VisualContext } from './types';

/**
 * Real maps: vector tiles of the area (OpenFreeMap's "positron" style, a quiet
 * grey base) drawn by MapLibre inside the sandboxed picture window, with the
 * route or places in Ordin's colours, optional 3D tilt with buildings, and a
 * legend card. Only places that the route or locate tools found are drawn;
 * the model can't place a point on the map itself.
 */
export const MAP_HOSTS = ['tiles.openfreemap.org'];
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const CREDIT = '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors';
const W = 1196;
const H = 680;
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

export class VisualDataError extends Error {}

export function metersBetween(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
) {
  const r = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** US-style distances: feet below a tenth of a mile, then miles. */
export function formatDistance(meters: number, unit?: 'ft') {
  const miles = meters / 1609.344;
  if (miles < 0.1 || (unit === 'ft' && miles < 2))
    return (
      (Math.round((meters * 3.28084) / 10) * 10).toLocaleString('en-US') + ' ft'
    );
  return (miles < 10 ? miles.toFixed(1) : Math.round(miles).toString()) + ' mi';
}
export function formatDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return minutes + ' min';
  return (
    Math.floor(minutes / 60) +
    ' h ' +
    (minutes % 60 ? (minutes % 60) + ' min' : '').trim()
  );
}

/** A circle as a polygon, for radius maps. */
function circle(center: { lat: number; lon: number }, meters: number) {
  const points: [number, number][] = [];
  const dLat = meters / 111320;
  const dLon = meters / (111320 * Math.cos((center.lat * Math.PI) / 180));
  for (let i = 0; i <= 128; i++) {
    const a = (i / 128) * 2 * Math.PI;
    points.push([
      center.lon + dLon * Math.cos(a),
      center.lat + dLat * Math.sin(a),
    ]);
  }
  return points;
}

/** A short name for a place: the label given, else the first parts of the address. */
function shortName(given: unknown, place: { query: string; label: string }) {
  // A name is a label, not a fact: markers are cited beside it instead.
  const name = str(given, 80)
    .replace(/\[\s*S\d[^\]]{0,40}\]/g, '')
    .trim()
    .slice(0, 60);
  if (name) return name;
  if (place.query.length <= 44) return place.query;
  return place.label.split(',').slice(0, 2).join(',').trim().slice(0, 60);
}

type Pin = {
  lon: number;
  lat: number;
  tag: string;
  name: string;
  tone: 'accent' | 'ink' | 'muted';
};

function mapPage(
  input: VisualInput,
  opts: {
    pins: Pin[];
    line?: [number, number][];
    ring?: [number, number][];
    fit: [number, number][];
    tilt: boolean;
    legend: string;
  }
): BuiltVisual {
  const body = `<div class="mp-wrap"><div id="map"></div><div class="mp-legend ov-card">${opts.legend}</div><div class="mp-credit">${esc(CREDIT)}</div></div>`;
  const css = `${visualText('maplibreCss')}
.mp-wrap{position:relative;width:${W}px;height:${H}px;border-radius:18px;overflow:hidden;border:1px solid ${P.line};background:#eef0f1}
#map{position:absolute;inset:0}
.mp-legend{position:absolute;left:20px;top:20px;width:360px;padding:20px 22px;box-shadow:0 10px 30px rgba(24,24,27,.12),0 1px 3px rgba(24,24,27,.08);z-index:3}
.mp-big{font-size:34px;font-weight:650;letter-spacing:-.02em;line-height:1.1;margin:6px 0 2px}
.mp-around{font-size:14px;color:${P.muted};margin-top:2px}
.mp-big small{font-size:18px;font-weight:550;color:${P.muted};letter-spacing:0}
.mp-stops{margin:14px 0 0;padding:0;list-style:none;border-top:1px solid ${P.line}}
.mp-stops li{display:flex;gap:11px;align-items:flex-start;padding:10px 0;border-bottom:1px solid ${P.line};font-size:14px;line-height:1.35}
.mp-stops li:last-child{border-bottom:0}
.mp-stops .mp-tag{flex:none;margin-top:1px}
.mp-stops b{display:block;font-weight:600}
.mp-stops span.ov-muted{font-size:12.5px}
.mp-dist{margin-left:auto;flex:none;font-weight:600;font-size:13.5px;color:${P.ink2};padding-left:8px}
.mp-note{margin-top:12px;font-size:12px;line-height:1.45;color:${P.muted}}
.mp-tag{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;font-size:12px;font-weight:700;color:#fff;background:${P.ink};box-shadow:0 0 0 3px #fff}
.mp-tag.accent{background:${P.accent}}
.mp-tag.muted{background:#71717a}
.mp-pin{display:flex;align-items:center;gap:7px;transform:translateY(-2px)}
.mp-pin.flip{flex-direction:row-reverse}
.mp-pin .mp-tag{width:30px;height:30px;font-size:13.5px;box-shadow:0 0 0 3px #fff,0 4px 12px rgba(0,0,0,.25)}
.mp-pin .mp-name{background:#fff;border-radius:999px;padding:4px 11px;font-size:13px;font-weight:600;color:${P.ink};box-shadow:0 2px 8px rgba(0,0,0,.14);white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis}
.mp-credit{position:absolute;right:10px;bottom:8px;font-size:10.5px;color:#6b7280;background:rgba(255,255,255,.82);padding:2px 7px;border-radius:6px;z-index:3}
.maplibregl-ctrl-attrib{display:none!important}`;
  const legendWidth = 400;
  const script = `<script>window.__ordinReady=false;window.__ordinFailed=false;</script><script>${visualText('maplibreJs')}</script>`;
  const run = `<script>
(function(){
const pins=${json(opts.pins)},line=${json(opts.line ?? null)},ring=${json(opts.ring ?? null)},fit=${json(opts.fit)},tilt=${opts.tilt};
function done(failed){if(window.__ordinReady)return;window.__ordinFailed=!!failed;window.__ordinReady=true;}
const lons=fit.map(p=>p[0]),lats=fit.map(p=>p[1]);
const bounds=[[Math.min(...lons),Math.min(...lats)],[Math.max(...lons),Math.max(...lats)]];
let map;
try{
map=new maplibregl.Map({container:'map',style:'${STYLE_URL}',bounds,fitBoundsOptions:{padding:{top:90,bottom:90,left:${legendWidth + 40},right:90},maxZoom:16.5},interactive:false,attributionControl:false,preserveDrawingBuffer:true,fadeDuration:0,pixelRatio:2});
}catch(e){done(true);return}
const failTimer=setTimeout(()=>done(true),20000);
map.on('load',()=>{
  clearTimeout(failTimer);
  try{
  const layers=map.getStyle().layers||[];
  const firstSymbol=(layers.find(l=>l.type==='symbol')||{}).id;
  if(tilt){
    map.addLayer({id:'ov-buildings',type:'fill-extrusion',source:'openmaptiles','source-layer':'building',minzoom:14,paint:{'fill-extrusion-color':'#dcdad4','fill-extrusion-height':['to-number',['coalesce',['get','render_height'],8],8],'fill-extrusion-base':['to-number',['coalesce',['get','render_min_height'],0],0],'fill-extrusion-opacity':0.85}},firstSymbol);
    const z=map.getZoom();map.jumpTo({pitch:52,bearing:-18,zoom:z-0.35});
  }
  if(ring){
    map.addSource('ov-ring',{type:'geojson',data:{type:'Feature',geometry:{type:'Polygon',coordinates:[ring]}}});
    map.addLayer({id:'ov-ring-fill',type:'fill',source:'ov-ring',paint:{'fill-color':'${P.accent}','fill-opacity':0.08}});
    map.addLayer({id:'ov-ring-line',type:'line',source:'ov-ring',paint:{'line-color':'${P.accent}','line-width':2.5,'line-dasharray':[3,2]}});
  }
  if(line){
    map.addSource('ov-line',{type:'geojson',data:{type:'Feature',geometry:{type:'LineString',coordinates:line}}});
    map.addLayer({id:'ov-line-casing',type:'line',source:'ov-line',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#ffffff','line-width':11}});
    map.addLayer({id:'ov-line',type:'line',source:'ov-line',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'${P.accent}','line-width':5.5}});
  }
  for(const p of pins){
    // A label that would run off the right edge goes on the pin's left.
    const flip=map.project([p.lon,p.lat]).x>${W}-300;
    const el=document.createElement('div');el.className='mp-pin'+(flip?' flip':'');
    el.innerHTML='<span class="mp-tag '+p.tone+'"></span><span class="mp-name"></span>';
    el.firstChild.textContent=p.tag;el.lastChild.textContent=p.name;
    new maplibregl.Marker({element:el,anchor:flip?'right':'left',offset:[flip?15:-15,0]}).setLngLat([p.lon,p.lat]).addTo(map);
  }
  }catch(e){done(true);return}
  map.once('idle',()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(false))));
  setTimeout(()=>done(!map.loaded()),25000);
});
map.on('error',e=>{if(!map.loaded()&&e&&e.error&&/style/i.test(String(e.error.message)))done(true)});
})();
</script>`;
  return {
    width: W + 104,
    allowHosts: MAP_HOSTS,
    waitReady: true,
    html: page(input, body + run, css, script),
  };
}

function checkCoordinates(places: PlaceSet['places']) {
  if (
    places.some(
      p =>
        !Number.isFinite(p.lat) ||
        !Number.isFinite(p.lon) ||
        Math.abs(p.lat) > 90 ||
        Math.abs(p.lon) > 180
    )
  )
    throw new VisualDataError(
      'Omit places without verified coordinates and run the lookup again.'
    );
}
function needRoute(data: Record<string, unknown>, ctx: VisualContext) {
  const id = str(data.route, 80);
  const found = id ? ctx.route(id) : undefined;
  if (!found)
    throw new VisualDataError(
      'route_map needs "route": the routeId from the route tool. Call route first.'
    );
  checkCoordinates(found.places);
  return found;
}
function needPlaces(
  data: Record<string, unknown>,
  ctx: VisualContext,
  template: string
) {
  const id = str(data.places, 80);
  const found = id ? ctx.places(id) : undefined;
  if (!found || !found.places.length)
    throw new VisualDataError(
      template +
        ' needs "places": the placesId from the locate tool. Call locate first.'
    );
  checkCoordinates(found.places);
  return found;
}
const LETTERS = 'ABCDEFGH';

export const routeMap: Template = {
  name: 'route_map',
  summary:
    'A real street map of a driving or walking route between places, with distance and time. Needs a routeId from the route tool.',
  data: '{route:"<routeId>", labels?:["County jail","Traffic stop"], tilt?:true (3D view with buildings, for short routes), cite?}',
  build(input, data, ctx) {
    const route = needRoute(data, ctx);
    const labels = arr<string>(data.labels, 8);
    const pins: Pin[] = route.places.map((p, i) => ({
      lon: p.lon,
      lat: p.lat,
      tag: LETTERS[i] ?? String(i + 1),
      name: shortName(labels[i], p),
      tone: i === route.places.length - 1 ? 'accent' : 'ink',
    }));
    const stops = route.places
      .map((p, i) => {
        const leg = i > 0 ? route.legs[i - 1] : undefined;
        return `<li><span class="mp-tag ${pins[i].tone}">${pins[i].tag}</span><div><b>${esc(pins[i].name)}</b><span class="ov-muted">${esc(p.query)}</span></div>${leg ? `<span class="mp-dist">${formatDistance(leg.meters)}</span>` : ''}</li>`;
      })
      .join('');
    const legend = `<div class="ov-label">${route.service.includes('foot') ? 'Walking' : 'Driving'} route</div><div class="mp-big">${formatDistance(route.meters)} <small>· about ${formatDuration(route.seconds)}</small>${cite(data.cite)}</div><ul class="mp-stops">${stops}</ul><div class="mp-note">Estimated route from public map data, not the path actually taken. Time assumes normal traffic.</div>`;
    const shape =
      route.shape.length > 1
        ? route.shape
        : route.places.map(p => [p.lon, p.lat] as [number, number]);
    return mapPage(input, {
      pins,
      line: shape,
      fit: [
        ...shape,
        ...route.places.map(p => [p.lon, p.lat] as [number, number]),
      ],
      tilt: data.tilt === true,
      legend,
    });
  },
};

function placeRows(set: PlaceSet, labels: string[], from: number | undefined) {
  const origin = from !== undefined ? set.places[from] : undefined;
  return set.places.map((p, i) => ({
    place: p,
    name: shortName(labels[i], p),
    tag: String(i + 1),
    meters: origin && i !== from ? metersBetween(origin, p) : undefined,
  }));
}

export const placesMap: Template = {
  name: 'places_map',
  summary:
    'A real street map with numbered places (addresses, scenes, homes, cameras), and straight-line distances from one of them. Needs a placesId from the locate tool.',
  data: '{places:"<placesId>", labels?:["Client home","Scene"], from?:1 (number of the place to measure from; default 1), tilt?:true, cite?}',
  build(input, data, ctx) {
    const set = needPlaces(data, ctx, 'places_map');
    const labels = arr<string>(data.labels, 20);
    const fromNumber = num(data.from);
    if (
      data.from != null &&
      (!fromNumber ||
        !Number.isInteger(fromNumber) ||
        fromNumber < 1 ||
        fromNumber > set.places.length)
    )
      throw new VisualDataError(
        'Choose an existing place number to measure from.'
      );
    // Without a choice, distances are measured from the first place.
    const from =
      fromNumber && fromNumber >= 1 && fromNumber <= set.places.length
        ? fromNumber - 1
        : set.places.length > 1
          ? 0
          : undefined;
    const rows = placeRows(set, labels, from);
    const pins: Pin[] = rows.map((r, i) => ({
      lon: r.place.lon,
      lat: r.place.lat,
      tag: r.tag,
      name: r.name,
      tone: i === from ? 'accent' : 'ink',
    }));
    const list = rows
      .map(
        (r, i) =>
          `<li><span class="mp-tag ${pins[i].tone}">${r.tag}</span><div><b>${esc(r.name)}${cite(r.place.cite)}</b><span class="ov-muted">${r.place.note && r.place.note.toLowerCase() !== r.name.toLowerCase() ? rich(r.place.note, 120) : esc(r.place.query)}</span></div>${r.meters !== undefined ? `<span class="mp-dist">${formatDistance(r.meters)}</span>` : ''}</li>`
      )
      .join('');
    const legend = `<div class="ov-label">${rows.length} place${rows.length === 1 ? '' : 's'}${cite(data.cite)}</div><ul class="mp-stops">${list}</ul>${from !== undefined ? `<div class="mp-note">Straight-line distances from ${esc(rows[from].name)}, measured on the map.</div>` : ''}`;
    return mapPage(input, {
      pins,
      fit: rows.map(r => [r.place.lon, r.place.lat] as [number, number]),
      tilt: data.tilt === true,
      legend,
    });
  },
};

export const radiusMap: Template = {
  name: 'radius_map',
  summary:
    'A real street map with a circle of a given radius around one place (a school zone, a stay-away order, a cell sector) and whether each other place falls inside. Needs a placesId from the locate tool.',
  data: '{places:"<placesId>", center:1 (number of the centre place), feet?:1000 | meters?:300, zone_label?:"1,000-ft school zone", labels?:[...], cite?}',
  build(input, data, ctx) {
    const set = needPlaces(data, ctx, 'radius_map');
    const labels = arr<string>(data.labels, 20);
    const centerNumber = data.center == null ? 1 : num(data.center);
    if (
      !centerNumber ||
      !Number.isInteger(centerNumber) ||
      centerNumber < 1 ||
      centerNumber > set.places.length
    )
      throw new VisualDataError(
        'Choose an existing place number for the centre.'
      );
    const center = centerNumber - 1;
    if (data.meters != null && data.feet != null)
      throw new VisualDataError(
        'Give the radius in either metres or feet, not both.'
      );
    const feet = num(data.feet);
    const unit =
      num(data.meters) === undefined && feet !== undefined
        ? ('ft' as const)
        : undefined;
    const meters =
      num(data.meters) ??
      (feet !== undefined ? feet / 3.28084 : set.radiusMeters);
    if (!meters || meters <= 0 || meters > 100000)
      throw new VisualDataError(
        'radius_map needs "feet" or "meters" for the circle.'
      );
    const rows = placeRows(set, labels, center);
    const pins: Pin[] = rows.map((r, i) => ({
      lon: r.place.lon,
      lat: r.place.lat,
      tag: r.tag,
      name: r.name,
      tone:
        i === center
          ? 'accent'
          : r.meters !== undefined && r.meters <= meters
            ? 'ink'
            : 'muted',
    }));
    const ring = circle(set.places[center], meters);
    const zone =
      str(data.zone_label, 60) || formatDistance(meters, unit) + ' radius';
    const list = rows
      .map((r, i) => {
        const inside = r.meters !== undefined && r.meters <= meters;
        return `<li><span class="mp-tag ${pins[i].tone}">${r.tag}</span><div><b>${esc(r.name)}${cite(r.place.cite)}</b>${i === center ? '<span class="ov-muted">Centre of the circle</span>' : `<span class="ov-pill ${inside ? 'bad' : 'ok'}" style="margin-top:4px">${inside ? 'Inside' : 'Outside'}</span>`}</div>${r.meters !== undefined ? `<span class="mp-dist">${formatDistance(r.meters, unit)}</span>` : ''}</li>`;
      })
      .join('');
    const legend = `<div class="ov-label">${esc(zone)}</div><div class="mp-big">${formatDistance(meters, unit)}</div><div class="mp-around">around ${esc(rows[center].name)}${cite(data.cite)}</div><ul class="mp-stops">${list}</ul><div class="mp-note">Straight-line distances measured on public map data from the geocoded addresses. A survey measures from property lines and may differ.</div>`;
    return mapPage(input, {
      pins,
      ring,
      fit: [
        ...ring,
        ...rows.map(r => [r.place.lon, r.place.lat] as [number, number]),
      ],
      tilt: data.tilt === true,
      legend,
    });
  },
};
