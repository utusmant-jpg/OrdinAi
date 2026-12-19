import { visualText } from './assets';
import {
  arr,
  cite,
  clockMinutes,
  esc,
  num,
  page,
  PALETTE as P,
  rec,
  rich,
  SERIES,
  str,
} from './theme';
import type { Template } from './types';

/** Inline scripts for a Plot chart; the page sets __ordinReady once drawn. */
function plotHead() {
  return `<script>window.__ordinReady=false</script><script>${visualText('d3Js')}</script><script>${visualText('plotJs')}</script>`;
}
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
const plotCss = `
.pl-box{border:1px solid ${P.line};border-radius:16px;padding:22px 22px 12px;background:#fff}
.pl-box svg{display:block;max-width:100%;height:auto;overflow:visible}
.pl-box [aria-label="tip"]{display:none}
.pl-box text{font-family:Geist,Inter,Arial,sans-serif}
`;
const PLOT_STYLE = `{fontFamily:"Geist, Inter, Arial, sans-serif",fontSize:"13px",color:"${P.ink2}",background:"transparent",overflow:"visible"}`;

export const chart: Template = {
  name: 'chart',
  summary:
    'A bar, line, area or dot chart of figures from the matter (counts by day, readings over time, amounts by person).',
  data: '{type:"bar"|"line"|"area"|"dot", points:[{x:"Mar 14", y:12, series?:"Calls"}], highlight?:["Mar 14"] (bars to mark in red), x_label?, y_label?, unit?, cite?}',
  build(input, data) {
    const type = ['bar', 'line', 'area', 'dot'].includes(str(data.type, 10))
      ? str(data.type, 10)
      : 'bar';
    const points = arr(data.points, 400).map(p => {
      const x = rec(p);
      return {
        x: typeof x.x === 'number' ? x.x : str(x.x, 60),
        y: num(x.y) ?? 0,
        s: str(x.series, 40) || '',
      };
    });
    const highlight = new Set(
      arr<unknown>(data.highlight, 20).map(v => String(v))
    );
    const series = [...new Set(points.map(p => p.s))];
    // Long category names and dense bars need independent rows. Keep the
    // supplied order and every value instead of sorting category strings.
    if (
      type === 'bar' &&
      points.every(p => p.y >= 0) &&
      (points.length > 12 ||
        points.some(p => String(p.x).length * points.length > 112))
    ) {
      const max = Math.max(0, ...points.map(p => p.y)) || 1;
      const unit = esc(str(data.unit, 20));
      const labels = [str(data.x_label), str(data.y_label)]
        .filter(Boolean)
        .map(esc)
        .join(' · ');
      const body = points
        .map(
          p =>
            `<div class="ov-row"><span>${esc(p.x)}${p.s ? '<small>' + esc(p.s) + '</small>' : ''}</span><div><i style="width:${(p.y / max) * 100}%;background:${highlight.has(String(p.x)) ? P.accent : SERIES[series.indexOf(p.s) % SERIES.length]}"></i></div><b>${p.y} ${unit}</b></div>`
        )
        .join('');
      return {
        width: 1200,
        html: page(
          input,
          (labels ? '<div class="ov-label hb-head">' + labels + '</div>' : '') +
            '<div class="hb ov-card">' +
            body +
            '</div>' +
            (data.cite
              ? '<div class="ov-foot">Source ' + cite(data.cite) + '</div>'
              : ''),
          `.hb .ov-row{display:grid;grid-template-columns:330px 1fr 165px;gap:24px;padding:12px 22px;align-items:center;font-size:16px;line-height:1.4}
         .hb .ov-row + .ov-row{border-top:1px solid ${P.line}}.hb i{display:block;height:20px;border-radius:4px}
         .hb small{display:block;color:${P.ink2}}.hb-head{margin-bottom:12px}`
        ),
      };
    }
    const width = 1300;
    const body = `<div class="pl-box"><div id="chart"></div></div>${data.cite ? `<div class="ov-foot">Source ${cite(data.cite)}</div>` : ''}`;
    const script = `<script>
const data=${json(points)};const multi=${series.length > 1};
const color={domain:${json(series)},range:${json(SERIES)},legend:multi};
const marks=[Plot.gridY({stroke:"${P.line}",strokeOpacity:1})];
${
  type === 'bar'
    ? `const hi=new Set(${json([...highlight])});
marks.push(Plot.barY(data,{x:"x",y:"y",fill:multi?"s":d=>hi.has(String(d.x))?"${P.accent}":"${P.ink2}",rx:5,inset:6,sort:null}),Plot.text(data,{x:"x",y:"y",text:d=>d.y,dy:-10,fontWeight:600,fill:"${P.ink}"}));`
    : type === 'line'
      ? `marks.push(Plot.lineY(data,{x:"x",y:"y",stroke:multi?"s":"${P.accent}",strokeWidth:3,curve:"monotone-x"}),Plot.dot(data,{x:"x",y:"y",fill:multi?"s":"${P.accent}",r:4.5,stroke:"#fff",strokeWidth:2}));`
      : type === 'area'
        ? `marks.push(Plot.areaY(data,{x:"x",y:"y",fill:multi?"s":"${P.accent}",fillOpacity:.12,curve:"monotone-x"}),Plot.lineY(data,{x:"x",y:"y",stroke:multi?"s":"${P.accent}",strokeWidth:2.5,curve:"monotone-x"}));`
        : `marks.push(Plot.dot(data,{x:"x",y:"y",fill:multi?"s":"${P.accent}",r:6,stroke:"#fff"}));`
}
marks.push(Plot.ruleY([0],{stroke:"${P.ink}",strokeOpacity:.4}));
const el=Plot.plot({width:${width - 104 - 44},height:460,marginLeft:56,marginBottom:${type === 'bar' ? 56 : 40},style:${PLOT_STYLE},
 x:{label:${json(str(data.x_label, 60) || null)},type:${type === 'bar' ? '"band"' : 'undefined'},tickRotate:${points.length > 12 && type === 'bar' ? -30 : 0},padding:.36,tickSize:0,tickPadding:10},
 y:{label:${json((str(data.y_label, 60) || '') + (data.unit ? ' (' + str(data.unit, 20) + ')' : '') || null)},grid:false,nice:true,tickSize:0,tickPadding:10},
 color,marks});
document.getElementById("chart").append(el);
requestAnimationFrame(()=>{window.__ordinReady=true});
</script>`;
    return {
      width,
      waitReady: true,
      html: page(input, body + script, plotCss, plotHead()),
    };
  },
};

export const comparisonBars: Template = {
  name: 'comparison_bars',
  summary:
    'Compare a few numbers against each other or a limit (BAC vs 0.08, speed vs limit, grams vs threshold).',
  data: '{unit:"g/dL", threshold?:{value:0.08, label:"Legal limit"}, bars:[{label:"Breath test 1", value:0.071, cite, note?}]}',
  build(input, data) {
    const bars = arr(data.bars, 12).map(
      b =>
        ({ ...rec(b), value: num(rec(b).value) ?? 0 }) as Record<
          string,
          unknown
        > & { value: number }
    );
    const threshold = rec(data.threshold);
    const limit = num(threshold.value);
    const max = Math.max(limit ?? 0, ...bars.map(b => b.value), 0) * 1.12 || 1;
    const unit = str(data.unit, 20);
    const pct = (v: number) => (v / max) * 100;
    const body = `<div class="cb ov-card">${bars
      .map(b => {
        const over = limit !== undefined && b.value >= limit;
        return `<div class="cb-row"><div class="cb-label">${rich(b.label, 80)}${b.note ? `<div class="ov-muted cb-note">${rich(b.note, 120)}</div>` : ''}</div><div class="cb-track"><div class="cb-bar ${over ? 'over' : ''}" style="width:${pct(b.value)}%"></div><span class="cb-val" style="left:calc(${pct(b.value)}% + 10px)">${esc(String(b.value))}${unit ? ' ' + esc(unit) : ''}${cite(b.cite)}</span>${limit !== undefined ? `<span class="cb-limit" style="left:${pct(limit)}%"></span>` : ''}</div></div>`;
      })
      .join(
        ''
      )}${limit !== undefined ? `<div class="cb-row cb-key"><div></div><div class="cb-track"><span class="cb-limit-label" style="left:${pct(limit)}%">${esc(str(threshold.label, 40) || 'Limit')} · ${esc(String(limit))}${unit ? ' ' + esc(unit) : ''}</span></div></div>` : ''}</div>`;
    return {
      width: 1200,
      html: page(
        input,
        body,
        `
.cb{padding:22px 26px 14px}
.cb-row{display:grid;grid-template-columns:230px 1fr;gap:20px;align-items:center;padding:10px 0}
.cb-label{font-size:15.5px;font-weight:600;line-height:1.3}
.cb-note{font-size:12.5px;font-weight:400;margin-top:3px}
.cb-track{position:relative;height:34px;margin-right:170px}
.cb-bar{position:absolute;left:0;top:0;bottom:0;background:${P.ink2};border-radius:6px;z-index:2}
.cb-bar.over{background:${P.accent}}
.cb-val{position:absolute;top:4px;font-size:15px;font-weight:650;white-space:nowrap;background:#fff;padding:3px 6px;margin-left:-6px;border-radius:6px;z-index:3}
.cb-limit{position:absolute;top:-6px;bottom:-6px;border-left:2px dashed ${P.accent};z-index:1}
.cb-key{padding-top:0}
.cb-key .cb-track{height:22px}
.cb-limit-label{position:absolute;top:0;transform:translateX(-50%);font-size:12.5px;font-weight:650;color:${P.accent};white-space:nowrap}`
      ),
    };
  },
};

export const callActivity: Template = {
  name: 'call_activity',
  summary:
    'Phone calls and texts between people over time: who contacted whom, when and how long.',
  data: '{calls:[{time:"21:58" or "2024-03-14T21:58", from:"Reyes", to:"Mother", kind:"call"|"text"|"missed", seconds?:95, cite}]}',
  build(input, data) {
    const calls = arr(data.calls, 300)
      .map(c => {
        const x = rec(c);
        return {
          t: clockMinutes(x.time),
          time: str(x.time, 30),
          pair: str(x.from, 40) + ' → ' + str(x.to, 40),
          kind: ['call', 'text', 'missed'].includes(str(x.kind, 10))
            ? str(x.kind, 10)
            : 'call',
          seconds: num(x.seconds) ?? 0,
          cite: x.cite,
        };
      })
      .filter((c): c is typeof c & { t: number } => c.t !== undefined);
    const counts = { call: 0, text: 0, missed: 0 } as Record<string, number>;
    for (const c of calls) counts[c.kind]++;
    const talk = calls.reduce((s, c) => s + c.seconds, 0);
    const pairs = [...new Set(calls.map(c => c.pair))];
    const stats = [
      ['Calls', counts.call],
      ['Texts', counts.text],
      ['Missed', counts.missed],
      ['Talk time', Math.round(talk / 60) + ' min'],
    ]
      .map(
        ([l, v]) =>
          `<div class="ca-stat"><div class="ov-label">${l}</div><b>${v}</b></div>`
      )
      .join('');
    const listed = calls.slice(0, 18);
    const length = (sec: number) =>
      sec < 60
        ? sec + ' s'
        : Math.floor(sec / 60) +
          ' min' +
          (sec % 60 ? ' ' + Math.round(sec % 60) + ' s' : '');
    const width = 1300;
    // A lane per caller pair; calls are bars as long as the call, texts are
    // squares and missed calls red rings, on one clock axis.
    const labelW = 230;
    const track = width - 104 - labelW - 48;
    const times = calls.map(c => c.t);
    const lo = Math.min(...times);
    const hi = Math.max(...times.map((t, i) => t + calls[i].seconds / 60));
    const span = Math.max(10, hi - lo);
    const step =
      [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 360].find(s => span / s <= 9) ??
      720;
    const start = Math.floor((lo - span * 0.03) / step) * step;
    const end = Math.ceil((hi + span * 0.03) / step) * step;
    const xOf = (m: number) => ((m - start) / Math.max(1, end - start)) * track;
    const hhmm = (m: number) => {
      const v = ((Math.round(m) % 1440) + 1440) % 1440;
      return (
        String(Math.floor(v / 60)).padStart(2, '0') +
        ':' +
        String(v % 60).padStart(2, '0')
      );
    };
    const ticks: number[] = [];
    for (let t = start; t <= end + 0.001; t += step)
      if (xOf(t) <= track - 20) ticks.push(t);
    const lanes = pairs
      .map(pair => {
        const marks = calls
          .filter(c => c.pair === pair)
          .map(c => {
            const x = xOf(c.t);
            if (c.kind === 'call') {
              const w = Math.max(12, xOf(c.t + c.seconds / 60) - x);
              return `<span class="ca-m call" style="left:${x}px;width:${w}px"></span>`;
            }
            return `<span class="ca-m ${c.kind}" style="left:${x}px"></span>`;
          })
          .join('');
        return `<div class="ca-lane"><div class="ca-pair">${esc(pair)}</div><div class="ca-track" style="width:${track}px">${marks}</div></div>`;
      })
      .join('');
    const axis = `<div class="ca-lane ca-axis"><div></div><div class="ca-track" style="width:${track}px">${ticks.map(t => `<span style="left:${xOf(t)}px">${hhmm(t)}</span>`).join('')}</div></div>`;
    const grid = ticks
      .map(t => `<i style="left:${labelW + 48 + xOf(t)}px"></i>`)
      .join('');
    const legend = `<div class="ca-legend"><span><span class="ca-m call static"></span>Call (length = duration)</span><span><span class="ca-m text static"></span>Text</span><span><span class="ca-m missed static"></span>Missed call</span></div>`;
    const body = `<div class="ca-stats">${stats}</div><div class="ca-chart ov-card">${legend}<div class="ca-grid">${grid}${lanes}${axis}</div></div><div class="ca-list ov-card">${listed
      .map(
        c =>
          `<div><span class="ca-t">${esc(c.time)}</span><span>${esc(c.pair)}</span><span class="ca-k ${c.kind}">${c.kind === 'call' ? 'Call' : c.kind === 'text' ? 'Text' : 'Missed'}${c.seconds ? ' · ' + length(c.seconds) : ''}</span>${cite(c.cite)}</div>`
      )
      .join(
        ''
      )}${calls.length > listed.length ? `<div class="ov-muted">and ${calls.length - listed.length} more</div>` : ''}</div>`;
    return {
      width,
      html: page(
        input,
        body,
        `
.ca-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:16px}
.ca-stat{border:1px solid ${P.line};border-radius:14px;padding:16px 18px}
.ca-stat b{display:block;font-size:30px;font-weight:650;letter-spacing:-.02em;margin-top:6px}
.ca-chart{padding:20px 24px 14px}
.ca-legend{display:flex;gap:22px;font-size:13px;color:${P.muted};margin-bottom:14px}
.ca-legend>span{display:inline-flex;align-items:center;gap:8px}
.ca-grid{position:relative;margin:0 -24px;padding:0 24px}
.ca-grid>i{position:absolute;top:0;bottom:30px;border-left:1px dashed ${P.line}}
.ca-lane{display:grid;grid-template-columns:${labelW}px 1fr;align-items:center;height:46px;border-top:1px solid ${P.line};position:relative}
.ca-lane:first-of-type{border-top:0}
.ca-pair{font-size:14px;font-weight:600;color:${P.ink2};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:12px}
.ca-track{position:relative;height:100%;margin-left:24px}
.ca-m{position:absolute;top:50%;transform:translateY(-50%)}
.ca-m.static{position:relative;top:auto;transform:none;display:inline-block}
.ca-m.call{height:16px;border-radius:8px;background:${P.ink};min-width:12px}
.ca-m.call.static{width:26px}
.ca-m.text{width:13px;height:13px;border-radius:3px;background:${SERIES[2]};margin-left:-6.5px}
.ca-m.missed{width:16px;height:16px;border-radius:50%;border:3px solid ${P.accent};background:#fff;margin-left:-8px}
.ca-m.static{margin-left:0}
.ca-axis{border-top:1px solid ${P.line2};height:30px}
.ca-axis span{position:absolute;top:8px;transform:translateX(-50%);font-size:12px;font-weight:600;color:${P.muted}}
.ca-list{margin-top:16px;padding:6px 0}
.ca-list>div{display:grid;grid-template-columns:110px 1fr 170px auto;gap:16px;padding:9px 20px;font-size:14.5px;border-top:1px solid ${P.line};align-items:center}
.ca-list>div:first-child{border-top:0}
.ca-t{font-weight:650}
.ca-k{font-size:12.5px;font-weight:600;color:${P.muted}}
.ca-k.missed{color:${P.accent}}`
      ),
    };
  },
};

export const activityHeatmap: Template = {
  name: 'activity_heatmap',
  summary:
    'How often something happened by day and hour (or any two categories): calls, messages, location pings.',
  data: '{cells:[{row:"Mar 14", col:"22", value:5}], row_label?:"Day", col_label?:"Hour", value_label?:"Calls", cite?}',
  build(input, data) {
    const cells = arr(data.cells, 1000).map(c => {
      const x = rec(c);
      return {
        row: str(x.row, 30),
        col: str(x.col, 30),
        value: num(x.value) ?? 0,
      };
    });
    const rows = [...new Set(cells.map(c => c.row))];
    const cols = [...new Set(cells.map(c => c.col))];
    const width = Math.min(1500, Math.max(900, 260 + cols.length * 44));
    const body = `<div class="pl-box"><div id="chart"></div></div>${data.cite ? `<div class="ov-foot">Source ${cite(data.cite)}</div>` : ''}`;
    const script = `<script>
const data=${json(cells)};
const el=Plot.plot({width:${width - 104 - 44},height:${Math.max(200, 80 + rows.length * 40)},marginLeft:110,padding:.06,style:${PLOT_STYLE},
 x:{label:${json(str(data.col_label, 40) || null)},domain:${json(cols)},tickSize:0,tickPadding:8},y:{label:${json(str(data.row_label, 40) || null)},domain:${json(rows)},tickSize:0,tickPadding:10},
 color:{type:"linear",range:["${P.surface}","${P.accent}"],legend:true,label:${json(str(data.value_label, 40) || 'Count')}},
 marks:[Plot.cell(data,{x:"col",y:"row",fill:"value",rx:5}),Plot.text(data,{x:"col",y:"row",text:d=>d.value||"",fill:d=>d.value>${Math.max(1, ...cells.map(c => c.value)) * 0.55}?"#fff":"${P.ink}",fontWeight:600})]});
document.getElementById("chart").append(el);requestAnimationFrame(()=>{window.__ordinReady=true});
</script>`;
    return {
      width,
      waitReady: true,
      html: page(input, body + script, plotCss, plotHead()),
    };
  },
};
