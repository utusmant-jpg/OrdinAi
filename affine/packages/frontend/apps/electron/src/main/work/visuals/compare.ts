import {
  arr,
  cite,
  esc,
  page,
  PALETTE as P,
  rec,
  rich,
  roleColor,
  str,
} from './theme';
import type { Template } from './types';

export const accountsComparison: Template = {
  name: 'accounts_comparison',
  summary:
    'Side-by-side accounts of the same events from different sources (officer, witness, video), with conflicts highlighted.',
  data: '{sources:[{name:"Trooper Diaz", role:"officer", kind?:"Incident report"}], rows:[{topic:"Consent", values:[{text:"Says Reyes consented", cite:"[S2]"}, …one per source], status?:"conflict"|"agree"|"gap", note?}]}',
  build(input, data) {
    const sources = arr(data.sources, 5);
    const rows = arr(data.rows, 14);
    const cols = `200px repeat(${Math.max(1, sources.length)}, 1fr)`;
    const body = `<div class="ac ov-card"><div class="ac-row ac-head" style="grid-template-columns:${cols}"><div></div>${sources
      .map(s => {
        const x = rec(s);
        return `<div class="ac-src"><span class="ov-dot" style="background:${roleColor(x.role)}"></span><div><div class="ac-name">${esc(str(x.name, 60))}</div><div class="ov-muted ac-kind">${esc(str(x.kind ?? x.role, 60))}</div></div></div>`;
      })
      .join('')}</div>${rows
      .map(r => {
        const x = rec(r);
        const status = str(x.status, 20).toLowerCase();
        const values = arr(x.values, sources.length || 5);
        return `<div class="ac-row ${status === 'conflict' ? 'conflict' : status === 'gap' ? 'gap' : ''}" style="grid-template-columns:${cols}"><div class="ac-topic">${rich(x.topic, 80)}${status === 'conflict' ? '<span class="ov-pill bad">Conflict</span>' : status === 'agree' ? '<span class="ov-pill ok">Agree</span>' : status === 'gap' ? '<span class="ov-pill warn">Gap</span>' : ''}${x.note ? `<div class="ac-note">${rich(x.note, 200)}</div>` : ''}</div>${sources
          .map((_, i) => {
            const v = rec(values[i]);
            const text = str(v.text, 400);
            return `<div class="ac-cell">${text ? rich(text, 400) + cite(v.cite) : '<span class="ac-silent">Not addressed</span>'}</div>`;
          })
          .join('')}</div>`;
      })
      .join('')}</div>`;
    return {
      width: Math.min(1500, 340 + sources.length * 330),
      html: page(
        input,
        body,
        `
.ac{overflow:hidden}
.ac-row{display:grid;border-top:1px solid ${P.line}}
.ac-row>div{padding:16px 20px;border-left:1px solid ${P.line}}
.ac-row>div:first-child{border-left:0}
.ac-head{border-top:0;background:${P.surface}}
.ac-src{display:flex;gap:10px;align-items:flex-start}
.ac-src .ov-dot{margin-top:7px}
.ac-name{font-weight:650;font-size:16px}
.ac-kind{font-size:13px;margin-top:2px}
.ac-topic{font-weight:650;font-size:15.5px;display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.ac-note{font-weight:400;font-size:13px;color:${P.muted};line-height:1.4}
.ac-cell{font-size:15px;line-height:1.5;color:${P.ink2}}
.ac-silent{color:${P.faint};font-style:italic}
.ac-row.conflict{background:${P.accentSoft}}
.ac-row.conflict .ov-pill{background:#fff;box-shadow:inset 0 0 0 1px ${P.accentLine}}
.ac-row.conflict>div:first-child{box-shadow:inset 3px 0 0 ${P.accent}}
.ac-row.gap>div:first-child{box-shadow:inset 3px 0 0 ${P.warn}}`
      ),
    };
  },
};

/** Marks drawn in CSS, so they look the same whatever fonts are installed. */
const STATES: Record<string, { mark: string; label: string }> = {
  says: { mark: 'says', label: 'States it' },
  confirms: { mark: 'says', label: 'States it' },
  contradicts: { mark: 'contradicts', label: 'Contradicts' },
  partial: { mark: 'partial', label: 'Partly' },
  silent: { mark: 'silent', label: 'Silent' },
};
const mark = (kind: string) => `<span class="dm-mark ${kind}"></span>`;
export const discrepancyMatrix: Template = {
  name: 'discrepancy_matrix',
  summary:
    'Facts down the side, sources across: who states, contradicts or is silent on each fact.',
  data: '{sources:["Incident report","Supplement","Chen","BWC transcript"], facts:[{fact:"Reyes consented", cells:[{state:"says"|"contradicts"|"partial"|"silent", note?, cite}, …one per source]}]}',
  build(input, data) {
    const sources = arr<string>(data.sources, 6).map(s => str(s, 40));
    const facts = arr(data.facts, 16);
    const cols = `260px repeat(${Math.max(1, sources.length)}, 1fr)`;
    const body = `<div class="dm ov-card"><div class="dm-row dm-head" style="grid-template-columns:${cols}"><div class="ov-label">Fact</div>${sources.map(s => `<div class="dm-src">${esc(s)}</div>`).join('')}</div>${facts
      .map(f => {
        const x = rec(f);
        const cells = arr(x.cells, sources.length || 6);
        const conflict = cells.some(
          c => str(rec(c).state, 20).toLowerCase() === 'contradicts'
        );
        return `<div class="dm-row ${conflict ? 'conflict' : ''}" style="grid-template-columns:${cols}"><div class="dm-fact">${rich(x.fact, 140)}</div>${sources
          .map((_, i) => {
            const c = rec(cells[i]);
            const state =
              STATES[str(c.state, 20).toLowerCase()] ?? STATES.silent;
            return `<div class="dm-cell">${mark(state.mark)}<div>${c.note ? `<div class="dm-note">${rich(c.note, 160)}</div>` : `<div class="dm-note ov-muted">${state.label}</div>`}${cite(c.cite)}</div></div>`;
          })
          .join('')}</div>`;
      })
      .join('')}</div><div class="dm-legend">${Object.entries(STATES)
      .filter(([k]) => k !== 'confirms')
      .map(([, s]) => `<span>${mark(s.mark)} ${s.label}</span>`)
      .join('')}</div>`;
    return {
      width: Math.min(1500, 420 + sources.length * 250),
      html: page(
        input,
        body,
        `
.dm{overflow:hidden}
.dm-row{display:grid;border-top:1px solid ${P.line}}
.dm-row>div{padding:14px 18px;border-left:1px solid ${P.line}}
.dm-row>div:first-child{border-left:0}
.dm-head{border-top:0;background:${P.surface}}
.dm-src{font-weight:650;font-size:14.5px}
.dm-fact{font-weight:600;font-size:15px;line-height:1.4}
.dm-cell{display:flex;gap:10px;align-items:flex-start}
.dm-mark{position:relative;display:inline-block;width:16px;height:16px;flex:none;border-radius:50%;margin-top:2px;box-sizing:border-box}
.dm-mark.says{background:${P.ink}}
.dm-mark.silent{border:2px solid ${P.faint}}
.dm-mark.partial{border:2px solid ${P.warn};background:linear-gradient(90deg,${P.warn} 50%,transparent 50%)}
.dm-mark.contradicts{border-radius:0}
.dm-mark.contradicts::before,.dm-mark.contradicts::after{content:"";position:absolute;left:7px;top:0;width:2.5px;height:16px;border-radius:2px;background:${P.accent};transform:rotate(45deg)}
.dm-mark.contradicts::after{transform:rotate(-45deg)}
.dm-legend span{display:inline-flex;align-items:center;gap:7px}
.dm-legend .dm-mark{margin-top:0;width:13px;height:13px}
.dm-legend .dm-mark.contradicts::before,.dm-legend .dm-mark.contradicts::after{left:5.5px;height:13px;width:2px}
.dm-note{font-size:14px;line-height:1.4;color:${P.ink2}}
.dm-row.conflict{background:${P.accentSoft}}
.dm-row.conflict>div:first-child{box-shadow:inset 3px 0 0 ${P.accent}}
.dm-legend{display:flex;gap:22px;margin-top:14px;font-size:13px;color:${P.muted}}`
      ),
    };
  },
};
