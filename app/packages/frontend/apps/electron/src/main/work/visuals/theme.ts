import { visualAsset } from './assets';

/**
 * Ordin's visual language for pictures in replies: Geist, charcoal ink on
 * white, hairline borders, one red for what matters, tabular numbers, and
 * citations as small chips. Every template is drawn from these pieces so a
 * timeline, a map and a chart look like one product.
 */
export const PALETTE = {
  ink: '#18181b',
  ink2: '#3f3f46',
  muted: '#71717a',
  faint: '#a1a1aa',
  line: '#e7e5e4',
  line2: '#d6d3d1',
  bg: '#ffffff',
  surface: '#fafaf9',
  sunk: '#f4f4f3',
  accent: '#c8102e',
  accentSoft: '#fdf1f3',
  accentLine: '#f2c3cc',
  ok: '#15803d',
  okSoft: '#effbf3',
  warn: '#b45309',
  warnSoft: '#fff8eb',
};
/** Series and lane colours, in order: calm, distinct, never neon. */
export const SERIES = [
  '#1f2937',
  '#c8102e',
  '#2f6f73',
  '#b7791f',
  '#5b6b8c',
  '#8a5a44',
  '#4d7c0f',
  '#6b7280',
];
/** Colours for kinds of people. */
export const ROLE_COLORS: Record<string, string> = {
  defendant: '#c8102e',
  client: '#c8102e',
  officer: '#1f2937',
  police: '#1f2937',
  witness: '#2f6f73',
  victim: '#b7791f',
  complainant: '#b7791f',
  expert: '#5b6b8c',
  family: '#8a5a44',
  other: '#6b7280',
};
export function roleColor(role: unknown) {
  const key = String(role ?? '').toLowerCase();
  for (const [name, color] of Object.entries(ROLE_COLORS))
    if (key.includes(name)) return color;
  return ROLE_COLORS.other;
}

export function esc(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
export const str = (value: unknown, max = 600) =>
  typeof value === 'string'
    ? value.trim().slice(0, max)
    : typeof value === 'number'
      ? String(value)
      : '';
export const num = (value: unknown) => {
  // Preserve the distinction between zero, an absent reading and a range.
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined;
  if (
    typeof value !== 'string' ||
    !/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/.test(value.trim())
  )
    return undefined;
  const n = Number(value.replaceAll(',', ''));
  return Number.isFinite(n) ? n : undefined;
};
export const arr = <T = Record<string, unknown>>(
  value: unknown,
  max = 200
): T[] => (Array.isArray(value) ? (value.slice(0, max) as T[]) : []);
export const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Citation markers as chips. Accepts "[S3]", "S3", 3, "[S3] [S7]" or a list;
 * on delivery the marker inside the chip becomes the source number.
 */
export function cite(value: unknown) {
  const refs = new Set<number>();
  const add = (item: unknown) => {
    const raw = String(item ?? '').trim();
    if (!raw) return;
    const parts = raw
      .replace(/[[\]]/g, ' ')
      .trim()
      .split(/[\s,;]+/);
    // A page number or a timestamp is not itself a source marker.
    if (!parts.every(part => /^S?\d{1,4}$/i.test(part))) {
      refs.add(0);
      return;
    }
    for (const part of parts) refs.add(Number(part.replace(/^S/i, '')));
  };
  if (Array.isArray(value)) value.forEach(add);
  else add(value);
  return [...refs]
    .slice(0, 6)
    .map(ref => '<span class="ov-cite">[S' + ref + ']</span>')
    .join('');
}

/** Text that may carry inline [S#] markers: escaped, markers kept as chips. */
export function rich(value: unknown, max = 600) {
  const text = esc(str(value, max));
  return text.replace(/\[\s*S\d{1,4}(?:\s*[,;]\s*S?\d{1,4})*\s*\]/g, marker =>
    cite(marker)
  );
}

let fontFace: string | undefined;
function fonts() {
  if (fontFace !== undefined) return fontFace;
  try {
    fontFace = `@font-face{font-family:Geist;src:url(data:font/woff2;base64,${visualAsset('geist').toString('base64')}) format('woff2');font-weight:100 900;font-style:normal}`;
  } catch {
    fontFace = '';
  }
  return fontFace;
}

export function baseCss() {
  const p = PALETTE;
  return `${fonts()}
*{box-sizing:border-box}
html,body{margin:0;background:${p.bg}}
body{font-family:Geist,Inter,"Segoe UI",Arial,sans-serif;color:${p.ink};-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1}
.ov{padding:44px 52px 36px;overflow-wrap:anywhere}
.ov-head{margin-bottom:26px}
.ov-eyebrow{font-size:12px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:${p.accent};margin:0 0 10px}
.ov-title{font-size:32px;line-height:1.14;font-weight:650;letter-spacing:-.022em;margin:0;max-width:1000px;text-wrap:balance}
.ov-sub{font-size:16px;line-height:1.5;color:${p.muted};margin:10px 0 0;max-width:920px}
.ov-cite{display:inline-block;font-size:11px;font-weight:600;letter-spacing:0;color:${p.ink2};background:${p.sunk};border:1px solid ${p.line};border-radius:999px;padding:0 6px;line-height:16px;margin-left:5px;vertical-align:2px;white-space:nowrap;font-style:normal}
.ov-foot{margin-top:20px;font-size:12px;line-height:1.5;color:${p.ink2}}
.ov-card{background:${p.bg};border:1px solid ${p.line};border-radius:14px}
.ov-label{font-size:11.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:${p.muted}}
.ov-pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;border-radius:999px;padding:3px 10px;line-height:18px;white-space:nowrap}
.ov-pill.ok{background:${p.okSoft};color:${p.ok}}
.ov-pill.bad{background:${p.accentSoft};color:${p.accent}}
.ov-pill.warn{background:${p.warnSoft};color:${p.warn}}
.ov-pill.none{background:${p.sunk};color:${p.ink2}}
.ov-dot{display:inline-block;width:9px;height:9px;border-radius:50%}
.ov-muted{color:${p.muted}}
.ov-sources{margin-top:24px;padding-top:14px;border-top:1px solid ${p.line};font-size:12.5px;line-height:1.6;color:${p.muted}}
.ov-sources .ov-label{margin-bottom:4px}
`;
}

export type VisualInput = {
  title: string;
  subtitle?: string;
  kicker?: string;
  note?: string;
};

const MARKERS = /\[\s*S\d{1,4}(?:\s*[,;]\s*S?\d{1,4})*\s*\]/g;

export function header(input: VisualInput) {
  return `<div class="ov-head">${input.kicker ? `<div class="ov-eyebrow">${esc(input.kicker.replace(MARKERS, '').trim())}</div>` : ''}<h1 class="ov-title">${rich(input.title, 200)}</h1>${input.subtitle ? `<p class="ov-sub">${rich(input.subtitle, 400)}</p>` : ''}</div>`;
}

/**
 * Markers the model left in plain text become citation chips; inside
 * scripts (map pins, chart data) and drawings they are removed, since a chip
 * cannot be drawn there and the fact is cited beside it.
 */
export function chipMarkers(html: string) {
  return html
    .split(/(<script\b[\s\S]*?<\/script>|<svg\b[\s\S]*?<\/svg>)/i)
    .map((part, index) =>
      index % 2
        ? part.replace(MARKERS, '')
        : part.replace(
            /(<[^>]*>)([^<]+)/g,
            (whole, tag: string, text: string) =>
              /ov-cite/.test(tag)
                ? whole
                : tag + text.replace(MARKERS, marker => cite(marker))
          )
    )
    .join('');
}

/** A whole picture: base CSS, the template's CSS, header, body, note. */
export function page(input: VisualInput, body: string, css = '', head = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss()}${css}</style>${head}</head><body><main class="ov">${header(input)}${chipMarkers(body)}${input.note ? `<div class="ov-foot">${rich(input.note, 400)}</div>` : ''}<div class="ov-foot">Generated demonstrative · Review against the original evidence</div></main></body></html>`;
}

/** Minutes since midnight from "22:06", "10:06 PM", "22:06:30" or an ISO time. */
export function clockMinutes(value: unknown): number | undefined {
  const text = str(value, 40);
  if (!text) return undefined;
  const iso = /T(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?/.exec(text);
  const m =
    iso ??
    /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([ap]\.?m\.?)?/i.exec(
      text
    );
  if (!m) return undefined;
  let h = Number(m[1]);
  if (
    h > 23 ||
    Number(m[2]) >= 60 ||
    Number(m[3] ?? 0) >= 60 ||
    (m[4] && (h < 1 || h > 12))
  )
    return undefined;
  const pm = !iso && m[4] && /p/i.test(m[4]);
  const am = !iso && m[4] && /a/i.test(m[4]);
  if (pm && h < 12) h += 12;
  if (am && h === 12) h = 0;
  return h * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60;
}

export function formatGap(minutes: number) {
  const total = Math.round(minutes * 60000) / 1000;
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = Math.round((total % 60) * 1000) / 1000;
  return (
    [h && h + ' h', m && m + ' min', s && s + ' s'].filter(Boolean).join(' ') ||
    '0 s'
  );
}

export function initials(name: unknown) {
  const parts = str(name, 80)
    .replace(
      /^(?:officer|trooper|sgt\.?|sergeant|det\.?|detective|deputy|dr\.?|mr\.?|ms\.?|mrs\.?)\s+/i,
      ''
    )
    .split(/\s+/)
    .filter(Boolean);
  return (
    (
      (parts[0]?.[0] ?? '') +
      (parts.length > 1 ? parts[parts.length - 1][0] : '')
    ).toUpperCase() || '?'
  );
}
