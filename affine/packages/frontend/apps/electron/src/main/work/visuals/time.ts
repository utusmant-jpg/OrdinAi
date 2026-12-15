import {
  arr,
  cite,
  clockMinutes,
  esc,
  formatGap,
  page,
  PALETTE as P,
  rec,
  rich,
  roleColor,
  SERIES,
  str,
} from './theme';
import type { Template } from './types';

const LABEL_W = 176;

function niceStep(span: number) {
  for (const step of [1, 2, 5, 10, 15, 30, 60, 120, 240])
    if (span / step <= 10) return step;
  return 480;
}
const hhmm = (minutes: number) => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return (
    String(Math.floor(m / 60)).padStart(2, '0') +
    ':' +
    String(m % 60).padStart(2, '0')
  );
};

/** Places labels in rows so none overlaps the one before it. */
function rows(xs: number[], gap: number) {
  const ends: number[] = [];
  return xs.map(x => {
    let row = ends.findIndex(end => end <= x);
    if (row < 0) row = ends.length;
    ends[row] = x + gap;
    return row;
  });
}

/** Dense or coincident events use ordinary rows so neither labels nor elapsed
 * intervals cover one another. Each row can be exported as a whole. */
const eventCss = `
.ev-list{overflow:hidden}
.ev-list .ov-row{display:grid;grid-template-columns:180px 1fr 150px;gap:20px;align-items:center;padding:14px 22px;border-bottom:1px solid ${P.line};font-size:16px;line-height:1.4}
.ev-list .ov-row.lane{grid-template-columns:220px 175px 1fr}
.ev-list .ov-row:last-child{border:0}
.ev-time{font-weight:650}
.ev-gap{justify-self:end;font-size:14px;color:${P.ink2}}
.ev-name{font-weight:600}
.ev-name small{display:block;font-weight:400;color:${P.ink2}}
.ev-list .key .ev-time{color:${P.accent}}
.ev-list .conflict{background:${P.accentSoft}}
.ev-list .conflict .ev-time::after{content:"Conflict";display:block;font-size:12px;color:${P.accent}}
`;
const flagClass = (flag: unknown) =>
  flag === 'conflict' ? 'conflict' : flag === 'key' ? 'key' : '';

export const swimlaneTimeline: Template = {
  name: 'swimlane_timeline',
  summary:
    'Events on a time line, one lane per account or source, conflicts marked. Best for "where each account puts" a moment.',
  data: '{lanes:[{name:"Incident report (Diaz)", role?:"officer", axis?:"clock"|"elapsed"|"sequence"}], events:[{lane:0 or "name", time:"22:17", label:"Trunk searched", cite, flag?:"conflict"|"key"}], conflicts?:[{label:"Ortiz arrives after the search, not before", cite}]}',
  build(input, data) {
    const width = 1500;
    const track = width - 104 - LABEL_W - 24;
    const lanes = arr(data.lanes, 8).map(
      (l, i) =>
        ({ ...rec(l), index: i }) as Record<string, unknown> & {
          index: number;
        }
    );
    const laneOf = (value: unknown) => {
      if (typeof value === 'number') return value;
      const name = str(value, 80).toLowerCase();
      const found = lanes.findIndex(
        l => str(l.name, 80).toLowerCase() === name
      );
      return found >= 0 ? found : 0;
    };
    const events = arr(data.events, 60).map(e => {
      const x = rec(e);
      return {
        ...x,
        lane: Math.min(lanes.length - 1, Math.max(0, laneOf(x.lane))),
        minutes: clockMinutes(x.time),
      } as Record<string, unknown> & {
        lane: number;
        minutes: number | undefined;
      };
    });
    // Which lanes share the clock: explicit, or a lane whose times look like
    // elapsed recording time (all under three hours) beside clock lanes.
    const laneAxis = lanes.map(lane => {
      const explicit = str(lane.axis, 12).toLowerCase();
      if (['clock', 'elapsed', 'sequence'].includes(explicit)) return explicit;
      const own = timed.filter(e => e.lane === lane.index);
      if (!own.length || own.some(e => e.minutes === undefined))
        return 'sequence';
      return 'clock';
    });
    const timed = events.filter(
      (e): e is typeof e & { minutes: number } => e.minutes !== undefined
    );
    const clockTimes = timed
      .filter(e => laneAxis[e.lane] === 'clock')
      .map(e => e.minutes);
    const big = clockTimes.filter(t => t >= 360);
    lanes.forEach((_lane, i) => {
      if (lanes[i].axis || laneAxis[i] !== 'clock' || !big.length) return;
      const own = timed.filter(e => e.lane === i).map(e => e.minutes);
      if (own.length && own.every(t => t < 180)) laneAxis[i] = 'elapsed';
    });
    const shared = timed
      .filter(e => laneAxis[e.lane] === 'clock')
      .map(e => e.minutes);
    const lo = shared.length ? Math.min(...shared) : 0;
    const hi = shared.length ? Math.max(...shared) : 1;
    const span = Math.max(4, hi - lo);
    const step = niceStep(span);
    const start = Math.floor((lo - span * 0.04) / step) * step;
    const end = Math.ceil((hi + span * 0.04) / step) * step;
    const xOf = (m: number) => ((m - start) / Math.max(1, end - start)) * track;
    const ticks: number[] = [];
    // A tick whose label would run past the track is left out.
    for (let t = start; t <= end; t += step)
      if (xOf(t) <= track - 22) ticks.push(t);
    const dense =
      events.length > 14 ||
      events.some(e => str(e.label).length > 42 || str(e.time).length > 16);
    const laneHtml = lanes
      .map((lane, i) => {
        const own = timed.filter(e => e.lane === i);
        const axis = laneAxis[i];
        const sorted =
          axis === 'sequence'
            ? own
            : [...own].sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
        const xs = sorted.map((e, k) => {
          if (axis === 'clock' && e.minutes !== undefined)
            return xOf(e.minutes);
          if (axis === 'elapsed' && e.minutes !== undefined) {
            const times = sorted.map(s => s.minutes ?? 0);
            const a = Math.min(...times);
            const b = Math.max(...times);
            return 30 + ((e.minutes - a) / Math.max(0.5, b - a)) * (track - 60);
          }
          return sorted.length === 1
            ? track / 2
            : 30 + (k / (sorted.length - 1)) * (track - 60);
        });
        const order = xs.map((x, k) => ({ x, k })).sort((a, b) => a.x - b.x);
        const placed = rows(
          order.map(o => Math.max(0, o.x - 8)),
          196
        );
        const rowOf = new Map(order.map((o, j) => [o.k, placed[j]]));
        const rowsUsed = Math.max(1, ...placed.map(r => r + 1));
        const color = lane.role
          ? roleColor(lane.role)
          : SERIES[i % SERIES.length];
        const sub =
          axis === 'elapsed'
            ? 'Elapsed recording time'
            : axis === 'sequence'
              ? 'Order only, no clock times'
              : '';
        if (dense) {
          const axisLabel =
            axis === 'sequence'
              ? 'In source order'
              : axis === 'elapsed'
                ? 'Elapsed recording time'
                : 'Clock time';
          return sorted
            .map(
              e =>
                `<div class="ov-row lane ${flagClass(e.flag)}"><span class="ev-name">${esc(str(lane.name, 120))}<small>${axisLabel}</small></span><span class="ev-time">${esc(str(e.time, 40))}</span><span>${rich(e.label, 120)}${cite(e.cite)}</span></div>`
            )
            .join('');
        }
        const marks = sorted
          .map((e, k) => {
            const flag = flagClass(e.flag);
            const row = rowOf.get(k) ?? 0;
            const x = Math.min(track - 8, Math.max(0, xs[k]));
            const left = Math.min(track - 188, Math.max(0, x - 10));
            return `<span class="sl-dot ${flag}" style="left:${x}px;border-color:${flag === 'conflict' ? P.accent : color}"></span><span class="sl-stem ${flag}" style="left:${x}px;height:${20 + row * 66}px"></span><div class="sl-ev ${flag}" style="left:${left}px;top:${36 + row * 66}px"><div class="sl-t">${esc(str(e.time, 30))}</div><div class="sl-l">${rich(e.label, 120)}${cite(e.cite)}</div></div>`;
          })
          .join('');
        return `<div class="sl-lane"><div class="sl-name"><span class="sl-bar" style="background:${color}"></span><div><div class="sl-n">${esc(str(lane.name, 60))}</div>${sub ? `<div class="sl-sub">${sub}</div>` : ''}</div></div><div class="sl-track" style="height:${44 + rowsUsed * 66}px"><div class="sl-line" style="background:${color}"></div>${marks}</div></div>`;
      })
      .join('');
    const axisHtml = shared.length
      ? `<div class="sl-axis"><div></div><div class="sl-ticks">${ticks.map(t => `<span style="left:${xOf(t)}px">${hhmm(t)}</span>`).join('')}</div></div>`
      : '';
    const conflicts = arr(data.conflicts, 6);
    const body = `<div class="${dense ? 'ev-list ov-card' : 'sl'}">${dense ? '' : axisHtml}${laneHtml}</div>${
      conflicts.length
        ? `<div class="sl-conf">${conflicts
            .map(c => {
              const x = rec(c);
              return `<div class="sl-c"><span class="ov-label" style="color:${P.accent}">Conflict</span><div>${rich(x.label, 260)}${cite(x.cite)}</div></div>`;
            })
            .join('')}</div>`
        : ''
    }`;
    return {
      width,
      html: page(
        input,
        body,
        `
${eventCss}
.sl{border:1px solid ${P.line};border-radius:16px;overflow:hidden}
.sl-axis{display:grid;grid-template-columns:${LABEL_W}px 1fr;border-bottom:1px solid ${P.line};background:${P.surface};height:38px}
.sl-ticks{position:relative;margin:0 12px}
.sl-ticks span{position:absolute;top:11px;transform:translateX(-50%);font-size:12px;font-weight:600;color:${P.muted}}
.sl-lane{display:grid;grid-template-columns:${LABEL_W}px 1fr;border-top:1px solid ${P.line}}
.sl-lane:first-of-type{border-top:0}
.sl-axis+.sl-lane{border-top:0}
.sl-name{display:flex;gap:12px;padding:18px 16px 18px 20px;background:${P.surface};border-right:1px solid ${P.line}}
.sl-bar{width:4px;border-radius:2px;flex:none}
.sl-n{font-weight:650;font-size:15px;line-height:1.3}
.sl-sub{font-size:12px;color:${P.muted};margin-top:4px;line-height:1.35}
.sl-track{position:relative;margin:0 12px}
.sl-line{position:absolute;left:0;right:0;top:22px;height:2px;opacity:.25}
.sl-dot{position:absolute;top:15px;width:16px;height:16px;margin-left:-8px;border-radius:50%;background:#fff;border:3px solid;z-index:2}
.sl-dot.conflict{background:${P.accent}}
.sl-dot.key{background:${P.ink}}
.sl-stem{position:absolute;top:30px;width:1px;background:${P.line2};margin-left:-.5px}
.sl-ev{position:absolute;width:188px;padding:7px 10px;border:1px solid ${P.line};border-radius:10px;background:#fff;z-index:1}
.sl-ev.conflict{border-color:${P.accentLine};background:${P.accentSoft}}
.sl-ev.key{border-color:${P.ink2}}
.sl-t{font-size:12.5px;font-weight:700;letter-spacing:.02em}
.sl-ev.conflict .sl-t{color:${P.accent}}
.sl-l{font-size:13.5px;line-height:1.35;margin-top:2px;color:${P.ink2}}
.sl-conf{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:14px;margin-top:18px}
.sl-c{border-left:3px solid ${P.accent};background:${P.accentSoft};border-radius:0 12px 12px 0;padding:12px 16px;font-size:15px;line-height:1.45;display:flex;flex-direction:column;gap:4px}`
      ),
    };
  },
};

export const chronologyChart: Template = {
  name: 'chronology_chart',
  summary:
    'Events in clock order with the minutes between each, and the total. Best for "how long between".',
  data: '{events:[{time:"22:06", label:"Traffic stop", cite, flag?:"key"|"conflict"}], total_label?:"Stop to jail transport"}',
  build(input, data) {
    const width = 1400;
    const track = width - 104 - 48;
    const events = arr(data.events, 24)
      .map(
        e =>
          ({ ...rec(e), minutes: clockMinutes(rec(e).time) }) as Record<
            string,
            unknown
          > & { minutes: number | undefined }
      )
      .filter(
        (e): e is typeof e & { minutes: number } => e.minutes !== undefined
      )
      .sort((a, b) => a.minutes - b.minutes);
    const lo = events[0]?.minutes ?? 0;
    const hi = events.at(-1)?.minutes ?? 1;
    const span = hi - lo;
    const xOf = (m: number) => 24 + ((m - lo) / (span || 1)) * track;
    const xs = events.map(e => xOf(e.minutes));
    const up = rows(
      xs.filter((_, i) => i % 2 === 0).map(x => x - 4),
      190
    );
    const down = rows(
      xs.filter((_, i) => i % 2 === 1).map(x => x - 4),
      190
    );
    const rowOf = (i: number) => (i % 2 === 0 ? up[i / 2] : down[(i - 1) / 2]);
    const upRows = Math.max(1, ...up.map(r => r + 1));
    const downRows = Math.max(0, ...down.map(r => r + 1));
    const axisY = 24 + upRows * 78;
    const height = axisY + 70 + downRows * 78;
    const gaps = events.slice(1).map((e, i) => {
      const a = xs[i];
      const b = xs[i + 1];
      const minutes = e.minutes - events[i].minutes;
      return `<div class="cc-gap" style="left:${a}px;width:${Math.max(0, b - a)}px;top:${axisY + 14}px"><span>+${formatGap(minutes)}</span></div>`;
    });
    const marks = events
      .map((e, i) => {
        const x = xs[i];
        const above = i % 2 === 0;
        const row = rowOf(i);
        const flag = flagClass(e.flag);
        const top = above
          ? axisY - 22 - (row + 1) * 78 + 12
          : axisY + 48 + row * 78;
        const left = Math.min(track + 24 - 184, Math.max(0, x - 12));
        return `<span class="cc-dot ${flag}" style="left:${x}px;top:${axisY - 8}px"></span><span class="cc-stem" style="left:${x}px;top:${above ? top + 56 : axisY + 8}px;height:${above ? axisY - 8 - (top + 56) : top - axisY - 8}px"></span><div class="cc-ev ${flag}" style="left:${left}px;top:${top}px"><b>${esc(str(e.time, 20))}</b><div>${rich(e.label, 100)}${cite(e.cite)}</div></div>`;
      })
      .join('');
    const total =
      events.length > 1
        ? `<div class="cc-total"><span class="ov-label">${esc(str(data.total_label, 80) || 'First to last event')}</span><b>${formatGap(span)}</b></div>`
        : '';
    const dense = events.some(
      (e, i) =>
        str(e.label).length > 42 ||
        str(e.time).length > 16 ||
        (i > 0 && xs[i] - xs[i - 1] < 60)
    );
    if (dense) {
      const list = events
        .map((e, i) => {
          const delta = i
            ? '+' + formatGap(e.minutes - events[i - 1].minutes)
            : 'Start';
          return `<div class="ov-row ${flagClass(e.flag)}"><span class="ev-time">${esc(str(e.time, 40))}</span><span>${rich(e.label, 100)}${cite(e.cite)}</span><span class="ev-gap">${delta}</span></div>`;
        })
        .join('');
      return {
        width: 1200,
        html: page(
          input,
          total + '<div class="ev-list ov-card">' + list + '</div>',
          eventCss +
            '.cc-total{display:flex;align-items:baseline;gap:14px;margin-bottom:16px}.cc-total b{color:' +
            P.accent +
            ';font-size:24px}'
        ),
      };
    }
    const body = `${total}<div class="cc"  style="height:${height}px"><div class="cc-axis" style="top:${axisY}px"></div>${gaps.join('')}${marks}</div>`;
    return {
      width,
      html: page(
        input,
        body,
        `
.cc-total{display:flex;align-items:baseline;gap:14px;margin:-8px 0 14px}
.cc-total b{font-size:28px;font-weight:650;letter-spacing:-.02em;color:${P.accent}}
.cc{position:relative;border:1px solid ${P.line};border-radius:16px;background:${P.surface}}
.cc-axis{position:absolute;left:20px;right:20px;height:2px;background:${P.ink};opacity:.85}
.cc-dot{position:absolute;width:18px;height:18px;margin-left:-9px;border-radius:50%;background:#fff;border:3px solid ${P.ink};z-index:2}
.cc-dot.key{background:${P.ink}}
.cc-dot.conflict{border-color:${P.accent};background:${P.accent}}
.cc-stem{position:absolute;width:1px;background:${P.line2}}
.cc-ev{position:absolute;width:184px;background:#fff;border:1px solid ${P.line};border-radius:10px;padding:7px 10px;font-size:13.5px;line-height:1.35;color:${P.ink2};z-index:1}
.cc-ev b{display:block;font-size:13px;color:${P.ink};letter-spacing:.02em;margin-bottom:2px}
.cc-ev.conflict{border-color:${P.accentLine};background:${P.accentSoft}}
.cc-ev.conflict b{color:${P.accent}}
.cc-gap{position:absolute;height:14px;border:1.5px solid ${P.line2};border-top:0;border-radius:0 0 6px 6px}
.cc-gap span{position:absolute;left:50%;top:14px;transform:translateX(-50%);font-size:12px;font-weight:650;color:${P.muted};white-space:nowrap;background:${P.surface};padding:2px 4px}`
      ),
    };
  },
};
