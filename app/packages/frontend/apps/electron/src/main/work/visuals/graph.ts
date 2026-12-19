import { VisualDataError } from './maps';
import {
  arr,
  cite,
  esc,
  initials,
  page,
  PALETTE as P,
  rec,
  rich,
  roleColor,
  str,
} from './theme';
import type { Template } from './types';

type Node = {
  id: string;
  name: string;
  role: string;
  note: string;
  cite: unknown;
  x: number;
  y: number;
  links: number;
};
type Link = { a: Node; b: Node; label: string; cite: unknown; strong: boolean };
type Box = { x: number; y: number; w: number; h: number };

const CARD_W = 236;
const CARD_H = 92;
const ROLE_ORDER = [
  'officer',
  'police',
  'witness',
  'victim',
  'complainant',
  'family',
  'expert',
];
const rank = (role: string) => {
  const i = ROLE_ORDER.findIndex(r => role.toLowerCase().includes(r));
  return i < 0 ? ROLE_ORDER.length : i;
};
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const cardBox = (n: Node, pad = 0): Box => ({
  x: n.x - CARD_W / 2 - pad,
  y: n.y - CARD_H / 2 - pad,
  w: CARD_W + 2 * pad,
  h: CARD_H + 2 * pad,
});
/** Where a ray from the card's centre towards (tx, ty) leaves the card. */
function edgePoint(n: Node, tx: number, ty: number, gap: number) {
  const dx = tx - n.x;
  const dy = ty - n.y;
  const k = Math.min(
    (CARD_W / 2 + gap) / Math.max(0.001, Math.abs(dx)),
    (CARD_H / 2 + gap) / Math.max(0.001, Math.abs(dy))
  );
  return { x: n.x + dx * k, y: n.y + dy * k };
}

/**
 * People and how they are connected. The defendant (or the most connected
 * person) sits in the middle and everyone else on a ring around them,
 * grouped by role, so the picture is the same every time and nothing
 * leaves the frame. Labels are placed where they cover no card or label.
 */
export const peopleGraph: Template = {
  name: 'people_graph',
  summary:
    'Who is connected to whom: officers, witnesses, the defendant, calls, relationships, who did what to whom.',
  data: '{people:[{id:"diaz", name:"Trooper Marcus Diaz", role:"officer"|"witness"|"defendant"|"victim"|..., note?, cite?}], links:[{from:"diaz", to:"reyes", label:"stopped and arrested", cite?, strong?:true}]} up to 16 people',
  build(input, data) {
    const nodes: Node[] = arr(data.people, 16).map((p, i) => {
      const x = rec(p);
      return {
        id: str(x.id, 60) || str(x.name, 60) || String(i),
        name: str(x.name, 60),
        role: str(x.role, 40),
        note: str(x.note, 120),
        cite: x.cite,
        x: 0,
        y: 0,
        links: 0,
      };
    });
    const byId = new Map(nodes.map(n => [n.id, n]));
    if (!nodes.length || byId.size !== nodes.length || nodes.some(n => !n.name))
      throw new VisualDataError('Give each person a name and a unique ID.');
    const byName = new Map(nodes.map(n => [n.name.toLowerCase(), n]));
    const find = (v: unknown) =>
      byId.get(str(v, 60)) ?? byName.get(str(v, 60).toLowerCase());
    const links: Link[] = [];
    for (const l of arr(data.links, 40)) {
      const x = rec(l);
      const a = find(x.from);
      const b = find(x.to);
      if (!a || !b || a === b)
        throw new VisualDataError(
          'Each relationship needs two distinct people from the list.'
        );
      a.links++;
      b.links++;
      links.push({
        a,
        b,
        label: str(x.label, 50),
        cite: x.cite,
        strong: x.strong === true,
      });
    }
    // Preserve long and similar names in full. An abbreviated name in an
    // evidence graph could point to a different individual.
    if (
      nodes.length > 7 ||
      nodes.some(n => n.name.length > 22 || n.note.length > 38) ||
      links.length > 9 ||
      links.some(l => l.label.length > 28)
    ) {
      const index = nodes
        .map(
          n =>
            `<div class="pg-person ov-row"><b>${esc(n.name)}</b><span>${esc(n.role)}</span><span>${rich(n.note)}${cite(n.cite)}</span></div>`
        )
        .join('');
      const directed = links
        .map(
          link =>
            `<div class="pg-link ov-row"><b>${esc(link.a.name)}</b><span>${rich(link.label)}${cite(link.cite)} →</span><b>${esc(link.b.name)}</b></div>`
        )
        .join('');
      return {
        width: 1200,
        html: page(
          input,
          '<div class="pg-list ov-card">' +
            index +
            '</div><div class="ov-label pg-heading">Relationships</div><div class="pg-list ov-card">' +
            directed +
            '</div>',
          `.pg-list .ov-row{display:grid;grid-template-columns:1fr 260px 1fr;gap:20px;align-items:center;padding:14px 22px;font-size:16px;line-height:1.4;border-bottom:1px solid ${P.line}}
         .pg-list .ov-row:last-child{border:0}.pg-heading{margin:24px 0 12px}
         .pg-link span{color:${P.accent};font-weight:600}.pg-person span{color:${P.ink2}}`
        ),
      };
    }
    const width = 1400;
    const inner = width - 104;
    const centre =
      nodes.find(n => /defendant|client|accused/i.test(n.role)) ??
      [...nodes].sort((a, b) => b.links - a.links)[0];
    const others = nodes
      .filter(n => n !== centre)
      .sort((a, b) => rank(a.role) - rank(b.role));
    const height = others.length > 8 ? 780 : 660;
    const cx = inner / 2;
    const cy = height / 2;
    if (centre) Object.assign(centre, { x: cx, y: cy });
    const rx = inner / 2 - CARD_W / 2 - 28;
    const ry = height / 2 - CARD_H / 2 - 24;
    const twoRings = others.length > 10;
    others.forEach((n, i) => {
      const angle =
        -Math.PI / 2 + (i / Math.max(1, others.length)) * Math.PI * 2;
      const r = twoRings && i % 2 ? 0.6 : 1;
      n.x = cx + Math.cos(angle) * rx * r;
      n.y = cy + Math.sin(angle) * ry * (twoRings && i % 2 ? 0.66 : 1);
    });

    const taken: Box[] = nodes.map(n => cardBox(n, 6));
    const paths: string[] = [];
    const labels: string[] = [];
    for (const l of links) {
      const touchesCentre = l.a === centre || l.b === centre;
      const mx = (l.a.x + l.b.x) / 2;
      const my = (l.a.y + l.b.y) / 2;
      let qx = mx;
      let qy = my;
      if (!touchesCentre) {
        // Bow the link away from the middle so it does not cross the centre card.
        const ox = mx - cx;
        const oy = my - cy;
        const len = Math.hypot(ox, oy) || 1;
        const bow = Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) * 0.32;
        qx = mx + (ox / len) * bow;
        qy = my + (oy / len) * bow;
      }
      const start = edgePoint(
        l.a,
        qx === mx && qy === my ? l.b.x : qx,
        qx === mx && qy === my ? l.b.y : qy,
        2
      );
      const end = edgePoint(
        l.b,
        qx === mx && qy === my ? l.a.x : qx,
        qx === mx && qy === my ? l.a.y : qy,
        6
      );
      const color = l.strong ? P.accent : '#a8a29e';
      paths.push(
        `<path d="M${start.x.toFixed(1)},${start.y.toFixed(1)} Q${qx.toFixed(1)},${qy.toFixed(1)} ${end.x.toFixed(1)},${end.y.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${l.strong ? 2.6 : 1.7}" marker-end="url(#${l.strong ? 'pg-arr2' : 'pg-arr'})"/>`
      );
      if (!l.label) continue;
      const w = l.label.length * 7.1 + 26 + (l.cite ? 36 : 0);
      const h = 26;
      let best: { x: number; y: number; cost: number } | undefined;
      for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) {
        const x =
          (1 - t) ** 2 * start.x + 2 * (1 - t) * t * qx + t ** 2 * end.x;
        const y =
          (1 - t) ** 2 * start.y + 2 * (1 - t) * t * qy + t ** 2 * end.y;
        const box = { x: x - w / 2, y: y - h / 2, w, h };
        const cost = taken.reduce((sum, b) => sum + overlap(box, b), 0);
        if (!best || cost < best.cost) best = { x, y, cost };
        if (cost === 0) break;
      }
      if (!best) continue;
      taken.push({
        x: best.x - w / 2 - 4,
        y: best.y - h / 2 - 3,
        w: w + 8,
        h: h + 6,
      });
      labels.push(
        `<div class="pg-edge ${l.strong ? 'strong' : ''}" style="left:${best.x.toFixed(1)}px;top:${best.y.toFixed(1)}px">${esc(l.label)}${cite(l.cite)}</div>`
      );
    }
    const svg = `<svg class="pg-svg" width="${inner}" height="${height}"><defs><marker id="pg-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,0L10,5L0,10z" fill="#a8a29e"/></marker><marker id="pg-arr2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M0,0L10,5L0,10z" fill="${P.accent}"/></marker></defs>${paths.join('')}</svg>`;
    const cards = nodes
      .map(n => {
        const color = roleColor(n.role);
        const main = n === centre && /defendant|client|accused/i.test(n.role);
        return `<div class="pg-node ${main ? 'main' : ''}" style="left:${n.x - CARD_W / 2}px;top:${n.y - CARD_H / 2}px"><div class="pg-av" style="background:${color}">${esc(initials(n.name))}</div><div class="pg-t"><div class="pg-name">${esc(n.name)}</div><div class="pg-role" style="color:${color}">${esc(n.role)}</div>${n.note || n.cite ? `<div class="pg-note">${rich(n.note, 120)}${cite(n.cite)}</div>` : ''}</div></div>`;
      })
      .join('');
    const roles = [
      ...new Set(nodes.map(n => n.role.toLowerCase()).filter(Boolean)),
    ];
    const legend = `<div class="pg-legend">${roles.map(r => `<span><i class="ov-dot" style="background:${roleColor(r)}"></i>${esc(r)}</span>`).join('')}</div>`;
    const body = `<div class="pg" style="height:${height}px">${svg}${cards}${labels.join('')}</div>${legend}`;
    return {
      width,
      html: page(
        input,
        body,
        `
.pg{position:relative;border:1px solid ${P.line};border-radius:18px;background:${P.surface};background-image:radial-gradient(#e2e0dc 1px,transparent 1px);background-size:22px 22px;overflow:hidden}
.pg-svg{position:absolute;inset:0;z-index:1}
.pg-node{position:absolute;z-index:2;width:${CARD_W}px;height:${CARD_H}px;background:#fff;border:1px solid ${P.line};border-radius:14px;padding:13px 14px;display:flex;gap:12px;align-items:flex-start;box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 18px rgba(24,24,27,.06);overflow:hidden}
.pg-node.main{border:2px solid ${P.accent};box-shadow:0 0 0 5px ${P.accentSoft},0 8px 24px rgba(200,16,46,.12)}
.pg-av{width:36px;height:36px;border-radius:50%;color:#fff;display:grid;place-items:center;font-size:12.5px;font-weight:650;flex:none}
.pg-t{min-width:0;flex:1}
.pg-name{font-size:14.5px;font-weight:650;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pg-role{font-size:11px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;margin-top:2px}
.pg-note{font-size:12.5px;color:${P.ink2};line-height:1.35;margin-top:5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.pg-edge{position:absolute;z-index:3;transform:translate(-50%,-50%);background:#fff;border:1px solid ${P.line};border-radius:999px;padding:3px 11px;font-size:12.5px;font-weight:550;color:${P.ink2};white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.05)}
.pg-edge.strong{border-color:${P.accentLine};color:${P.accent};font-weight:600}
.pg-legend{display:flex;gap:18px;margin-top:12px;font-size:13px;color:${P.muted};text-transform:capitalize}
.pg-legend span{display:flex;align-items:center;gap:6px}`
      ),
    };
  },
};
