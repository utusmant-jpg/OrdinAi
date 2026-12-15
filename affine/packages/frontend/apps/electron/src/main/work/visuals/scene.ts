import {
  arr,
  cite,
  esc,
  initials,
  num,
  page,
  PALETTE as P,
  rec,
  rich,
  roleColor,
  str,
} from './theme';
import type { Template } from './types';

const W = 1200;
const H = 640;
const X = (v: number) => (Math.max(0, Math.min(100, v)) / 100) * W;
const Y = (v: number) => (Math.max(0, Math.min(100, v)) / 100) * H;

function road(kind: string, names: string[]) {
  const asphalt = '#dcdad5';
  const edge = '#c9c6bf';
  const dash = `stroke="#fff" stroke-width="3" stroke-dasharray="26 22"`;
  const name = (text: string | undefined, x: number, y: number, rotate = 0) =>
    text
      ? `<text x="${x}" y="${y}" transform="rotate(${rotate} ${x} ${y})" class="sc-road">${esc(text)}</text>`
      : '';
  if (kind === 'intersection')
    return `<rect x="0" y="${H / 2 - 70}" width="${W}" height="140" fill="${asphalt}"/><rect x="${W / 2 - 70}" y="0" width="140" height="${H}" fill="${asphalt}"/>
<line x1="0" y1="${H / 2}" x2="${W / 2 - 80}" y2="${H / 2}" ${dash}/><line x1="${W / 2 + 80}" y1="${H / 2}" x2="${W}" y2="${H / 2}" ${dash}/>
<line x1="${W / 2}" y1="0" x2="${W / 2}" y2="${H / 2 - 80}" ${dash}/><line x1="${W / 2}" y1="${H / 2 + 80}" x2="${W / 2}" y2="${H}" ${dash}/>
${[0, 1, 2, 3].map(i => `<rect x="${W / 2 - 70 + (i % 2) * 120}" y="${H / 2 - 70 + Math.floor(i / 2) * 120}" width="20" height="20" fill="none"/>`).join('')}
<g stroke="#fff" stroke-width="6">${[0, 1, 2, 3, 4, 5].map(i => `<line x1="${W / 2 - 62 + i * 24}" y1="${H / 2 - 90}" x2="${W / 2 - 62 + i * 24}" y2="${H / 2 - 78}"/><line x1="${W / 2 - 62 + i * 24}" y1="${H / 2 + 78}" x2="${W / 2 - 62 + i * 24}" y2="${H / 2 + 90}"/>`).join('')}</g>
${name(names[0], 24, H / 2 - 84)}${name(names[1], W / 2 + 84, 30, 90)}`;
  if (kind === 'parking')
    return `<rect x="40" y="40" width="${W - 80}" height="${H - 80}" fill="${asphalt}" rx="10"/>${Array.from({ length: 14 }, (_, i) => `<line x1="${100 + i * 75}" y1="40" x2="${100 + i * 75}" y2="170" stroke="#fff" stroke-width="3"/><line x1="${100 + i * 75}" y1="${H - 170}" x2="${100 + i * 75}" y2="${H - 40}" stroke="#fff" stroke-width="3"/>`).join('')}${name(names[0], 56, 30)}`;
  if (kind === 'none') return '';
  return `<rect x="0" y="${H / 2 - 90}" width="${W}" height="180" fill="${asphalt}"/><line x1="0" y1="${H / 2 - 90}" x2="${W}" y2="${H / 2 - 90}" stroke="${edge}" stroke-width="4"/><line x1="0" y1="${H / 2 + 90}" x2="${W}" y2="${H / 2 + 90}" stroke="${edge}" stroke-width="4"/><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" ${dash}/>${name(names[0], 24, H / 2 - 104)}`;
}

function vehicle(police: boolean, color: string) {
  // Top view, facing east: body, windscreen and rear window, lights.
  const body = police ? '#18181b' : color;
  return `<g transform="scale(1.35)"><rect x="-42" y="-20" width="84" height="40" rx="11" fill="${body}"/><rect x="-42" y="-20" width="84" height="40" rx="11" fill="none" stroke="rgba(0,0,0,.18)" stroke-width="1"/><path d="M8,-15 h12 a5,5 0 0 1 5,5 v20 a5,5 0 0 1 -5,5 h-12z" fill="#dbe4ee"/><path d="M-30,-14 h9 v28 h-9 a3,3 0 0 1 -3,-3 v-22 a3,3 0 0 1 3,-3z" fill="#dbe4ee" opacity=".75"/><rect x="-16" y="-15" width="22" height="30" rx="3" fill="rgba(255,255,255,.08)"/>${police ? '<rect x="-12" y="-15" width="5" height="13" rx="1.5" fill="#c8102e"/><rect x="-12" y="2" width="5" height="13" rx="1.5" fill="#2563eb"/><rect x="-42" y="-2.5" width="84" height="5" fill="#fff" opacity=".85"/>' : ''}<rect x="38" y="-15" width="4" height="8" rx="1.5" fill="#fde68a"/><rect x="38" y="7" width="4" height="8" rx="1.5" fill="#fde68a"/><rect x="-42" y="-15" width="3" height="7" rx="1" fill="#ef4444"/><rect x="-42" y="8" width="3" height="7" rx="1" fill="#ef4444"/></g>`;
}

type Box = { x: number; y: number; w: number; h: number };
const hits = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const sceneLayout: Template = {
  name: 'scene_layout',
  summary:
    'A schematic of a scene: road, intersection or parking lot, with cars, police cars, people, buildings and movement arrows. Positions are 0-100 across and down.',
  data: '{setting:"road"|"intersection"|"parking"|"none", road_names?:["Oak Street","Mound St"], items:[{kind:"car"|"police_car"|"person"|"officer"|"building"|"marker", label:"Reyes Honda", x:40, y:46, heading?:0 (0=east,90=south), role? (for a person: defendant, witness…), w?,h? (building size, % of the scene), note?, cite}], arrows?:[{from:[10,46], to:[38,46], label?:"approach"}]}',
  build(input, data) {
    const items = arr(data.items, 30);
    const arrows = arr(data.arrows, 12);
    const setting = str(data.setting, 20) || 'road';
    const names = arr<string>(data.road_names, 2).map(n => str(n, 40));
    const labels: string[] = [];
    const taken: Box[] = [];
    type Item = {
      x: Record<string, unknown>;
      i: number;
      cx: number;
      cy: number;
      kind: string;
    };
    const list: Item[] = items.map((it, i) => {
      const x = rec(it);
      return {
        x,
        i,
        cx: X(num(x.x) ?? 50),
        cy: Y(num(x.y) ?? 50),
        kind: str(x.kind, 20),
      };
    });
    const isCar = (k: string) =>
      k === 'car' || k === 'police_car' || k === 'vehicle';
    const isPerson = (k: string) =>
      !isCar(k) && k !== 'building' && k !== 'marker';
    // What each thing covers, so labels go where nothing is drawn.
    for (const it of list) {
      if (isCar(it.kind))
        taken.push({ x: it.cx - 62, y: it.cy - 40, w: 124, h: 80 });
      else if (isPerson(it.kind) || it.kind === 'marker')
        taken.push({ x: it.cx - 22, y: it.cy - 48, w: 44, h: 70 });
    }
    const buildings = list
      .filter(it => it.kind === 'building')
      .map(it => {
        const w = Math.max(80, Math.min(500, ((num(it.x.w) ?? 14) / 100) * W));
        const h = Math.max(60, Math.min(400, ((num(it.x.h) ?? 17) / 100) * H));
        return `<rect x="${it.cx - w / 2}" y="${it.cy - h / 2}" width="${w}" height="${h}" rx="6" fill="#ecebe6" stroke="${P.line2}" stroke-width="2"/><text x="${it.cx}" y="${it.cy + h / 2 - 14}" class="sc-bld">${esc(str(it.x.label, 40))}</text>`;
      })
      .join('');
    const shapes = list
      .filter(it => it.kind !== 'building')
      .sort((a, b) => Number(isPerson(a.kind)) - Number(isPerson(b.kind)))
      .map(({ x, cx, cy, kind }) => {
        if (isCar(kind))
          return `<g transform="translate(${cx} ${cy}) rotate(${num(x.heading) ?? 0})">${vehicle(kind === 'police_car', '#5b6b8c')}</g>`;
        if (kind === 'marker')
          return `<g transform="translate(${cx} ${cy})"><path d="M0,0 C-14,-18 -14,-36 0,-40 C14,-36 14,-18 0,0z" fill="${P.accent}"/><circle cy="-27" r="6" fill="#fff"/></g>`;
        const color =
          kind === 'officer'
            ? roleColor('officer')
            : roleColor(x.role ?? 'other');
        return `<g transform="translate(${cx} ${cy})"><circle r="19" fill="${color}" stroke="#fff" stroke-width="3"/><text y="4.5" class="sc-ini">${esc(initials(x.label))}</text></g>`;
      })
      .join('');
    for (const it of list) {
      if (it.kind === 'building') continue;
      const text = str(it.x.label, 60);
      const w = text.length * 7.4 + 52 + (it.x.cite ? 42 : 0);
      const h = 30;
      const near = isCar(it.kind) ? 70 : 30;
      const candidates: Box[] = [
        { x: it.cx + near, y: it.cy - h / 2, w, h },
        { x: it.cx - near - w, y: it.cy - h / 2, w, h },
        { x: it.cx - w / 2, y: it.cy - (isCar(it.kind) ? 48 : 30) - h, w, h },
        { x: it.cx - w / 2, y: it.cy + (isCar(it.kind) ? 48 : 30), w, h },
      ].map(b => ({
        ...b,
        x: Math.max(8, Math.min(W - w - 8, b.x)),
        y: Math.max(8, Math.min(H - h - 8, b.y)),
      }));
      const box =
        (isCar(it.kind)
          ? [candidates[2], candidates[3], candidates[0], candidates[1]]
          : candidates
        ).find(b => !taken.some(t => hits(b, t))) ?? candidates[0];
      taken.push(box);
      labels.push(
        `<div class="sc-label" style="left:${box.x}px;top:${box.y}px"><b>${it.i + 1}</b> ${esc(text)}${cite(it.x.cite)}</div>`
      );
    }
    const arrowSvg = arrows
      .map(a => {
        const x = rec(a);
        const from = arr<number>(x.from, 2);
        const to = arr<number>(x.to, 2);
        if (from.length < 2 || to.length < 2) return '';
        const x1 = X(from[0]),
          y1 = Y(from[1]),
          x2 = X(to[0]),
          y2 = Y(to[1]);
        const label = str(x.label, 40);
        return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${P.accent}" stroke-width="3" stroke-dasharray="10 8" marker-end="url(#sc-arrow)"/>${label ? `<text x="${x1}" y="${y1 + 26}" class="sc-arrow-t">${esc(label)}</text>` : ''}`;
      })
      .join('');
    const key = items
      .map((it, i) => {
        const x = rec(it);
        return x.note
          ? `<div><b>${i + 1}</b><span>${rich(x.note, 200)}${cite(x.cite)}</span></div>`
          : '';
      })
      .join('');
    const body = `<div class="sc-wrap"><svg width="${W}" height="${H}" class="sc-svg"><defs><marker id="sc-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" fill="${P.accent}"/></marker><pattern id="sc-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#ebe9e4" stroke-width="1"/></pattern></defs><rect width="${W}" height="${H}" fill="#f6f5f1"/><rect width="${W}" height="${H}" fill="url(#sc-grid)"/>${road(setting, names)}${buildings}${arrowSvg}${shapes}<g transform="translate(${W - 50} 56)"><circle r="22" fill="#fff" stroke="${P.line2}"/><path d="M0,-14 L7,6 L0,2 L-7,6z" fill="${P.ink}"/><text y="-28" class="sc-n">N</text></g></svg>${labels.join('')}</div>${key ? `<div class="sc-key ov-card">${key}</div>` : ''}<div class="ov-foot">Schematic, not to scale. Positions are approximate and drawn from the cited accounts.</div>`;
    return {
      width: W + 104,
      html: page(
        input,
        body,
        `
.sc-wrap{position:relative;width:${W}px;height:${H}px;border-radius:16px;overflow:hidden;border:1px solid ${P.line}}
.sc-svg{display:block}
.sc-road{font-size:13px;font-weight:650;fill:${P.muted};letter-spacing:.08em;text-transform:uppercase}
.sc-ini{font-size:12.5px;font-weight:700;fill:#fff;text-anchor:middle}
.sc-n{font-size:12px;font-weight:700;fill:${P.ink};text-anchor:middle}
.sc-bld{font-size:12.5px;font-weight:600;fill:${P.muted};text-anchor:middle}
.sc-arrow-t{font-size:13px;font-weight:650;fill:${P.accent};text-anchor:start;paint-order:stroke;stroke:#f6f5f1;stroke-width:6px}
.sc-label{position:absolute;z-index:2;background:#fff;border:1px solid ${P.line};border-radius:999px;padding:4px 11px;font-size:13px;font-weight:600;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.08)}
.sc-label b{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:${P.ink};color:#fff;font-size:11px;margin-right:4px}
.sc-key{margin-top:16px;padding:8px 0}
.sc-key>div{display:flex;gap:12px;padding:9px 20px;font-size:14.5px;line-height:1.45;border-top:1px solid ${P.line}}
.sc-key>div:first-child{border-top:0}
.sc-key b{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:${P.ink};color:#fff;font-size:12px}`
      ),
    };
  },
};
