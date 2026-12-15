import {
  exactUSCodeSection,
  type ResearchSource,
  type ResearchTraceStep,
  supremeCourtDocket,
  unsafePublicQuery,
  type WebPage,
  type WebSearchResult,
} from '@affine/electron/ordin-research';

import {
  allowsSite,
  constrainQuery,
  requestedAuthorities,
  requestedJurisdictions,
  researchSites,
} from '../agents/research-scope';
import {
  detectResearchIssues,
  requestedSections,
  traceStep,
} from '../assistant/research-plan';
import type { EngineDeps } from './engine';
import type { ResearchHints } from './memory';
import { separateOpinions } from './opinion-sections';
import { researchJobs } from './research-jobs';
import type { Authority, WebFinding } from './types';
import { webSourceKind } from './web-research';

export type DirectedResult = {
  authorities: Authority[];
  background: WebFinding[];
  gaps: string[];
  trace?: ResearchTraceStep[];
  failedHosts?: string[];
};

type Task = {
  query: string;
  label: string;
  step: ResearchTraceStep['step'];
  docket?: boolean;
};
type Candidate = { row: WebSearchResult; task: Task; score: number };

/** Hard limits include follow-on searches, timeouts and failed page reads.
 * Three IPC slots, shared across issues. No per-page model calls. */
export function researchBudget(question: string) {
  if (
    /\b(?:exhaustive|comprehensive|all jurisdictions|every case)\b/i.test(
      question
    )
  )
    return { searches: 16, reads: 32, ms: 180000 };
  if (
    question.length > 150 ||
    /\b(?:compare|conflict|contrary|memo|motion|in depth|thorough|deep|overruled)\b/i.test(
      question
    )
  )
    return { searches: 11, reads: 22, ms: 120000 };
  return { searches: 6, reads: 12, ms: 45000 };
}

// Follow strict citation identifiers only. Even an official PDF may contain
// exhibits or instructions. Never forward raw text, URLs or party names read
// from a page into the next search.
const reporter =
  /\b(?:[1-9]\d{0,3}\s+(?:U\.?\s?S\.?|S\.\s?Ct\.|F\.\s?(?:[23]d|4th|Supp\.?(?:\s?[23]d)?)|(?:Ohio St\.|N\.E\.|S\.W\.|S\.E\.|N\.W\.|A\.|P\.|So\.)\s?(?:[23]d)?)\s+\d{1,5}|(?:19|20)\d\d-(?:Ohio|OHIO|ohio|[A-Z]{2,4})-\d{1,6})\b/g;
function citations(text: string) {
  const found = new Set<string>();
  for (const hit of text.matchAll(reporter)) {
    found.add(
      hit[0]
        .replace(/U\.?\s?S\.?/, 'U.S.')
        .replace(/-ohio-/i, '-Ohio-')
        .replace(/\s+/g, ' ')
    );
    if (found.size >= 40) break;
  }
  return [...found];
}

const filler = new Set(
  'a an the can could what which that and for from with under where why are was were has have will who would during should this they their then about when without law laws case cases search find check research court courts federal state legal compare does did how may please explain give tell cite cases authorities authority evidence show issue opinion controlling precedent current text question court contrary provide look official first second third motion memo pages page numbers based apply applies after only defense case rule above look verdict answer'.split(
    ' '
  )
);
function keywords(text: string) {
  return [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
        term => !filler.has(term)
      )
    ),
  ].slice(0, 18);
}

function topicFor(question: string) {
  if (
    /\b(?:sniff|canine|k-?9)\b/i.test(question) &&
    /\b(?:traffic|detention|stop)\b/i.test(question)
  )
    return 'traffic stop dog sniff prolonged detention reasonable suspicion';
  return keywords(question).slice(0, 8).join(' ') || question.slice(0, 150);
}

function key(raw: string) {
  const url = new URL(raw);
  url.hash = '';
  const names = new Set(url.searchParams.keys());
  for (const param of names)
    if (/^(?:utm_.*|gclid|fbclid)$/i.test(param))
      url.searchParams.delete(param);
  return url.href;
}

function overlap(words: string[], text: string) {
  const lower = text.toLowerCase();
  return words.filter(word => lower.includes(word)).length;
}

// Preserve complete short sources. Longer ones get a contiguous extract near
// the strongest match; gaps are explicit. Never splice two passages together.
function passage(text: string, words: string[], incomplete = false) {
  const limit = 11960;
  if (text.length <= limit) return text + (incomplete ? ' […]' : '');
  // U.S. Reports usually have repeated running heads. Prefer a contiguous
  // window ending with the Court's disposition, before any separate writing.
  const pages = [...text.matchAll(/\[PDF page \d+\]/g)].map(hit => hit.index);
  const majority = pages.filter(pos =>
    /\bopinion of the court\b/i.test(text.slice(pos, pos + 170))
  );
  const last = majority.at(-1);
  const conclusion =
    /\b(?:[IVX]+\.\s*)?Conclusion\b(?=[\s\S]{0,800}\b(?:we hold|judgment|we (?:affirm|reverse|conclude))\b)/i.exec(
      text
    );
  let start = 0;
  let end = text.length;
  if (last !== undefined && majority.length >= 2) {
    end = pages[pages.indexOf(last) + 1] ?? end;
    // A running head can name the separate opinion beginning *later*
    // on the same page. Keep the preceding disposition when identifiable.
    const boundary = end;
    const next = text.slice(boundary, pages[pages.indexOf(last) + 2]);
    const order = /\bIt is so ordered\./i.exec(next);
    if (
      order &&
      order.index < 3200 &&
      !/\bJustice [A-Za-z .,’’-]{1,55},\s*(?:dissenting|concurring)/i.test(
        next.slice(0, order.index)
      )
    )
      end += order.index + order[0].length;
    start =
      majority.find(pos => end - pos <= limit) ?? Math.max(0, end - limit);
    // For an issue-specific question the rule can be dozens of pages
    // before the judgment. Prefer a majority page stating that rule over
    // the closing facts. Bare reporter requests retain the disposition.
    const terms = words.filter(
      w => /^[a-z]{4,}$/.test(w) && !/^(?:supreme|united|states)$/.test(w)
    );
    if (terms.length && start > majority[0]) {
      let best = 0;
      let anchor = start;
      for (const pos of majority) {
        const section = text.slice(pos, Math.min(end, pos + 3200));
        const hits = overlap(terms, section);
        if (!hits) continue;
        const score =
          hits +
          (/\b(?:we (?:hold|conclude)|we mean|our holding|we have held|we therefore hold)\b/i.test(
            section
          )
            ? 3
            : 0);
        if (score >= best) {
          best = score;
          anchor = pos;
        }
      }
      if (anchor < start) {
        start = Math.max(majority[0], anchor - 2000);
        const page = text.indexOf('[PDF page ', start);
        if (page >= start && page <= anchor) start = page;
        end = Math.min(end, start + limit);
      }
    }
  } else if (conclusion && pages.length) {
    const tail = text.slice(conclusion.index);
    const separate = /_{5,}\s*[A-Z ,.'’-]+\s*(?:dissenting|concurring)/i.exec(
      tail
    );
    end = conclusion.index + Math.min(separate?.index ?? tail.length, 1800);
    start = pages.find(pos => end - pos <= limit) ?? Math.max(0, end - limit);
  } else {
    let best = -1;
    for (let pos = 0; pos < text.length; pos += 1800) {
      const section = text.slice(pos, pos + 3200);
      const score =
        overlap(words, section) * 3 +
        Number(
          /\b(we (?:hold|conclude)|holding|judgment|opinion of the court)\b/i.test(
            section
          )
        ) *
          2;
      if (score > best) {
        best = score;
        start = Math.max(0, Math.min(pos - 4000, text.length - limit));
      }
    }
    const nearby = text.lastIndexOf('[PDF page ', start);
    if (nearby >= 0 && start - nearby < 2000) start = nearby;
    end = Math.min(start + limit, text.length);
  }
  return (
    (start > 0 ? '[…] ' : '') +
    text.slice(start, end) +
    (end < text.length || incomplete ? ' […]' : '')
  );
}

// The page's own reference must agree with its official locator. A citation
// somewhere in the body may refer to an entirely different decision.
function opinionIdentity(page: WebPage) {
  const url = new URL(page.url);
  const report =
    /^\/content\/pkg\/USREPORTS-(\d+)\/pdf\/USREPORTS-\1-(\d+)\.pdf$/i.exec(
      url.pathname
    );
  if (report && /^(?:www\.)?govinfo\.gov$/.test(url.hostname)) {
    const cite = report[1] + ' U.S. ' + report[2];
    const heading = /cite as:\s*(\d+\s+U\.?\s*S\.?\s+\d+)/i.exec(page.text);
    if (heading) return citations(heading[1])[0] === cite ? cite : undefined;
    // Earlier bound volumes printed the opening page and volume separately.
    // Require both in the first running head, plus an actual Court opinion.
    const oldHead =
      /^(?:\[PDF page 1\]\s*)?(\d{1,4})\s+OCTOBER TERM,\s+\d{4}\.?\s+(?:Syllabus|Opinion of the Court)\.?\s+(\d{1,3})\s+U\.\s*S\.(?:\s|$)/i.exec(
        page.text.trimStart().slice(0, 200)
      );
    if (
      oldHead?.[1] === report[2] &&
      oldHead[2] === report[1] &&
      /\bOpinion of the Court\b/i.test(page.text)
    )
      return cite;
  }
  const ohio = /\b(?:19|20)\d\d-Ohio-\d{1,6}\b/i
    .exec(url.pathname)?.[0]
    .replace(/-ohio-/i, '-Ohio-');
  if (
    ohio &&
    /(^|\.)supremecourt\.ohio\.gov$/.test(url.hostname) &&
    citations(page.text.slice(0, 1200)).includes(ohio)
  )
    return ohio;
  return;
}

function identify(page: WebPage): ResearchSource['excerptKind'] {
  const address = new URL(page.url);
  const head = page.text.slice(0, 2600);
  const path = address.pathname;
  if (
    /news|press|blog/.test(address.hostname) ||
    /\/(?:news|press|blog|boundvolumes|briefs?|oral_arguments|dockets?|docketpdf|app\/details)(?:[/._-]|$)/i.test(
      path
    )
  )
    return;
  if (opinionIdentity(page)) return 'opinion';
  if (
    /\b(?:press release|news release|case summary|oral argument transcript|amicus curiae|petition for (?:a )?writ|(?:reply |opening |answering )?brief (?:of|for))\b/i.test(
      head.slice(0, 500)
    )
  )
    return;
  if (
    /(?:^|\.)(?:uscode\.house|govinfo)\.gov$/.test(address.hostname) &&
    /USCODE-|view\.xhtml/i.test(path) &&
    /§\s*\d/.test(head)
  )
    return 'statute';
  if (
    /\b(?:revised code|general statutes|codified laws|consolidated laws)\b/i.test(
      head
    ) &&
    /(?:codes?|legis|statutes?)/i.test(address.hostname) &&
    /\bsection\s+\d|§\s*\d/i.test(head)
  )
    return 'statute';
  if (
    /^(?:www\.)?govinfo\.gov$/.test(address.hostname) &&
    /^\/content\/pkg\/USREPORTS-\d+\/pdf\/USREPORTS-\d+-\d+\.pdf$/i.test(path)
  )
    return 'opinion';
  if (
    /court|\.uscourts\./i.test(address.hostname) &&
    /\b(?:supreme court|court of appeals|district court|appellate court|judicial court)\b/i.test(
      head
    ) &&
    /\b(?:delivered the opinion|opinion of the court|per curiam|syllabus|filed|decided|judgment|decision|cite as|slip opinion)\b/i.test(
      head
    )
  )
    return 'opinion';
  return;
}

function codeAuthority(row: ResearchSource, issue: string): Authority {
  return {
    ...row,
    key: row.url,
    kind: 'statute',
    issues: [issue],
    providers: [],
    origin: ['web'],
    posture: 'neutral',
    weight: 'persuasive',
    validity: {
      status: 'unchecked',
      reasons: ['Statutory text only. Check currency and amendments.'],
    },
  };
}

/** Consumes the outward, privacy-screened public query only. No project,
 * model, private instructions or chat memory can generate a fresh query. */
export async function openWebResearch(
  question: string,
  deps: EngineDeps,
  memory?: ResearchHints,
  analyzeStatute = false
): Promise<DirectedResult> {
  const trace: ResearchTraceStep[] = [];
  const gaps: string[] = [];
  const authorities: Authority[] = [];
  const background: WebFinding[] = [];
  const failedHosts = new Set<string>();
  const output = {
    authorities,
    background,
    gaps,
    trace,
    failedHosts: [] as string[],
  };
  const clean = question.replace(/[\n\t\r]+/g, ' ').trim();
  if (!clean || clean.length > 2000 || unsafePublicQuery(clean)) {
    gaps.push(
      'Only public legal terms or a public docket number can be searched. Remove private information.'
    );
    trace.push(
      traceStep('decompose', 'Private or invalid public query', 'skipped')
    );
    return output;
  }

  const budget = researchBudget(clean);
  const jobs = researchJobs({
    ...deps,
    timeoutMs: Math.min(deps.timeoutMs ?? budget.ms, budget.ms),
    requestTimeoutMs: Math.min(deps.requestTimeoutMs ?? 22000, budget.ms),
  });
  const { isActive, research } = jobs.deps;
  const activity = (label: string) =>
    deps.onStep({ id: crypto.randomUUID(), label, status: 'running' });
  const court = supremeCourtDocket(clean);
  const docket =
    !!court ||
    /\b(?:dockets?|court records?|filings? (?:in|for|from)|case (?:no\.|number)\s*#?\d|pacer)\b/i.test(
      clean
    );
  const sites = researchSites(clean);
  const sections = requestedSections(clean).filter(
    (row, i, all) =>
      all.findIndex(
        item =>
          item.title === row.title &&
          item.section === row.section &&
          item.subsection === row.subsection
      ) === i
  );
  const completeSections = new Set<string>();
  const directCode =
    !analyzeStatute &&
    sections.length === 1 &&
    /^(?:(?:please |find |show |me |check |look up |the |current |text |of )*)\d{1,2}\s+U\.?\s*S\.?\s*C\.?\s*§?\s*\d+[a-z-]*\d*(?:\([a-z0-9]+\))*[?.]?$/i.test(
      clean
    );
  const requested = requestedAuthorities(clean);
  const topic =
    requested[0] ?? (sections.length ? clean.slice(0, 150) : topicFor(clean));
  const words = keywords(clean);
  const courts = requestedJurisdictions(clean);
  const issues = detectResearchIssues(clean);
  const place =
    courts.find(item => !item.startsWith('U.S.')) ?? courts[0] ?? '';
  const seen = new Set<string>();
  const returned = new Set<string>();
  const contents = new Set<string>();
  const searched = new Set<string>();
  let reads = 0,
    successful = 0,
    failures = 0,
    unreadable = 0;
  let stop = 'No additional distinct searches planned.';
  trace.push(
    traceStep(
      'decompose',
      'Research scope',
      'done',
      [
        ...issues.map(issue => issue.label),
        ...courts,
        budget.searches +
          ' public searches and ' +
          budget.reads +
          ' page reads maximum',
      ].join(' · ')
    )
  );

  async function read(item: Candidate) {
    if (!isActive() || !research.webRead) return;
    const { row, task } = item;
    let reply = await research.webRead(row.url, crypto.randomUUID());
    // A transient transport failure on an exact request gets one fresh
    // attempt. Never retry a refusal, rate limit, challenge or cancellation.
    // Both attempts consume read budget, not an independent per-query quota.
    if (
      !reply.ok &&
      isActive() &&
      reads < budget.reads &&
      requested.some(cite => task.query.startsWith(cite)) &&
      /^(?:The public page could not be reached\.|A research request timed out\.|The source could not complete this request\.|ECONNRESET\b|ETIMEDOUT\b)/.test(
        reply.error
      )
    ) {
      reads++;
      activity('Retrying a public source');
      reply = await research.webRead(row.url, crypto.randomUUID());
    }
    if (!reply.ok || !reply.value.text?.trim()) {
      if (isActive()) failedHosts.add(new URL(row.url).hostname);
      unreadable++;
      return;
    }
    const page = reply.value;
    if (!isActive() || !allowsSite(page.url, sites)) return;
    const kind = webSourceKind(page.url);
    if ('excluded' in kind || !page.url.startsWith('https://')) return;
    if (
      court &&
      (page.url !== court.url ||
        !new RegExp('\\b' + court.number + '\\b').test(page.text))
    ) {
      gaps.push('The Court page did not confirm docket ' + court.number + '.');
      return;
    }
    const text = page.text.trim().slice(0, 300000);
    if (
      /^(?:sign in|access denied|404|captcha|search results|find a case)\b|\b(?:please enable javascript|verify you are human|Acrobat(?:®)? Reader|additional search filters)\b/i.test(
        text.slice(0, 1200)
      ) ||
      (task.docket && (text.length < 60 || kind.tier !== 'official'))
    )
      return;
    const docketNumber =
      task.docket &&
      /\b\d{1,2}[-:](?:\d{2}-)?(?:(?:cr|cv)-)?\d{1,7}\b/i.exec(task.query)?.[0];
    if (
      docketNumber &&
      !text.toLowerCase().includes(docketNumber.toLowerCase())
    )
      return;
    const cite = citations(text);
    const title = (page.title || row.title || new URL(page.url).hostname).slice(
      0,
      1000
    );
    const matches = overlap(words, text);
    const ownCitation = opinionIdentity(page);
    if (
      requested.length &&
      !requested.some(id => id === ownCitation || cite.includes(id))
    )
      return;
    if (
      !task.docket &&
      !(ownCitation && requested.includes(ownCitation)) &&
      !cite.some(id => task.query.includes(id)) &&
      (text.length < 60 || (words.length && !matches))
    )
      return;
    const parts =
      ownCitation?.includes(' U.S. ') && !task.docket
        ? separateOpinions(text, clean, page.incomplete)
        : [];
    const excerpt =
      parts[0]?.label === 'Plurality opinion'
        ? parts[0].excerpt
        : passage(
            court ? text.split(/\nAttorneys\s*\n/i)[0] : text,
            words,
            page.incomplete
          );
    const signature =
      (ownCitation ?? '') + ':' + excerpt.toLowerCase().replace(/\s+/g, ' ');
    const url = key(page.url);
    if (returned.has(url) || contents.has(signature)) return;
    returned.add(url);
    contents.add(signature);
    const primary =
      !task.docket && kind.tier === 'official' ? identify(page) : undefined;
    const concerns = [
      ...(kind.concern ? [kind.concern] : []),
      ...(page.incomplete ? ['The document was only partly readable.'] : []),
    ];
    const finding: WebFinding = {
      id: '',
      title,
      url: page.url,
      site: new URL(page.url).hostname,
      date: page.date,
      issue: task.label,
      reliability: kind.tier,
      docket: task.docket,
      reviewed: false,
      used: kind.tier !== 'commentary',
      cites: cite,
      concerns,
      excerpt,
      excerptKind: primary,
      incomplete: page.incomplete,
      pdfPages: page.pdfPages,
      citation: primary === 'opinion' ? ownCitation : undefined,
    };
    if (parts[0]?.label !== 'Plurality opinion') background.push(finding);
    for (const part of parts)
      background.push({
        ...finding,
        opinionPart: part.label,
        title: title + ' · ' + part.label,
        excerpt: part.excerpt,
      });
    successful++;
    return true;
  }

  async function wave(tasks: Task[], allowance?: number) {
    const searchWeb = research.webSearch;
    if (!isActive() || reads >= budget.reads || !searchWeb || !research.webRead)
      return;
    const pick: Task[] = [];
    for (const task of tasks) {
      const query = constrainQuery(task.query, sites, clean)
        .replace(/\s+/g, ' ')
        .trim();
      const id = query.toLowerCase();
      if (
        !query ||
        query.length > 300 ||
        searched.has(id) ||
        unsafePublicQuery(query) ||
        searched.size >= budget.searches
      )
        continue;
      searched.add(id);
      pick.push({ ...task, query });
    }
    if (!pick.length) return;
    activity(pick[0].label);
    const results = await Promise.all(
      pick.map(async task => {
        const slot = trace.length;
        trace.push(traceStep(task.step, task.label, 'skipped', task.query));
        const reply = await searchWeb(
          task.query,
          crypto.randomUUID(),
          task.docket ? 'docket' : 'web'
        );
        if (!reply.ok) failures++;
        trace[slot] = traceStep(
          task.step,
          task.label,
          !reply.ok ? 'failed' : reply.value.length ? 'done' : 'empty',
          task.query,
          reply.ok ? reply.value.length : 0
        );
        const candidates: Candidate[] = [];
        for (const row of reply.ok ? reply.value.slice(0, 20) : []) {
          if (!allowsSite(row.url, sites)) continue;
          const kind = webSourceKind(row.url);
          if ('excluded' in kind || !row.url.startsWith('https://')) continue;
          const host = new URL(row.url).hostname;
          if (
            /(^|\.)(courtlistener\.com|westlaw\.com|lexis\.com|lexisnexis\.com)$/.test(
              host
            )
          )
            continue;
          if (court && row.url !== court.url) continue;
          // Prefer the reporter's official locator to a decision citing it.
          // read() still checks identity against the opinion's own heading.
          const report = /\b(\d+) U\.S\. (\d+)\b/.exec(task.query);
          const exact =
            report &&
            /^(?:www\.)?govinfo\.gov$/.test(host) &&
            new URL(row.url).pathname.endsWith(
              '/USREPORTS-' + report[1] + '-' + report[2] + '.pdf'
            );
          const score =
            (exact ? 100 : 0) +
            { official: 20, established: 5, scholarly: 6, commentary: 0 }[
              kind.tier
            ] +
            overlap(words, row.title + ' ' + row.snippet) +
            Number(
              /supremecourt\.ohio\.gov\/rod\/docs\/pdf\/0\//.test(row.url) &&
                /\bohio\b/i.test(clean)
            ) *
              5 +
            (/\.pdf(?:$|\?)/i.test(row.url) ? 3 : 0) +
            (memory?.preferredHosts.includes(host) ? 1 : 0) +
            (memory?.leads.includes(key(row.url)) ? 2 : 0) -
            (failedHosts.has(host) ? 4 : 0);
          candidates.push({ row, task, score });
        }
        return candidates.sort((a, b) => b.score - a.score);
      })
    );
    // Round-robin avoids starving the contrary-authority lane when the first
    // query has a long list. Don't spend the entire budget on repeated URLs.
    const pool: Candidate[] = [];
    for (let n = 0; n < 20; n++)
      for (const candidates of results)
        if (candidates[n]) pool.push(candidates[n]);
    const target = Math.min(
      allowance ?? (court ? 1 : Math.max(3, pick.length * 2)),
      budget.reads - reads
    );
    if (isActive() && pool.length) activity('Reading public sources');
    let kept = 0;
    const limit = Math.min(allowance ?? target + 2, budget.reads - reads);
    let tried = 0;
    while (
      pool.length &&
      isActive() &&
      tried < limit &&
      reads < budget.reads &&
      kept < target
    ) {
      const pending = [];
      const size = Math.min(
        3,
        limit - tried,
        target - kept,
        budget.reads - reads
      );
      while (pool.length && pending.length < size) {
        const candidate = pool.shift();
        if (!candidate) break;
        const id = key(candidate.row.url);
        if (seen.has(id) || returned.has(id)) continue;
        seen.add(id);
        reads++;
        tried++;
        pending.push(read(candidate));
      }
      kept += (await Promise.all(pending)).filter(Boolean).length;
    }
  }

  async function code({
    title,
    section,
    subsection,
  }: (typeof sections)[number]) {
    if (!isActive()) return;
    // Long statutory records can be truncated around the requested
    // subsection. Only reuse a sibling lookup when the full text fits.
    const base = title + ' U.S.C. § ' + section;
    if (completeSections.has(base)) return;
    const id = base + subsection;
    activity('Reading the U.S. Code');
    // The federalStatute route is a dedicated public statutory text fetch.
    // IPC rejects any non-section query before an opinion provider can run.
    const slot = trace.length;
    trace.push(
      traceStep('statute-lookup', 'Reading the U.S. Code', 'skipped', id)
    );
    const reply = await research.search(
      { id: 'usc', name: 'U.S. Code', federalStatute: true },
      id,
      crypto.randomUUID(),
      false,
      0
    );
    const source =
      reply.ok &&
      reply.value.sources.find(row => {
        const matched = exactUSCodeSection(row.citation || row.title);
        return (
          matched?.title === title &&
          matched.section === section &&
          row.excerptKind === 'statute' &&
          !!row.excerpt?.trim() &&
          URL.canParse(row.url) &&
          row.url.startsWith('https://')
        );
      });
    trace[slot] = traceStep(
      'statute-lookup',
      'Reading the U.S. Code',
      source ? 'done' : reply.ok ? 'empty' : 'failed',
      id
    );
    if (source) {
      if (!source.incomplete) completeSections.add(base);
      authorities.push(codeAuthority(source, id));
      returned.add(key(source.url));
    } else
      gaps.push(
        'The complete statutory text of ' +
          id +
          ' could not be confirmed by direct lookup.'
      );
  }

  function leads() {
    if (requested.length) return [];
    const own = new Set(background.map(item => item.citation));
    const weight = new Map<string, number>();
    for (const item of background) {
      for (const name of item.cites) {
        if (own.has(name)) continue;
        const score =
          (item.excerptKind ? 3 : 1) + (/ U\.S\. /.test(name) ? 1 : 0);
        weight.set(name, (weight.get(name) ?? 0) + score);
      }
    }
    return [...weight.keys()].sort(
      (a, b) =>
        (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || a.localeCompare(b)
    );
  }

  const lookup = (query: string): Task => ({
    step: 'citation-snowball',
    label: 'Following cited decisions',
    query,
  });
  const task = (
    query: string,
    label = 'Searching for controlling decisions'
  ): Task => ({
    query,
    label,
    step: 'initial-search',
  });
  async function investigate() {
    if (directCode && !sites.length) await code(sections[0]);
    if (directCode && authorities.length) {
      stop = 'Direct section lookup only. No case treatment search.';
      return;
    }
    if (!research.webSearch || !research.webRead) {
      gaps.push('Public web search is unavailable.');
      stop = 'The search connection was unavailable.';
      return;
    }
    if (docket) {
      await wave([{ ...task(clean, 'Checking court records'), docket: true }]);
      if (!background.length)
        gaps.push(
          'No readable official docket was confirmed. This does not establish that a filing or case is absent.'
        );
      stop = 'Docket lookup only.';
      return;
    }
    if (directCode) {
      await wave([
        task(clean + ' site:gov', 'Checking official statutory sources'),
      ]);
      stop = 'Searched for the missing statutory provision.';
      return;
    }

    // Each requested opinion starts its own search → read pipeline. A
    // blocked provider cannot hold completed siblings behind a wave barrier.
    // Reserve one read per exact search before spending any on broad queries.
    const targets = courts.length ? courts : [''];
    const byCourt = targets.map(target =>
      task(target + ' ' + topic + ' opinion site:gov')
    );
    if (requested.length) {
      await Promise.all(
        requested
          .slice(0, budget.searches)
          .map(cite => wave([task(cite, 'Looking up ' + cite)], 1))
      );
      if (!isActive()) return;
      const missing = requested.filter(
        id => !background.some(item => item.citation === id)
      );
      // A closed comparison of identified opinions needs their actual text.
      // Continue broader treatment work if requested or if any source is missing.
      if (
        requested.length > 1 &&
        !missing.length &&
        !sections.length &&
        !courts.some(court => !court.startsWith('U.S.')) &&
        requested.every(cite =>
          background.some(
            item => item.citation === cite && item.excerptKind === 'opinion'
          )
        ) &&
        !/\b(?:other cases|contrary|adverse|negative|later|subsequent|overrul\w*|treatment|still good|current|validity|additional|citing|history)\b/i.test(
          clean
        )
      ) {
        stop =
          'Retrieved the requested opinions. Subsequent treatment was not checked.';
        return;
      }
      await wave([
        ...missing.map(cite =>
          task(cite + ' filetype:pdf court opinion', 'Looking for ' + cite)
        ),
        ...byCourt.slice(0, 2),
      ]);
    } else {
      await wave([
        task(clean.length <= 150 ? clean : place + ' ' + topic),
        ...byCourt.slice(0, 2),
      ]);
    }
    if (!isActive()) return;

    const first = successful;
    const citations = leads();
    const strongest = requested[0] ?? citations[0];
    const narrow = [place, topic].filter(Boolean).join(' ');
    const challenges = [
      task(
        narrow + ' denied distinguished exceptions',
        'Looking for contrary authority'
      ),
      ...(requested.length ? requested : [strongest ?? narrow]).map(cite => ({
        query:
          cite + ' overruled abrogated limited subsequent decisions site:gov',
        label: 'Checking later treatment',
        step: 'treatment-check' as const,
      })),
    ];
    if (
      !requested.length &&
      strongest &&
      !searched.has(strongest.toLowerCase())
    )
      challenges.push(lookup(strongest));
    else if (!background.some(row => row.excerptKind))
      challenges.push(
        task(
          topic + ' filetype:pdf court opinion',
          'Trying alternative public sources'
        )
      );
    await wave(challenges);
    if (!isActive()) return;
    if (!successful && failures === searched.size) {
      stop = 'Public searches repeatedly failed.';
      return;
    }

    // Look for gaps revealed by the first two rounds. Only fresh leads
    // warrant another pass once both sides and later treatment were sought.
    const refine: Task[] = [];
    for (const citation of leads())
      if (
        !searched.has(citation.toLowerCase()) &&
        !refine.some(t => t.query === citation)
      ) {
        refine.push(lookup(citation));
        if (refine.length >= 2) break;
      }
    for (const target of targets.slice(2))
      refine.push(task(target + ' ' + topic + ' opinion site:gov'));
    for (const issue of issues) {
      if (issue.queryTerms)
        refine.push({
          step: 'refined-search',
          label: 'Checking ' + issue.label,
          query:
            place +
            ' ' +
            issue.queryTerms +
            ' ' +
            keywords(topic).slice(0, 3).join(' '),
        });
    }
    if (!background.some(item => item.excerptKind))
      refine.unshift({
        step: 'refined-search',
        label: 'Seeking primary sources',
        query: topic + ' site:uscourts.gov',
      });
    if (first === successful && !refine.length) {
      stop = 'No new readable sources or citation leads.';
      return;
    }
    for (
      let round = 0;
      round < 3 &&
      isActive() &&
      searched.size < budget.searches &&
      reads < budget.reads;
      round++
    ) {
      if (!refine.length) break;
      const prior = successful;
      await wave(refine.splice(0, 3));
      if (prior === successful) {
        stop = 'Further searches yielded no new readable material.';
        break;
      }
      const fresh = leads().find(
        cite =>
          !searched.has(cite.toLowerCase()) &&
          !refine.some(task => task.query === cite)
      );
      if (fresh) refine.push(lookup(fresh));
    }
  }

  try {
    // The dedicated Code connector and the public web have separate queues.
    // Respect explicit site allowlists by routing all such requests via web.
    const lookups =
      directCode || sites.length ? [] : sections.slice(0, budget.searches);
    if (!sites.length && sections.length > budget.searches)
      gaps.push(
        'The statutory lookup budget did not cover every requested section.'
      );
    const lookupSections = async () => {
      for (const section of lookups) {
        if (!isActive()) break;
        await code(section);
      }
    };
    await Promise.all([lookupSections(), investigate()]);
    const order = (id?: string) => {
      const index = id ? requested.indexOf(id) : -1;
      return index === -1 ? requested.length : index;
    };
    if (!isActive()) stop = 'Research stopped before all checks finished.';
    else if (reads >= budget.reads || searched.size >= budget.searches)
      stop = 'Research reached the configured search or page limit.';
    if (failures)
      gaps.push(
        failures +
          (failures === 1
            ? ' public search failed.'
            : ' public searches failed.')
      );
    if (unreadable)
      gaps.push(
        unreadable +
          (unreadable === 1
            ? ' public page could not be read.'
            : ' public pages could not be read.')
      );
    if (background.some(item => item.concerns.length))
      gaps.push(...new Set(background.flatMap(item => item.concerns).sort()));
    // Prefer decisions a number of independently retrieved opinions cite.
    // Court archives also contain lower-court cases at the same hostname.
    const scores = new Map<string, number>();
    for (const item of background) {
      const cite = item.citation;
      const referred = cite
        ? background.filter(
            page =>
              page !== item &&
              page.excerptKind === 'opinion' &&
              page.cites.includes(cite)
          ).length
        : 0;
      const stateYear =
        /supremecourt\.ohio\.gov\/rod\/docs\/pdf\/0\/(\d{4})\//.exec(
          item.url
        )?.[1];
      const local = stateYear && /\bohio\b/i.test(clean) ? 10 : 0;
      const reportYear = cite?.includes(' U.S. ')
        ? /Cite as:\s*\d+\s+U\.?\s*S\.?\s+\d+\s*\((\d{4})\)/i.exec(
            item.excerpt ?? ''
          )?.[1]
        : undefined;
      const year = Number(reportYear ?? stateYear);
      const age = new Date(deps.now?.() ?? Date.now()).getFullYear() - year;
      const recency = age >= 0 ? Math.max(0, 14 - age / 2) : 0;
      const score =
        (cite?.includes(' U.S. ') ? 10 : 0) +
        local +
        recency +
        Math.min(10, referred * 2) +
        (cite && requested.includes(cite) ? 100 : 0) +
        (item.excerptKind ? 30 : 0) +
        (item.reliability === 'official' ? 5 : 0) +
        overlap(words, item.excerpt ?? '');
      scores.set(item.url, Math.max(scores.get(item.url) ?? 0, score));
    }
    background.sort(
      (a, b) =>
        order(a.citation) - order(b.citation) ||
        (scores.get(b.url) ?? 0) - (scores.get(a.url) ?? 0) ||
        a.url.localeCompare(b.url)
    );
    background.forEach((item, index) => {
      item.id = 'W' + (index + 1);
    });
    const primary =
      new Set(background.filter(item => item.excerptKind).map(item => item.url))
        .size + authorities.length;
    for (const cite of requested)
      if (!background.some(page => page.citation === cite))
        gaps.push(
          'The original opinion for ' +
            cite +
            ' was not independently identified.'
        );
    if (!docket && !primary)
      gaps.push(
        'No primary legal text was identified. This does not establish an absence of relevant law.'
      );
    trace.push(
      traceStep(
        'coverage',
        'Research coverage',
        !isActive() ? 'skipped' : primary || successful ? 'done' : 'empty',
        searched.size +
          ' web searches · ' +
          successful +
          ' distinct pages kept from ' +
          reads +
          ' attempts · ' +
          primary +
          ' primary texts. ' +
          stop,
        primary
      )
    );
    gaps.push(...jobs.notices);
    output.failedHosts = [...failedHosts].sort();
    return output;
  } finally {
    jobs.close();
  }
}
