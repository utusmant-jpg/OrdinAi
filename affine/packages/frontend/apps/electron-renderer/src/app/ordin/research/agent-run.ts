import {
  exactUSCodeSection,
  type ResearchProvider,
  type ResearchSource,
  type ResearchTraceStep,
  supremeCourtDocket,
} from '@affine/electron/ordin-research';

import { type Bot, researchSource } from '../workspace-state';
import { type DirectedResult, openWebResearch } from './director';
import { type EngineDeps, runResearch } from './engine';
import type { ResearchHints } from './memory';
import { researchJobs } from './research-jobs';
import { type ResearchClaim, synthesizeResearch } from './synthesis';
import type { ResearchPlan } from './types';

/** Only the public web lane can broaden a sanitized question. Explicit
 * source selections continue to receive a single approved query. */
export async function searchAsAgent(
  question: string,
  bot: Bot,
  sources: ResearchProvider[],
  web: boolean,
  signal: AbortSignal,
  onStep: (text: string) => void,
  model?: EngineDeps['model'],
  projectId?: string,
  memory?: ResearchHints,
  context?: string,
  task = question
): Promise<{
  sources: ResearchSource[];
  answer?: string;
  summarized?: boolean;
  notice?: string;
  background?: string;
  trace?: ResearchTraceStep[];
  claims?: ResearchClaim[];
  failedHosts?: string[];
}> {
  const research = window.ordinResearch;
  if (
    !research ||
    signal.aborted ||
    bot.off ||
    !question.trim() ||
    question.length > 2000
  )
    return {
      sources: [],
      notice: signal.aborted
        ? 'Research stopped.'
        : 'Check the approved research question and enabled sources.',
    };
  const approved = [...new Set(sources)];
  const plan: ResearchPlan = {
    mode: 'question',
    question,
    courts: [],
    jurisdiction: bot.jurisdiction,
    sources: approved,
    web,
    issues: [
      {
        id: 'approved',
        title: 'Approved query',
        queries: [question],
        statutes: exactUSCodeSection(question) ? [question] : [],
        adverse: [],
        suggested: [],
        web: web ? [question] : [],
      },
    ],
  };
  const deps: EngineDeps = {
    research,
    projectId,
    signal,
    isActive: () => !signal.aborted,
    onStep: step => {
      if (!signal.aborted && step.status === 'running')
        onStep(step.label.replace(/ · Approved query$/, '') + '…');
    },
  };
  const result: DirectedResult =
    web && approved.length === 0
      ? await openWebResearch(
          question,
          deps,
          memory,
          /\b(?:apply|explain|why|whether|analy[sz]e|compare|interpret|cases?|penalty|exceptions?|does|amendments?|history|draft|argue|prove|scope|how|constitutional|if|can|could|would|is it|liability|defense|element[s]?)\b/i.test(
            task
          )
        )
      : await runResearch(plan, { ...deps, exactQueryOnly: true });
  if (signal.aborted) return { sources: [], notice: 'Research stopped.' };
  const rows = result.authorities
    .filter(item => URL.canParse(item.url) && /^https?:\/\//i.test(item.url))
    .map(
      (item): ResearchSource => ({
        title: item.title,
        url: item.url,
        citation: item.citation,
        court: item.court,
        date: item.date,
        publisher: item.publisher ?? new URL(item.url).hostname,
        excerpt: item.excerpt,
        edition: item.edition,
        incomplete: item.incomplete,
        excerptKind: item.excerptKind,
        holding: item.holding,
        pinpoints: item.pinpoints,
        keyCite: item.keyCite,
        treatment: item.treatment ?? item.validity.reasons.join(' '),
        treatmentStatus:
          item.validity.status === 'unchecked'
            ? 'unverified'
            : item.validity.status === 'good'
              ? 'good-law'
              : item.validity.status,
        posture: item.posture,
        weight:
          item.kind === 'statute'
            ? 'unverified'
            : item.weight === 'binding'
              ? 'controlling'
              : 'persuasive',
      })
    );
  const background: string[] = [];
  for (const page of result.background) {
    if (!page.used || !page.excerpt) {
      if (page.docket && page.reason?.startsWith('Could not be read'))
        background.push(
          'Unverified court link. The page could not be read: ' + page.url
        );
      continue;
    }
    if (
      (page.docket || page.reliability === 'official') &&
      !rows.some(
        row =>
          row.url === page.url &&
          (!page.opinionPart || row.excerpt === page.excerpt)
      )
    ) {
      rows.push({
        title: page.title,
        url: page.url,
        publisher: page.site,
        excerpt: page.excerpt,
        excerptKind: page.excerptKind,
        incomplete: page.incomplete,
        pdfPages: page.pdfPages,
        citation: page.citation,
        date: page.date,
        weight: 'unverified',
        posture: 'unverified',
        treatmentStatus: 'unverified',
        treatment:
          page.excerptKind === 'opinion'
            ? 'Opinion text. Subsequent treatment is unconfirmed.'
            : page.docket
              ? 'Court record. Verify the filing on the original docket.'
              : 'Public page. Verify the original before relying on it.',
      });
    }
  }
  const readable = rows.filter(researchSource).slice(0, 40);
  if (readable.length !== rows.length)
    result.gaps.unshift(
      'Only the first 40 compatible source records can be saved in this reply.'
    );
  rows.splice(0, rows.length, ...readable);
  const court = supremeCourtDocket(question);
  const trace = result.trace ?? [];
  let summary: Awaited<ReturnType<typeof synthesizeResearch>> = {
    summarized: false,
  };
  const officialDocket = court && rows.findIndex(row => row.url === court.url);
  const docketText =
    court && typeof officialDocket === 'number' && officialDocket >= 0
      ? docketProceedings(
          rows[officialDocket],
          court.number,
          officialDocket + 1,
          task
        )
      : undefined;
  if (docketText) summary = { answer: docketText, summarized: false };
  else if (rows.length && !signal.aborted) {
    const jobs = researchJobs({
      ...deps,
      model,
      // Both proposal and independent review need their own model window.
      // The bridge remains cancellable while the main chat is free.
      timeoutMs: 245000,
    });
    try {
      summary = await synthesizeResearch({
        question: task,
        rows,
        model: jobs.deps.model,
        isActive: jobs.deps.isActive,
        onStep,
        context,
      });
      result.gaps.push(...jobs.notices);
    } catch {
      result.gaps.unshift('The source review could not finish.');
    } finally {
      jobs.close();
    }
    trace.push({
      step: 'synthesis',
      label: 'Check statements against retrieved passages',
      status: summary.summarized ? 'done' : model ? 'empty' : 'skipped',
      results: summary.claims?.length,
      detail: summary.notice?.slice(0, 1024),
    });
  }
  if (signal.aborted) return { sources: [], notice: 'Research stopped.' };
  const notice = [
    ...new Set([summary.notice, ...result.gaps].filter(Boolean)),
  ].join(' ');
  const answer =
    court && web && !rows.length
      ? 'I couldn’t verify docket ' +
        court.number +
        ' on the U.S. Supreme Court website. Check the original docket at ' +
        court.url
      : summary.answer;
  return {
    sources: rows,
    answer,
    trace,
    failedHosts: result.failedHosts,
    claims: summary.claims,
    ...(summary.summarized ? { summarized: true } : {}),
    ...(notice ? { notice } : {}),
    ...(background.length
      ? { background: background.join('\n\n').slice(0, 6000) }
      : {}),
  };
}

// A docket is a chronology, not an opinion. Preserve the Court's own
// descriptions, including later orders. Exclude the attorney directory.
function docketProceedings(
  row: ResearchSource,
  number: string,
  ref: number,
  task: string
) {
  const words = [
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
  ];
  const order = task.match(
    /\b(first|earliest|last|latest|most recent|newest)\s+(?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:most recent\s+)?)?(entr(?:y|ies)|filings?|events?|proceedings?|orders?)\b/i
  );
  const earliest = order && /first|earliest/i.test(order[1]);
  const count = order?.[2]?.toLowerCase();
  const requested = count
    ? Number(count) || words.indexOf(count) + 1
    : order && /^(entry|filing|event|order)$/i.test(order[3])
      ? 1
      : /\ball (?:entries|events|proceedings|filings)\b/i.test(task)
        ? Infinity
        : 3;
  if (requested < 1) return;
  const body = row.excerpt;
  if (!body || row.incomplete || body.includes('[…]') || !body.includes(number))
    return;
  const section = body.split(/\nProceedings and Orders\s*\n/i)[1];
  if (!section) return;
  const entries = section
    .split(
      /\n(?=(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2} \d{4}\s*\n)/
    )
    .map(text => text.split('\n').map(line => line.trim()))
    .filter(
      ([date, line]) =>
        /^[A-Z][a-z]{2} \d{1,2} \d{4}$/.test(date) &&
        line &&
        !/[<>[\]@]|https?:/i.test(line)
    );
  if (!entries.length) return;
  return [
    'U.S. Supreme Court docket ' +
      number +
      (earliest
        ? ' · First entries on the retrieved docket'
        : ' · Last entries on the retrieved docket'),
    ...(earliest
      ? entries.slice(0, requested)
      : entries.slice(-requested).reverse()
    ).map(([date, entry]) => date + ' — ' + entry + ' [R' + ref + ']'),
    ...(order && entries.length < requested
      ? [
          'The retrieved docket contains only ' +
            entries.length +
            ' dated entries.',
        ]
      : []),
  ].join('\n\n');
}
