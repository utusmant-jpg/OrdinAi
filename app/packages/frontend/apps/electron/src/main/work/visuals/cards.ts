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

const statusPill = (status: unknown) => {
  const s = str(status, 30).toLowerCase();
  const text = str(status, 30).replace(/^./, c => c.toUpperCase());
  if (
    /^(ok|supported|met|yes|true|consistent|agree|done|confirmed|lawful)/.test(
      s
    )
  )
    return `<span class="ov-pill ok">${esc(text || 'Supported')}</span>`;
  if (
    /^(contest|conflict|issue|disputed|contradict|bad|no|false|violation|unlawful|problem)/.test(
      s
    )
  )
    return `<span class="ov-pill bad">${esc(text)}</span>`;
  if (
    /^(missing|unknown|gap|none|not found|unclear|silent|partial|weak)/.test(s)
  )
    return `<span class="ov-pill warn">${esc(text)}</span>`;
  return s ? `<span class="ov-pill none">${esc(text)}</span>` : '';
};

export const statCards: Template = {
  name: 'stat_cards',
  summary:
    'Key numbers at a glance (minutes, miles, counts, amounts, readings).',
  data: '{stats:[{value:"34 min", label:"Stop to transport", detail?, cite:"[S2]", tone?:"alert"|"good"}]} 2-8 items',
  build(input, data) {
    const stats = arr(data.stats, 8);
    const cols =
      stats.length <= 2
        ? stats.length || 1
        : stats.length === 4
          ? 4
          : stats.length <= 6
            ? 3
            : 4;
    const width = Math.min(1400, Math.max(900, cols * 300));
    // When any label wraps, every label takes two lines so the numbers line up.
    const cell = (width - 104) / cols - 56;
    const wraps = stats.some(s => str(rec(s).label, 80).length * 8.4 > cell);
    const body = `<div class="sc ${wraps ? 'two' : ''}" style="grid-template-columns:repeat(${cols},1fr)">${stats
      .map(stat => {
        const s = rec(stat);
        const tone = str(s.tone, 10);
        return `<div class="sc-cell ${tone === 'alert' ? 'alert' : tone === 'good' ? 'good' : ''}"><div class="ov-label">${esc(str(s.label, 80))}</div><div class="sc-value">${esc(str(s.value, 30))}</div>${s.detail ? `<div class="sc-detail">${rich(s.detail, 160)}</div>` : ''}<div class="sc-cite">${cite(s.cite)}</div></div>`;
      })
      .join('')}</div>`;
    return {
      width,
      html: page(
        input,
        body,
        `
.sc.two .ov-label{min-height:2.7em}
.sc{display:grid;border:1px solid ${P.line};border-radius:16px;overflow:hidden;background:${P.bg}}
.sc-cell{padding:26px 28px 22px;border-right:1px solid ${P.line};border-bottom:1px solid ${P.line};display:flex;flex-direction:column;gap:10px;min-height:170px}
.sc-value{font-size:46px;line-height:1;font-weight:650;letter-spacing:-.03em;color:${P.ink}}
.sc-cell.alert .sc-value{color:${P.accent}}
.sc-cell.good .sc-value{color:${P.ok}}
.sc-detail{font-size:14px;line-height:1.45;color:${P.ink2}}
.sc-cite{margin-top:auto}
.sc-cite .ov-cite{margin-left:0}`
      ),
    };
  },
};

export const caseSnapshot: Template = {
  name: 'case_snapshot',
  summary:
    'One-glance overview of the matter: parties, dates, charges, status.',
  data: '{status?:"Pretrial", facts:[{label:"Arrest", value:"Mar 14, 2024 22:21", cite}], charges?:[{label:"Possession of cocaine", detail?, cite}], people?:[{name, role}]}',
  build(input, data) {
    const facts = arr(data.facts, 12);
    const charges = arr(data.charges, 8);
    const people = arr(data.people, 8);
    const body = `<div class="cs">
<div class="cs-main ov-card">${data.status ? `<div class="cs-status"><span class="ov-label">Status</span><span class="ov-pill none">${esc(str(data.status, 40))}</span></div>` : ''}
<dl class="cs-facts">${facts
      .map(f => {
        const x = rec(f);
        return `<div><dt class="ov-label">${esc(str(x.label, 60))}</dt><dd>${rich(x.value, 200)}${cite(x.cite)}</dd></div>`;
      })
      .join('')}</dl></div>
<div class="cs-side">${
      charges.length
        ? `<div class="ov-card cs-box"><div class="ov-label">Charges</div>${charges
            .map(c => {
              const x = rec(c);
              return `<div class="cs-charge"><div class="cs-charge-t">${rich(x.label, 160)}${cite(x.cite)}</div>${x.detail ? `<div class="ov-muted cs-small">${rich(x.detail, 200)}</div>` : ''}</div>`;
            })
            .join('')}</div>`
        : ''
    }${
      people.length
        ? `<div class="ov-card cs-box"><div class="ov-label">People</div>${people
            .map(p => {
              const x = rec(p);
              return `<div class="cs-person"><span class="ov-dot" style="background:${roleColor(x.role)}"></span><b>${esc(str(x.name, 60))}</b><span class="ov-muted">${esc(str(x.role, 40))}</span>${cite(x.cite)}</div>`;
            })
            .join('')}</div>`
        : ''
    }</div></div>`;
    return {
      width: 1300,
      html: page(
        input,
        body,
        `
.cs{display:grid;grid-template-columns:1.5fr 1fr;gap:18px;align-items:start}
.cs-main{padding:26px 28px}
.cs-status{display:flex;align-items:center;justify-content:space-between;padding-bottom:16px;margin-bottom:8px;border-bottom:1px solid ${P.line}}
.cs-facts{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:20px 28px}
.cs-facts dd{margin:6px 0 0;font-size:17px;line-height:1.4;font-weight:500}
.cs-side{display:flex;flex-direction:column;gap:18px}
.cs-box{padding:22px 24px;display:flex;flex-direction:column;gap:14px}
.cs-charge{padding-top:12px;border-top:1px solid ${P.line}}
.cs-charge:first-of-type{border-top:0;padding-top:0}
.cs-charge-t{font-size:16px;font-weight:600;line-height:1.35}
.cs-small{font-size:13.5px;margin-top:4px;line-height:1.4}
.cs-person{display:flex;align-items:center;gap:10px;font-size:15px}
.cs-person .ov-muted{margin-left:auto;font-size:13px}`
      ),
    };
  },
};

export const peopleCards: Template = {
  name: 'witness_cards',
  summary:
    'People in the matter as cards: who they are, what they say, where they conflict.',
  data: '{people:[{name, role:"officer"|"witness"|"defendant"|..., says:"…", conflicts?:"…", cite}]} up to 9.',
  build(input, data) {
    const people = arr(data.people, 9);
    const cols = people.length <= 2 || people.length === 4 ? 2 : 3;
    const body = `<div class="pc" style="grid-template-columns:repeat(${cols},1fr)">${people
      .map(person => {
        const x = rec(person);
        const color = roleColor(x.role);
        return `<div class="ov-card pc-card"><div class="pc-top"><div class="pc-av" style="background:${color}">${esc(initials(x.name))}</div><div><div class="pc-name">${esc(str(x.name, 60))}</div><div class="pc-role" style="color:${color}">${esc(str(x.role, 40))}</div></div></div>${x.says ? `<div class="pc-says">${rich(x.says, 420)}${cite(x.cite)}</div>` : ''}${x.conflicts ? `<div class="pc-conf"><span class="ov-label" style="color:${P.accent}">Conflicts</span><div>${rich(x.conflicts, 300)}</div></div>` : ''}</div>`;
      })
      .join('')}</div>`;
    return {
      width: cols === 2 ? 1100 : 1400,
      html: page(
        input,
        body,
        `
.pc{display:grid;gap:18px}
.pc-card{padding:22px 22px 20px;display:flex;flex-direction:column;gap:14px}
.pc-top{display:flex;align-items:center;gap:14px}
.pc-av{width:46px;height:46px;border-radius:50%;color:#fff;font-weight:650;font-size:16px;display:grid;place-items:center;flex:none;letter-spacing:.02em}
.pc-name{font-size:18px;font-weight:650;letter-spacing:-.01em}
.pc-role{font-size:12px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;margin-top:2px}
.pc-says{font-size:15px;line-height:1.5;color:${P.ink2}}
.pc-conf{font-size:14px;line-height:1.45;background:${P.accentSoft};border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:4px}`
      ),
    };
  },
};

export const quoteCard: Template = {
  name: 'quote_card',
  summary: 'One key quotation, large, with who said it, when and the source.',
  data: '{quote:"I don\'t want you searching my car", speaker:"Daniel Reyes", context?:"to Trooper Diaz", time?:"00:01:12", cite}',
  build(input, data) {
    const body = `<figure class="qc"><div class="qc-mark">“</div><blockquote>${esc(str(data.quote, 600))}</blockquote><figcaption><span class="qc-who">${esc(str(data.speaker, 80))}</span>${data.context ? `<span class="ov-muted">${esc(str(data.context, 160))}</span>` : ''}${data.time ? `<span class="ov-pill none">${esc(str(data.time, 30))}</span>` : ''}${cite(data.cite)}</figcaption></figure>`;
    return {
      width: 1100,
      html: page(
        input,
        body,
        `
.qc{margin:6px 0 0;padding:34px 40px 30px;border-left:4px solid ${P.accent};background:${P.surface};border-radius:0 16px 16px 0;position:relative}
.qc-mark{position:absolute;top:-6px;left:28px;font-size:120px;line-height:1;color:${P.accent};font-family:Georgia,serif}
.qc blockquote{margin:22px 0 22px;font-size:34px;line-height:1.28;font-weight:550;letter-spacing:-.015em;position:relative}
.qc figcaption{display:flex;align-items:center;flex-wrap:wrap;gap:12px;font-size:15px}
.qc-who{font-weight:650}`
      ),
    };
  },
};

export const processSteps: Template = {
  name: 'process_steps',
  summary:
    'A sequence of steps or legal checkpoints (stop, detention, search, arrest), each marked OK, issue or unknown.',
  data: '{steps:[{title:"Traffic stop", time?:"22:06", detail:"…", status?:"ok"|"issue"|"unknown", cite}]} 2-10',
  build(input, data) {
    const steps = arr(data.steps, 10);
    const body = `<ol class="ps">${steps
      .map((step, i) => {
        const x = rec(step);
        const s = str(x.status, 20).toLowerCase();
        const tone = /issue|bad|conflict|violation|contest/.test(s)
          ? 'bad'
          : /ok|good|lawful|met|done/.test(s)
            ? 'ok'
            : s
              ? 'unk'
              : '';
        return `<li class="ps-step ${tone}"><div class="ps-rail"><span class="ps-num">${i + 1}</span></div><div class="ps-body"><div class="ps-top"><span class="ps-title">${rich(x.title, 120)}</span>${x.time ? `<span class="ov-pill none">${esc(str(x.time, 30))}</span>` : ''}${tone === 'bad' ? '<span class="ov-pill bad">Issue</span>' : tone === 'ok' ? '<span class="ov-pill ok">OK</span>' : tone === 'unk' ? '<span class="ov-pill warn">Unknown</span>' : ''}</div>${x.detail ? `<div class="ps-detail">${rich(x.detail, 400)}${cite(x.cite)}</div>` : cite(x.cite)}</div></li>`;
      })
      .join('')}</ol>`;
    return {
      width: 1100,
      html: page(
        input,
        body,
        `
.ps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.ps-step{display:grid;grid-template-columns:48px 1fr;gap:16px}
.ps-rail{display:flex;flex-direction:column;align-items:center}
.ps-rail::after{content:"";flex:1;width:2px;background:${P.line};margin:6px 0}
.ps-step:last-child .ps-rail::after{display:none}
.ps-num{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;font-weight:650;font-size:15px;background:${P.sunk};color:${P.ink};border:1px solid ${P.line2}}
.ps-step.bad .ps-num{background:${P.accent};color:#fff;border-color:${P.accent}}
.ps-step.ok .ps-num{background:${P.ink};color:#fff;border-color:${P.ink}}
.ps-body{padding:5px 0 26px}
.ps-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.ps-title{font-size:19px;font-weight:650;letter-spacing:-.01em}
.ps-detail{margin-top:8px;font-size:15px;line-height:1.5;color:${P.ink2};max-width:860px}`
      ),
    };
  },
};

export const elementsChecklist: Template = {
  name: 'elements_checklist',
  summary:
    'Elements of an offense (or a legal test) against the evidence: supported, contested or missing.',
  data: '{offense:"Possession of cocaine (R.C. 2925.11)", elements:[{element:"Knowingly", evidence:"…", status:"supported"|"contested"|"missing", cite}]}',
  build(input, data) {
    const rows = arr(data.elements, 14);
    const body = `${data.offense ? `<div class="ec-off"><span class="ov-label">Offense</span><b>${rich(data.offense, 200)}</b></div>` : ''}<div class="ec ov-card"><div class="ec-row ec-h"><div class="ov-label">Element</div><div class="ov-label">Evidence</div><div class="ov-label">Status</div></div>${rows
      .map(r => {
        const x = rec(r);
        return `<div class="ec-row"><div class="ec-el">${rich(x.element, 140)}</div><div class="ec-ev">${rich(x.evidence, 500)}${cite(x.cite)}</div><div>${statusPill(x.status)}</div></div>`;
      })
      .join('')}</div>`;
    return {
      width: 1200,
      html: page(
        input,
        body,
        `
.ec-off{display:flex;align-items:baseline;gap:14px;margin:-6px 0 18px;font-size:17px}
.ec{overflow:hidden}
.ec-row{display:grid;grid-template-columns:240px 1fr 150px;gap:24px;padding:18px 24px;border-top:1px solid ${P.line};align-items:start}
.ec-h{border-top:0;background:${P.surface};padding:12px 24px}
.ec-el{font-size:16px;font-weight:650;line-height:1.35}
.ec-ev{font-size:15px;line-height:1.5;color:${P.ink2}}`
      ),
    };
  },
};

export const evidenceGallery: Template = {
  name: 'evidence_gallery',
  summary:
    'Stills or photos from the evidence, each with caption, time and citation (use capture_frame first).',
  data: '{items:[{asset:"asset:frame.png", caption:"Driver hands on wheel", time?:"00:02:14", file?:"BWC_Diaz.mp4", cite}]} up to 9. For simultaneous cameras use synchronized:true with offsetSeconds on every item (recording time minus reference time).',
  build(input, data, ctx) {
    const items = arr(data.items, 9);
    const cols =
      items.length <= 2 ? items.length || 1 : items.length === 4 ? 2 : 3;
    const body = `<div class="eg" style="grid-template-columns:repeat(${cols},1fr)">${items
      .map(item => {
        const x = rec(item);
        const image = ctx.asset(str(x.asset, 120));
        return `<figure class="ov-card eg-item"><div class="eg-img">${image ? `<img src="${image}" alt="">` : '<div class="eg-missing">Picture not available</div>'}</div><figcaption>${x.time ? `<span class="eg-time">${esc(str(x.time, 80))}</span>` : ''}${x.cropped ? '<span class="ov-muted"> Cropped</span>' : ''}<div class="eg-cap">${rich(x.caption, 200)}${cite(x.cite)}</div>${x.file ? `<div class="ov-muted eg-file">${esc(str(x.file, 300))}</div>` : ''}</figcaption></figure>`;
      })
      .join('')}</div>`;
    return {
      width: cols === 1 ? 900 : cols === 2 ? 1200 : 1400,
      html: page(
        input,
        body,
        `
.eg{display:grid;gap:18px}
.eg-item{margin:0;overflow:hidden}
.eg-img{position:relative;background:${P.ink};aspect-ratio:16/10;display:grid;place-items:center;grid-template: minmax(0,1fr) / minmax(0,1fr);padding:12px}
.eg-img img{width:100%;height:100%;object-fit:contain;display:block}
.eg-missing{color:#fff;opacity:.7;font-size:14px}
.eg-time{display:inline-block;margin-bottom:8px;background:rgba(24,24,27,.82);color:#fff;font-size:13px;font-weight:600;padding:4px 9px;border-radius:7px;letter-spacing:.02em}
.eg-item figcaption{padding:14px 16px 16px}
.eg-cap{font-size:15.5px;font-weight:550;line-height:1.4}
.eg-file{font-size:12.5px;margin-top:6px}`
      ),
    };
  },
};

export const table: Template = {
  name: 'table',
  summary:
    'A clean table of anything: exhibits, events, calls, people, figures. Use when rows and columns are the clearest form.',
  data: '{columns:["Exhibit","Title","Date"], rows:[["A","Incident report","Mar 14, 2024"], …], cites?:["[S1]", …] one per row, highlight?:[row indexes]}',
  build(input, data) {
    const columns = arr<string>(data.columns, 8).map(c => str(c, 60));
    const rows = arr<unknown[]>(data.rows, 60);
    const cites = arr<string>(data.cites, 60);
    const highlight = new Set(arr<number>(data.highlight, 60));
    const body = `<div class="tb ov-card"><table><thead><tr>${columns.map(c => `<th>${esc(c)}</th>`).join('')}${cites.length ? '<th></th>' : ''}</tr></thead><tbody>${rows
      .map(
        (row, i) =>
          `<tr class="${highlight.has(i) ? 'hl' : ''}">${arr(row, 8)
            .map(cell => `<td>${rich(cell, 1200)}</td>`)
            .join(
              ''
            )}${cites.length ? `<td class="tb-c">${cite(cites[i])}</td>` : ''}</tr>`
      )
      .join('')}</tbody></table></div>`;
    return {
      width: Math.min(1400, Math.max(900, columns.length * 220)),
      html: page(
        input,
        body,
        `
.tb{overflow:hidden}
.tb table{width:100%;border-collapse:collapse;font-size:15px}
.tb th{text-align:left;font-size:11.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:${P.muted};background:${P.surface};padding:12px 18px;border-bottom:1px solid ${P.line}}
.tb td:not(.tb-c),.tb th:not(:last-child){min-width:95px}
.tb td{padding:13px 18px;border-bottom:1px solid ${P.line};line-height:1.45;vertical-align:top}
.tb tr:last-child td{border-bottom:0}
.tb tr.hl td{background:${P.accentSoft}}
.tb tr.hl td:first-child{box-shadow:inset 3px 0 0 ${P.accent}}
.tb-c{width:1%;white-space:nowrap}`
      ),
    };
  },
};
