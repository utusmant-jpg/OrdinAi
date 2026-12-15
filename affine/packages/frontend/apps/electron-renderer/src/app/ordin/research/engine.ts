import type {
  ModelBridge,
  ModelSelection,
} from '@affine/electron/ordin-models';
import {
  exactUSCodeSection,
  optionalSourceSkipped,
  type ResearchBot,
  type ResearchBridge,
  type ResearchProvider,
  researchProviderDefinition,
  type ResearchSource,
} from '@affine/electron/ordin-research';

import { researchJobs } from './research-jobs';
import type {
  Authority,
  AuthorityKind,
  AuthorityWeight,
  ResearchIssue,
  ResearchPlan,
  ResearchStep,
  WebFinding,
} from './types';
import { assessValidity, type ValidityStatus, worse } from './validity';
import {
  webReliabilityLabel,
  webResearch,
  type WebWarning,
} from './web-research';

/**
 * Legal research in rounds, each widening what the last could miss, then
 * checking everything it keeps:
 *
 * 1. Every issue is searched in several wordings on every source turned on,
 *    plus searches for authority against counsel and the statutes and rules
 *    the plan names. The planner may also name authorities it expects to
 *    matter; each is looked up like any other and kept only if a source
 *    returns it.
 * 2. The opinions read are followed: an authority cited by two or more of
 *    them is looked up too.
 * 3. Web research (when on) searches the open web for articles, law
 *    reviews and court pages, keeps the reliable ones as background, and
 *    looks up the authorities they cite in the legal sources. A gap check
 *    then asks what important authority is still missing and looks that up.
 * 4. Every authority kept is checked on a citator's own page where one is
 *    connected (KeyCite on Westlaw, Shepard's on Lexis+), and public sources
 *    are searched for later opinions treating it. Nothing found is dropped:
 *    each is labelled good, caution, negative or not checked by fixed rules.
 * 5. The memo is written from that list alone and cites nothing else.
 *
 * What could not be searched or checked is listed as a gap, never hidden.
 */

const SOURCE_LABEL: Record<ResearchProvider, string> = {
  westlaw: researchProviderDefinition('westlaw').label,
  lexis: researchProviderDefinition('lexis').label,
  courtlistener: researchProviderDefinition('courtlistener').label,
};
/** Results opened and read in full per search, by source. */
const DEEP_READ: Record<ResearchProvider, number> = {
  westlaw: 5,
  lexis: 3,
  courtlistener: 3,
};
/** Authorities checked on a citator per run; the rest are listed as a gap. */
export const CHECK_LIMIT = 60;
/** Cited authorities followed per run; the rest are listed as a gap. */
const FOLLOW_LIMIT = 20;

export type EngineDeps = {
  research: Pick<ResearchBridge, 'search' | 'verify'> &
    Partial<Pick<ResearchBridge, 'webSearch' | 'webRead' | 'cancel'>>;
  /** The chat model, for planning, the gap check and the memo. */
  model?: {
    bridge: Pick<ModelBridge, 'send'> & Partial<Pick<ModelBridge, 'cancel'>>;
    selection: ModelSelection;
  };
  projectId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  requestTimeoutMs?: number;
  /** Single-query approval from conversation. No generated or follow-up queries. */
  exactQueryOnly?: boolean;
  onFound?: (count: number) => void;
  isActive: () => boolean;
  onStep: (step: ResearchStep) => void;
  onAuthorities?: (authorities: Authority[]) => void;
  now?: () => number;
};

// ---------- Citations ----------

const reporter =
  /\b(\d{1,4})\s+((?:[A-Z][A-Za-z.]*\s?){1,4}(?:\d[a-z]{1,2})?)\s+(\d{1,5})\b/;
const neutral = /\b(\d{4})-([A-Z][A-Za-z]+)-(\d{1,6})\b/;
const westlawCite = /\b(\d{4})\s+WL\s+(\d+)\b/i;

/** A stable key for an authority: its reporter citation, else its link. */
export function authorityKey(source: {
  citation?: string;
  title?: string;
  url: string;
}) {
  const text = [source.citation, source.title].filter(Boolean).join(' ');
  const hit =
    westlawCite.exec(text) ?? neutral.exec(text) ?? reporter.exec(text);
  if (hit)
    return hit
      .slice(1)
      .join(' ')
      .toLowerCase()
      .replace(/[\s.]+/g, '');
  // Multiple statutes on a single host may use one path with the
  // section encoded only in the query. Keep that part of the identity.
  return source.url.replace(/#.*$/, '');
}
function kindOf(source: ResearchSource): AuthorityKind {
  if (source.excerptKind === 'statute') return 'statute';
  const text = source.title + ' ' + (source.citation ?? '');
  if (
    /§|\bU\.?S\.?C\b|\bRev(?:ised)?\.? ?Code\b|\bStat(?:utes?)?\.|\bR\.C\./i.test(
      text
    )
  )
    return 'statute';
  if (/\b(?:Rule|R\.)\s*(?:Crim|Civ|Evid|App)\b|\bFed\.\s?R\./i.test(text))
    return 'rule';
  return 'case';
}

const states = [
  'Alabama',
  'Alaska',
  'Arizona',
  'Arkansas',
  'California',
  'Colorado',
  'Connecticut',
  'Delaware',
  'Florida',
  'Georgia',
  'Hawaii',
  'Idaho',
  'Illinois',
  'Indiana',
  'Iowa',
  'Kansas',
  'Kentucky',
  'Louisiana',
  'Maine',
  'Maryland',
  'Massachusetts',
  'Michigan',
  'Minnesota',
  'Mississippi',
  'Missouri',
  'Montana',
  'Nebraska',
  'Nevada',
  'New Hampshire',
  'New Jersey',
  'New Mexico',
  'New York',
  'North Carolina',
  'North Dakota',
  'Ohio',
  'Oklahoma',
  'Oregon',
  'Pennsylvania',
  'Rhode Island',
  'South Carolina',
  'South Dakota',
  'Tennessee',
  'Texas',
  'Utah',
  'Vermont',
  'Virginia',
  'Washington',
  'West Virginia',
  'Wisconsin',
  'Wyoming',
];
const ordinals = [
  'First',
  'Second',
  'Third',
  'Fourth',
  'Fifth',
  'Sixth',
  'Seventh',
  'Eighth',
  'Ninth',
  'Tenth',
  'Eleventh',
];

/**
 * How much an authority binds this matter.
 *
 * A state matter: the U.S. Supreme Court and the state's highest court
 * (or its highest criminal court) bind; the state's courts of appeals and
 * other courts are same-state, which trial courts there usually follow and
 * which rank ahead of anything from outside the state; federal circuit
 * decisions do not bind state courts and are persuasive.
 *
 * A federal matter (a circuit, or "federal"): the U.S. Supreme Court and
 * that circuit bind; everything else is persuasive.
 *
 * Statutes and rules of the matter's state, or federal law, bind.
 */
export function weightOf(
  kind: AuthorityKind,
  court: string | undefined,
  jurisdiction: string | undefined,
  circuit: string | undefined
): AuthorityWeight {
  const text = (court ?? '').toLowerCase();
  const place = jurisdiction?.trim().toLowerCase();
  const federal = !!place && /circuit|^federal$/.test(place);
  const sameState =
    !!place &&
    !federal &&
    new RegExp(
      (place === 'virginia' ? '(?<!west )' : '') +
        '\\b' +
        place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
        '\\b'
    ).test(text);
  if (kind !== 'case')
    return !court || !place || sameState || /u\.s\.c|federal/.test(text)
      ? 'binding'
      : 'persuasive';
  if (
    /supreme court of the united states|u\.s\. supreme court|^united states supreme court/.test(
      text
    )
  )
    return 'binding';
  if (sameState) {
    // Texas and Oklahoma's highest criminal courts; elsewhere a "court of
    // criminal appeals" (Tennessee, Alabama) is an intermediate court.
    const highest =
      /supreme|court of appeals of new york|new york court of appeals|court of appeals of maryland/.test(
        text
      ) ||
      (/court of criminal appeals/.test(text) &&
        (place === 'texas' || place === 'oklahoma'));
    if (
      highest &&
      !/appellate division|appellate term|supreme court,? [a-z ,]*county/.test(
        text
      )
    )
      return 'binding';
    return 'same-state';
  }
  if (federal && circuit) {
    const number = ordinals.findIndex(word =>
      circuit.toLowerCase().startsWith(word.toLowerCase())
    );
    if (
      number >= 0 &&
      (text.includes(circuit.toLowerCase()) ||
        new RegExp('\\b' + (number + 1) + '(?:st|nd|rd|th) cir').test(text))
    )
      return 'binding';
  }
  return 'persuasive';
}

/** The federal circuit a state sits in, for weighing federal authority. */
export function circuitOf(jurisdiction?: string) {
  const map: Record<string, string> = {
    Maine: 'First',
    Massachusetts: 'First',
    'New Hampshire': 'First',
    'Rhode Island': 'First',
    Connecticut: 'Second',
    'New York': 'Second',
    Vermont: 'Second',
    Delaware: 'Third',
    'New Jersey': 'Third',
    Pennsylvania: 'Third',
    Maryland: 'Fourth',
    'North Carolina': 'Fourth',
    'South Carolina': 'Fourth',
    Virginia: 'Fourth',
    'West Virginia': 'Fourth',
    Louisiana: 'Fifth',
    Mississippi: 'Fifth',
    Texas: 'Fifth',
    Kentucky: 'Sixth',
    Michigan: 'Sixth',
    Ohio: 'Sixth',
    Tennessee: 'Sixth',
    Illinois: 'Seventh',
    Indiana: 'Seventh',
    Wisconsin: 'Seventh',
    Arkansas: 'Eighth',
    Iowa: 'Eighth',
    Minnesota: 'Eighth',
    Missouri: 'Eighth',
    Nebraska: 'Eighth',
    'North Dakota': 'Eighth',
    'South Dakota': 'Eighth',
    Alaska: 'Ninth',
    Arizona: 'Ninth',
    California: 'Ninth',
    Hawaii: 'Ninth',
    Idaho: 'Ninth',
    Montana: 'Ninth',
    Nevada: 'Ninth',
    Oregon: 'Ninth',
    Washington: 'Ninth',
    Colorado: 'Tenth',
    Kansas: 'Tenth',
    'New Mexico': 'Tenth',
    Oklahoma: 'Tenth',
    Utah: 'Tenth',
    Wyoming: 'Tenth',
    Alabama: 'Eleventh',
    Florida: 'Eleventh',
    Georgia: 'Eleventh',
  };
  const state = states.find(
    name => name.toLowerCase() === jurisdiction?.trim().toLowerCase()
  );
  if (state) return map[state] ? map[state] + ' Circuit' : undefined;
  // A federal matter names its circuit.
  const named = /^(\w+) circuit$/i.exec(jurisdiction?.trim() ?? '')?.[1];
  return named
    ? named[0].toUpperCase() + named.slice(1).toLowerCase() + ' Circuit'
    : undefined;
}

// ---------- Planning ----------

function parseJson(text: string): unknown {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return undefined;
  }
}
const strings = (value: unknown, max: number, length = 300) =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.replace(/\s+/g, ' ').trim().slice(0, length))
        .filter(Boolean)
        .slice(0, max)
    : [];

/** A plan built without a model: the question, worded a few ways. */
export function simplePlan(
  question: string,
  base: Omit<ResearchPlan, 'issues' | 'question'>
): ResearchPlan {
  const plain = question.replace(/\s+/g, ' ').trim();
  const terms = plain
    .replace(/[^\p{L}\p{N}\s§.-]/gu, ' ')
    .split(/\s+/)
    .filter(word => word.length > 3)
    .slice(0, 8);
  const statute = exactUSCodeSection(plain);
  return {
    ...base,
    question: plain,
    issues: [
      {
        id: 'i1',
        title: plain.slice(0, 200),
        queries: [
          ...new Set([
            plain.slice(0, 300),
            terms.join(' '),
            terms.slice(0, 4).join(' '),
          ]),
        ].filter(Boolean),
        statutes: statute
          ? [statute.title + ' U.S.C. § ' + statute.section]
          : [],
        suggested: [],
        adverse: terms.length ? [terms.slice(0, 4).join(' ') + ' denied'] : [],
      },
    ],
  };
}

const planSystem = [
  'You plan legal research for criminal defense counsel. The goal is to miss nothing: every controlling and important case, statute and court rule, for and against counsel.',
  'Split the question into its legal issues. For each issue give 3 to 6 searches worded differently (plain terms, the doctrine’s name, a terms-and-connectors search), the statutes and court rules to look up by citation, the cases you expect to control or matter (name and citation if you know it; each will be looked up and checked, so include any you think likely), 1 to 3 searches for authority against counsel’s position, and 1 to 3 general web searches for articles, law reviews and court or bar pages on the issue (legal terms only, never facts or names from the matter).',
  'Use the matter’s jurisdiction. In a state matter, the state’s courts of appeals decide most criminal appeals: expect and name their cases as well as the state’s highest court and the U.S. Supreme Court; federal circuit cases are persuasive there. In a federal matter, use its circuit. Do not invent facts about the matter.',
  'Reply with JSON only: {"issues":[{"title":"...","queries":["..."],"statutes":["..."],"suggested":["Terry v. Ohio, 392 U.S. 1 (1968)"],"adverse":["..."],"web":["..."]}]}',
].join('\n');

/** A research plan, from the chat model when one is set, else a simple one. */
export async function planResearch(
  question: string,
  base: Omit<ResearchPlan, 'issues' | 'question'>,
  model: EngineDeps['model']
): Promise<ResearchPlan> {
  const simple = simplePlan(question, base);
  if (!model) return simple;
  const user = [
    base.mode === 'support'
      ? 'Find authority supporting this proposition from counsel’s draft: ' +
        question
      : 'Research question: ' + question,
    base.jurisdiction ? 'Matter jurisdiction: ' + base.jurisdiction : '',
    base.playbook?.instructions
      ? 'Counsel’s standing instructions: ' + base.playbook.instructions
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  const result = await model.bridge
    .send(
      model.selection,
      [{ role: 'user', content: planSystem + '\n\n' + user }],
      crypto.randomUUID()
    )
    .catch(() => undefined);
  const parsed = result?.ok ? parseJson(result.value.text) : undefined;
  const issues = (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { issues?: unknown }).issues)
      ? (parsed as { issues: unknown[] }).issues
      : []
  )
    .slice(0, 8)
    .map((raw, index): ResearchIssue | undefined => {
      if (!raw || typeof raw !== 'object') return undefined;
      const item = raw as Record<string, unknown>;
      const title =
        typeof item.title === 'string' ? item.title.trim().slice(0, 300) : '';
      const queries = strings(item.queries, 8);
      if (!title || !queries.length) return undefined;
      return {
        id: 'i' + (index + 1),
        title,
        queries,
        statutes: strings(item.statutes, 8, 200),
        suggested: strings(item.suggested, 12, 200),
        adverse: strings(item.adverse, 4),
        ...(strings(item.web, 3).length ? { web: strings(item.web, 3) } : {}),
      };
    })
    .filter((item): item is ResearchIssue => !!item);
  return issues.length
    ? { ...base, question: question.trim(), issues }
    : simple;
}

// ---------- Running ----------

type Found = ResearchSource & {
  provider: ResearchProvider;
  issue: string;
  origin: Authority['origin'][number];
};

function botFor(plan: ResearchPlan, provider: ResearchProvider): ResearchBot {
  if (provider === 'courtlistener')
    return {
      id: 'general',
      name: 'General',
      provider,
      ...(plan.courts.length ? { courtId: plan.courts.join(' ') } : {}),
      ...(plan.jurisdiction && !plan.courts.length
        ? { jurisdiction: plan.jurisdiction }
        : {}),
    };
  return {
    id: provider,
    name: SOURCE_LABEL[provider],
    provider,
    ...(plan.jurisdiction ? { jurisdiction: plan.jurisdiction } : {}),
  };
}

/** Every citation key a piece of text contains. */
export function citationKeys(text: string) {
  const keys = new Set<string>();
  for (const pattern of [westlawCite, neutral, reporter]) {
    const global = new RegExp(pattern.source, pattern.flags + 'g');
    for (const hit of text.matchAll(global))
      keys.add(
        hit
          .slice(1)
          .join(' ')
          .toLowerCase()
          .replace(/[\s.]+/g, '')
      );
  }
  return keys;
}
/** A case name without its court-and-year parenthetical, for matching. */
export function caseName(title: string) {
  return title
    .replace(/\s*\([^()]*\d{4}\)\s*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}
/**
 * The result that is the authority wanted: one sharing a citation with it
 * (in its citation, title or text), else one with the same case name.
 */
export function matchCitation(
  results: ResearchSource[],
  wanted: string,
  title?: string
) {
  const keys = citationKeys(wanted);
  if (keys.size) {
    // A case that merely cites the wanted opinion is not that opinion.
    // Allow an excerpt heading only where it starts with the actual title.
    return results.find(row => {
      const own = citationKeys(
        [row.citation, row.title].filter(Boolean).join(' ')
      );
      if (
        !own.size &&
        row.excerpt &&
        row.title &&
        row.excerpt.startsWith(row.title)
      ) {
        const heading = row.excerpt
          .slice(row.title.length)
          .match(/^\s*[,;]?\s*(\d+\s+[A-Z][\w. ]{0,25}\s+\d+)/);
        if (heading) for (const key of citationKeys(heading[1])) own.add(key);
      }
      return [...own].some(key => keys.has(key));
    });
  }
  const name = caseName(title ?? wanted.replace(/,.*$/, ''));
  if (name.length > 5) return results.find(row => caseName(row.title) === name);
  return undefined;
}

/**
 * Run a plan. Searches each source in its own lane (a provider runs one
 * search at a time), keeps everything found, follows citations, checks
 * each authority and returns them labelled, with the gaps said plainly.
 */
export async function runResearch(plan: ResearchPlan, input: EngineDeps) {
  const jobs = researchJobs(input);
  try {
    const result = await runPlan(plan, jobs.deps);
    result.gaps = [...new Set([...result.gaps, ...jobs.notices])];
    return result;
  } finally {
    jobs.close();
  }
}
async function runPlan(plan: ResearchPlan, deps: EngineDeps) {
  const gaps: string[] = [];
  const found = new Map<string, Found[]>();
  const statusOf = new Map<ResearchProvider, string>();
  const skipped = new Set<ResearchProvider>();
  let stepCount = 0;
  const step = (
    label: string,
    status: ResearchStep['status'] = 'running',
    detail?: string,
    id = 's' + ++stepCount
  ) => {
    deps.onStep({ id, label, status, ...(detail ? { detail } : {}) });
    return id;
  };
  const sources = [...new Set(plan.sources)];
  const subscription = sources.filter(
    (provider): provider is 'westlaw' | 'lexis' =>
      provider === 'westlaw' || provider === 'lexis'
  );
  if (!sources.length && !plan.web) {
    gaps.push(
      'No research source is turned on. Turn one on in Settings › Research.'
    );
    return {
      authorities: [] as Authority[],
      gaps,
      background: [] as WebFinding[],
    };
  }
  if (!subscription.length && sources.length)
    gaps.push(
      'No formal citator check was run. Review later decisions before relying on an authority.'
    );
  const add = (
    rows: ResearchSource[],
    extra: Omit<Found, keyof ResearchSource>
  ) => {
    for (const row of rows) {
      const key = authorityKey(row);
      const list = found.get(key) ?? [];
      if (
        !list.some(
          old =>
            old.url === row.url &&
            old.issue === extra.issue &&
            old.origin === extra.origin &&
            old.provider === extra.provider
        )
      ) {
        list.push({ ...row, ...extra });
        found.set(key, list);
      }
    }
    deps.onFound?.(found.size);
  };
  const search = async (
    provider: ResearchProvider,
    query: string,
    deep: number,
    bot: ResearchBot = botFor(plan, provider)
  ) => {
    if (
      skipped.has(provider) ||
      !deps.isActive() ||
      (deps.exactQueryOnly && query !== plan.question)
    )
      return [];
    const result = await deps.research
      .search(bot, query.slice(0, 2000), crypto.randomUUID(), true, deep)
      .catch(() => undefined);
    if (!deps.isActive()) return [];
    if (!result?.ok) {
      if (result?.error === optionalSourceSkipped) {
        if (!skipped.has(provider))
          gaps.push(SOURCE_LABEL[provider] + ' · ' + optionalSourceSkipped);
        skipped.add(provider);
        return [];
      }
      const reason = result ? result.error : 'it did not answer';
      const note =
        SOURCE_LABEL[provider] +
        ' could not search “' +
        query.slice(0, 80) +
        '”: ' +
        reason;
      if (!gaps.includes(note)) gaps.push(note);
      return [];
    }
    if (result.value.notice && !result.value.sources.length)
      statusOf.set(provider, result.value.notice);
    if (
      result.value.courtListenerBlocked &&
      result.value.notice &&
      result.value.sources.length
    )
      gaps.push(result.value.notice);
    return result.value.sources;
  };

  // Round 1: every issue, every wording, every source; adverse searches;
  // statutes and rules; the authorities the planner named.
  // Start approved web, docket, federal code and provider searches together.
  // Subsequent rounds that depend on these findings wait for the result.
  const webJob =
    plan.web && deps.isActive()
      ? webResearch(plan, deps, step).catch(() => ({
          findings: [],
          warnings: [],
          leads: [],
          gaps: ['Web research was interrupted. Other results were kept.'],
        }))
      : undefined;
  const codeBot: ResearchBot = {
    id: 'general',
    name: 'General',
    provider: 'courtlistener',
    federalStatute: true,
  };
  const codeQueries = sources.includes('courtlistener')
    ? [
        ...new Set(
          plan.issues
            .flatMap(i => i.statutes)
            .filter(item => exactUSCodeSection(item))
        ),
      ]
    : [];
  const statuteJob = (async () => {
    if (!codeQueries.length) return;
    const label = 'Looking up federal statutes';
    const id = step(label);
    let hits = 0;
    for (const query of codeQueries) {
      if (!deps.isActive()) break;
      const rows = await search('courtlistener', query, 0, codeBot);
      if (!rows.length) continue;
      hits++;
      for (const issue of plan.issues)
        if (issue.statutes.includes(query))
          add(rows.slice(0, 1), {
            provider: 'courtlistener',
            issue: issue.title,
            origin: 'suggested',
          });
    }
    step(
      label,
      !deps.isActive() ? 'skipped' : hits ? 'done' : 'empty',
      hits + ' of ' + codeQueries.length + ' found',
      id
    );
  })();
  const lanes = sources.map(async provider => {
    for (const issue of plan.issues) {
      if (!deps.isActive() || skipped.has(provider)) return;
      const label = SOURCE_LABEL[provider] + ' · ' + issue.title;
      const id = step(label);
      const failures = gaps.length;
      let count = 0;
      for (const query of new Set(issue.queries)) {
        if (!deps.isActive()) break;
        const rows = await search(provider, query, DEEP_READ[provider]);
        count += rows.length;
        add(rows, { provider, issue: issue.title, origin: 'search' });
      }
      for (const query of new Set(issue.adverse)) {
        if (!deps.isActive()) break;
        const rows = await search(
          provider,
          query,
          Math.min(2, DEEP_READ[provider])
        );
        count += rows.length;
        add(rows, { provider, issue: issue.title, origin: 'adverse' });
      }
      step(
        label,
        !deps.isActive() || skipped.has(provider)
          ? 'skipped'
          : count
            ? 'done'
            : gaps
                  .slice(failures)
                  .some(g => g.startsWith(SOURCE_LABEL[provider]))
              ? 'failed'
              : 'empty',
        skipped.has(provider)
          ? optionalSourceSkipped
          : SOURCE_LABEL[provider] +
              ' · ' +
              count +
              ' results from ' +
              (issue.queries.length + issue.adverse.length) +
              ' searches',
        id
      );
    }
  });
  const results = await Promise.allSettled([...lanes, statuteJob]);
  results.forEach((result, index) => {
    if (result.status === 'rejected')
      gaps.push(
        (sources[index] ? SOURCE_LABEL[sources[index]] : 'Federal statutes') +
          ' stopped unexpectedly. Other results were kept.'
      );
  });

  const lookup = async (
    wanted: string,
    issue: string,
    origin: Found['origin']
  ) => {
    const statute = exactUSCodeSection(wanted);
    if (statute && sources.includes('courtlistener')) {
      const rows = await search('courtlistener', wanted, 0, codeBot);
      if (rows.length) {
        add(rows.slice(0, 1), { provider: 'courtlistener', issue, origin });
        return true;
      }
    }
    // A citator source first: it returns the authority with its flag.
    for (const provider of [
      ...subscription,
      ...sources.filter(p => p === 'courtlistener'),
    ]) {
      const rows = await search(provider, wanted, 1);
      const hit = matchCitation(rows, wanted);
      if (hit) {
        add([hit], { provider, issue, origin });
        return true;
      }
    }
    return false;
  };

  const named = plan.issues.flatMap(issue => [
    ...issue.statutes.map(text => ({ text, issue: issue.title })),
    ...issue.suggested.map(text => ({ text, issue: issue.title })),
  ]);
  if (
    sources.length &&
    named.length &&
    !deps.exactQueryOnly &&
    deps.isActive()
  ) {
    const id = step('Looking up the statutes, rules and cases the plan named');
    let hits = 0;
    for (const item of named) {
      if (!deps.isActive()) break;
      if (await lookup(item.text, item.issue, 'suggested')) hits++;
      else
        gaps.push(
          '“' +
            item.text +
            '” was named in the plan but no source returned it, so it is not used.'
        );
    }
    step(
      'Looking up the statutes, rules and cases the plan named',
      hits ? 'done' : 'empty',
      hits + ' of ' + named.length + ' found',
      id
    );
  }

  // Web research: background, plus the authorities the pages cite.
  let background: WebFinding[] = [];
  let warnings: WebWarning[] = [];
  if (webJob) {
    const web = await webJob;
    background = web.findings;
    warnings = web.warnings;
    gaps.push(...web.gaps);
    // Leads already found by the legal searches need no lookup.
    const have = new Set<string>();
    const names = new Set<string>();
    for (const rows of found.values())
      for (const row of rows) {
        for (const key of citationKeys(
          [row.citation, row.title].filter(Boolean).join(' ')
        ))
          have.add(key);
        names.add(caseName(row.title));
      }
    const leads = web.leads.filter(lead => {
      const keys = [...citationKeys(lead.text)];
      return keys.length
        ? !keys.some(key => have.has(key))
        : !names.has(caseName(lead.text.replace(/,.*$/, '')));
    });
    if (
      !deps.exactQueryOnly &&
      sources.length &&
      leads.length &&
      deps.isActive()
    ) {
      const label = 'Looking up the authorities web pages cite';
      const id = step(label);
      let hits = 0;
      const missed: string[] = [];
      for (const lead of leads) {
        if (!deps.isActive()) break;
        if (await lookup(lead.text, lead.issue, 'web')) hits++;
        else missed.push(lead.text);
      }
      if (missed.length)
        gaps.push(
          missed.length +
            ' authorities named in web pages were not returned by a legal source, so they are not used: ' +
            missed.slice(0, 8).join('; ') +
            (missed.length > 8 ? '…' : '') +
            '.'
        );
      step(
        label,
        hits ? 'done' : 'empty',
        hits + ' of ' + leads.length + ' found',
        id
      );
    }
  }

  // Round 2: follow what the opinions read cite.
  const cited = new Map<
    string,
    { citation: string; count: number; issue: string }
  >();
  for (const rows of found.values()) {
    const counted = new Set<string>();
    for (const row of rows)
      for (const item of row.citedAuthorities ?? []) {
        const key = authorityKey({
          citation: item.citation,
          url: item.citation,
        });
        if (found.has(key) || counted.has(key)) continue;
        counted.add(key);
        const entry = cited.get(key) ?? {
          citation: item.citation,
          count: 0,
          issue: row.issue,
        };
        entry.count++;
        cited.set(key, entry);
      }
  }
  const follow = [...cited.values()]
    .filter(item => item.count >= 2)
    .sort((a, b) => b.count - a.count);
  if (!deps.exactQueryOnly && follow.length && deps.isActive()) {
    const id = step('Following authorities the opinions cite');
    let hits = 0;
    for (const item of follow.slice(0, FOLLOW_LIMIT)) {
      if (!deps.isActive()) break;
      if (await lookup(item.citation, item.issue, 'cited')) hits++;
    }
    if (follow.length > FOLLOW_LIMIT)
      gaps.push(
        follow.length -
          FOLLOW_LIMIT +
          ' more authorities cited by the opinions read were not looked up: ' +
          follow
            .slice(FOLLOW_LIMIT, FOLLOW_LIMIT + 8)
            .map(item => item.citation)
            .join('; ') +
          (follow.length > FOLLOW_LIMIT + 8 ? '…' : '') +
          '.'
      );
    step(
      'Following authorities the opinions cite',
      hits ? 'done' : 'empty',
      hits + ' of ' + Math.min(follow.length, FOLLOW_LIMIT) + ' found',
      id
    );
  }

  // Round 3: ask what important authority is still missing, and look it up.
  if (sources.length && !deps.exactQueryOnly && deps.model && deps.isActive()) {
    const id = step('Checking for missing authority');
    const list = [...found.values()]
      .map(rows => rows[0])
      .slice(0, 120)
      .map(
        row =>
          '- ' + [row.title, row.citation, row.court].filter(Boolean).join(', ')
      );
    const answer = await deps.model.bridge
      .send(
        deps.model.selection,
        [
          {
            role: 'user',
            content: [
              'You check legal research for gaps. Given the issues and the authorities already found, list important cases, statutes and court rules that are missing: controlling authority for the jurisdiction, leading authority against counsel, and the statutes and rules that govern. Name each with its citation if you know it; each will be looked up and checked. Reply with JSON only: {"missing":[{"authority":"...","issue":"..."}]}. Reply {"missing":[]} if nothing important is missing.',
              '',
              'Jurisdiction: ' + (plan.jurisdiction ?? 'not stated'),
              'Issues: ' + plan.issues.map(issue => issue.title).join('; '),
              'Found:',
              ...list,
            ].join('\n'),
          },
        ],
        crypto.randomUUID()
      )
      .catch(() => undefined);
    const parsed = answer?.ok ? parseJson(answer.value.text) : undefined;
    const assessed =
      !!parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { missing?: unknown }).missing);
    if (!assessed)
      gaps.push(
        'The missing-authority check could not be completed. Review the results for omissions.'
      );
    const missing = (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { missing?: unknown }).missing)
        ? (parsed as { missing: unknown[] }).missing
        : []
    )
      .map(item =>
        item && typeof item === 'object'
          ? {
              text: String(
                (item as Record<string, unknown>).authority ?? ''
              ).slice(0, 200),
              issue: String(
                (item as Record<string, unknown>).issue ??
                  plan.issues[0]?.title ??
                  ''
              ),
            }
          : undefined
      )
      .filter((item): item is { text: string; issue: string } => !!item?.text)
      .slice(0, 15);
    let hits = 0;
    for (const item of missing) {
      if (!deps.isActive()) break;
      const issue =
        plan.issues.find(row => row.title === item.issue)?.title ??
        plan.issues[0]?.title ??
        '';
      if (await lookup(item.text, issue, 'suggested')) hits++;
      else
        gaps.push(
          '“' +
            item.text +
            '” may matter but no source returned it, so it is not used. Look it up yourself.'
        );
    }
    step(
      'Checking for missing authority',
      !assessed ? 'failed' : missing.length ? 'done' : 'empty',
      missing.length
        ? hits + ' of ' + missing.length + ' found and added'
        : assessed
          ? 'No further leads returned'
          : 'Review for omissions',
      id
    );
  }

  // Merge what each source returned about the same authority.
  const circuit = circuitOf(plan.jurisdiction);
  // Completion order must not decide attribution or reference numbers.
  const ordered = [...found.entries()].sort(([a], [b]) => a.localeCompare(b));
  const references = new Map<string, number>();
  for (const [own, rows] of ordered) {
    const keys = new Set(
      rows.flatMap(row =>
        (row.citedAuthorities ?? []).map(item =>
          authorityKey({ citation: item.citation, url: item.citation })
        )
      )
    );
    for (const key of keys)
      if (key !== own) references.set(key, (references.get(key) ?? 0) + 1);
  }
  const authorities: Authority[] = ordered.map(([key, rows]) => {
    const quality = (row: Found) =>
      (row.excerptKind === 'opinion' || row.excerptKind === 'statute' ? 4 : 0) +
      (row.excerpt ? 2 : 0) +
      (row.keyCite ? 1 : 0);
    rows.sort(
      (a, b) =>
        quality(b) - quality(a) ||
        sources.indexOf(a.provider) - sources.indexOf(b.provider) ||
        a.url.localeCompare(b.url)
    );
    const best = rows[0];
    const pick = <K extends keyof ResearchSource>(field: K) =>
      best[field] ?? rows.find(row => row[field])?.[field];
    const kind = kindOf(best);
    const court = pick('court');
    const links = [
      ...new Map(
        rows.map(row => [
          row.provider + ' ' + row.url,
          { provider: row.provider, url: row.url, publisher: row.publisher },
        ])
      ).values(),
    ];
    const citator =
      rows.find(row => row.keyCite) ?? rows.find(row => row.treatment) ?? best;
    const validity = assessValidity(citator);
    for (const row of rows) {
      const assessment = assessValidity(row);
      if (
        assessment.status === 'unchecked' ||
        assessment.status === validity.status
      )
        continue;
      if (
        validity.status === 'unchecked' ||
        worse(validity.status, assessment.status) === assessment.status
      ) {
        const conflict = validity.status !== 'unchecked';
        Object.assign(validity, assessment, conflict ? { conflict: true } : {});
      }
    }
    const citedBy = references.get(key) ?? 0;
    return {
      key,
      kind,
      title: best.title,
      ...(pick('citation') ? { citation: pick('citation') } : {}),
      ...(court ? { court } : {}),
      ...(pick('date') ? { date: pick('date') } : {}),
      url: best.url,
      links,
      publisher: best.publisher,
      excerptKind: best.excerptKind,
      pinpoints: best.pinpoints,
      providers: [...new Set(rows.map(row => row.provider))],
      ...(best.excerpt ? { excerpt: best.excerpt.slice(0, 2400) } : {}),
      ...(best.holding ? { holding: best.holding.slice(0, 1600) } : {}),
      issues: [...new Set(rows.map(row => row.issue))],
      posture: rows.every(row => row.origin === 'adverse')
        ? 'adverse'
        : 'neutral',
      weight: weightOf(kind, court, plan.jurisdiction, circuit),
      origin: [...new Set(rows.map(row => row.origin))],
      validity,
      ...(citator.keyCite ? { keyCite: citator.keyCite } : {}),
      ...(pick('listFlag') ? { listFlag: pick('listFlag') } : {}),
      ...(pick('treatment') ? { treatment: pick('treatment') } : {}),
      ...(rows.some(row => row.excerptKind === 'opinion')
        ? { read: true as const }
        : {}),
      ...(citedBy ? { citedBy } : {}),
    };
  });
  deps.onAuthorities?.(authorities);

  // Round 4: check each authority on a citator, most important first.
  if (authorities.length && deps.isActive())
    await checkAuthorities(
      authorities,
      { ...plan, sources: sources.filter(provider => !skipped.has(provider)) },
      deps,
      gaps,
      step
    );
  applyWebWarnings(authorities, warnings);
  deps.onAuthorities?.(authorities);
  for (const [provider, notice] of statusOf)
    if (
      ![...found.values()].some(rows =>
        rows.some(row => row.provider === provider)
      )
    )
      gaps.push(SOURCE_LABEL[provider] + ': ' + notice);
  return { authorities, gaps, background };
}

/**
 * A web page saying an authority was overruled, reversed or the like never
 * changes a citator's reading for the better: where the citator shows it
 * as good or did not check it, it is marked for caution with what the page
 * says, so counsel reads both.
 */
export function applyWebWarnings(
  authorities: Authority[],
  warnings: WebWarning[]
) {
  for (const warning of warnings) {
    const keys = citationKeys(warning.authority);
    const name = caseName(warning.authority.replace(/,.*$/, ''));
    const item = authorities.find(
      row =>
        [
          ...citationKeys([row.citation, row.title].filter(Boolean).join(' ')),
        ].some(key => keys.has(key)) ||
        (name.length > 8 && caseName(row.title) === name)
    );
    if (!item || item.validity.status === 'negative') continue;
    const reason =
      'A secondary source (' +
      warning.site +
      ') says: “' +
      warning.says +
      '”. Check this against the citator.';
    if (item.validity.reasons.includes(reason)) continue;
    item.validity = {
      ...item.validity,
      status: worse(item.validity.status, 'caution'),
      reasons: [...item.validity.reasons, reason],
      ...(item.validity.status === 'good' ? { conflict: true as const } : {}),
    };
  }
}

const order: Record<AuthorityWeight, number> = {
  binding: 0,
  'same-state': 1,
  persuasive: 2,
};
/** Which authorities to check first: binding, then most found, then most cited. */
export function checkOrder(authorities: Authority[]) {
  return [...authorities].sort(
    (a, b) =>
      order[a.weight] - order[b.weight] ||
      b.issues.length - a.issues.length ||
      (b.citedBy ?? 0) - (a.citedBy ?? 0)
  );
}

/**
 * Read each authority's citator on its own page. One found on Westlaw is
 * opened there; one found elsewhere is looked up on Westlaw (or Lexis+) by
 * its citation. Public sources are searched for later opinions treating
 * it. The authorities are updated in place.
 */
export async function checkAuthorities(
  authorities: Authority[],
  plan: Pick<ResearchPlan, 'sources' | 'jurisdiction' | 'courts'>,
  deps: Pick<EngineDeps, 'research' | 'isActive' | 'now' | 'exactQueryOnly'>,
  gaps: string[],
  step: (
    label: string,
    status?: ResearchStep['status'],
    detail?: string,
    id?: string
  ) => string
) {
  const now = (deps.now ?? Date.now)();
  const citator = (['westlaw', 'lexis'] as const).filter(provider =>
    plan.sources.includes(provider)
  );
  const queue = checkOrder(authorities);
  const publicChecks =
    !deps.exactQueryOnly && plan.sources.includes('courtlistener');
  if (
    !citator.length &&
    (!publicChecks || !queue.some(a => a.kind === 'case' && a.citation))
  )
    return;
  const label = citator.length
    ? 'Checking each authority on a citator'
    : 'Looking for later public opinions';
  const id = step(label);
  const skipped = new Set<ResearchProvider>();
  function expired(provider: ResearchProvider, error: string | undefined) {
    if (error !== optionalSourceSkipped) return false;
    skipped.add(provider);
    gaps.push(SOURCE_LABEL[provider] + ' · ' + optionalSourceSkipped);
    return true;
  }
  let checked = 0,
    publicSearches = 0;
  for (const authority of queue.slice(0, CHECK_LIMIT)) {
    if (!deps.isActive()) break;
    let source: ResearchSource | undefined;
    for (const provider of citator) {
      if (skipped.has(provider)) continue;
      if (
        authority.providers.includes(provider) &&
        authority.keyCite &&
        provider === 'westlaw'
      )
        break;
      const portalUrl =
        authority.links?.find(link => link.provider === provider)?.url ??
        (authority.providers.length === 1 && authority.providers[0] === provider
          ? authority.url
          : undefined);
      const onProvider = portalUrl && deps.research.verify;
      if (onProvider) {
        const result = await onProvider(
          provider,
          portalUrl,
          crypto.randomUUID(),
          authority.issues[0]
        ).catch(() => undefined);
        if (result && !result.ok && expired(provider, result.error)) continue;
        if (
          result?.ok &&
          (result.value.url === portalUrl ||
            authorityKey(result.value) === authority.key)
        ) {
          source = {
            ...result.value,
            publisher:
              result.value.publisher ??
              (provider === 'lexis' ? 'Lexis+' : 'Westlaw'),
          };
          break;
        }
      }
      if (deps.exactQueryOnly || !deps.isActive()) continue;
      const wanted = authority.citation ?? authority.title;
      const result = await deps.research
        .search(
          { id: provider, name: SOURCE_LABEL[provider], provider },
          wanted,
          crypto.randomUUID(),
          false,
          1
        )
        .catch(() => undefined);
      if (result && !result.ok && expired(provider, result.error)) continue;
      const hit = result?.ok
        ? matchCitation(result.value.sources, wanted, authority.title)
        : undefined;
      if (hit && (hit.keyCite || provider === 'lexis')) {
        source = hit;
        const links = (authority.links ??= []);
        if (
          !links.some(
            link => link.url === hit.url && link.provider === provider
          )
        )
          links.push({ provider, url: hit.url, publisher: hit.publisher });
        if (!authority.providers.includes(provider))
          authority.providers.push(provider);
        break;
      }
    }
    // Later public opinions that say it was overruled or reversed.
    const signals: string[] = [];
    if (
      publicChecks &&
      deps.isActive() &&
      authority.kind === 'case' &&
      authority.citation
    ) {
      const result = await deps.research
        .search(
          { id: 'general', name: 'General', provider: 'courtlistener' },
          '"' +
            authority.citation +
            '" (overruled OR abrogated OR reversed OR vacated)',
          crypto.randomUUID(),
          false,
          0
        )
        .catch(() => undefined);
      if (result?.ok) publicSearches++;
      if (!result?.ok && deps.isActive())
        gaps.push(
          'Later public opinions could not be checked for ' +
            authority.citation +
            '.'
        );
      if (result?.ok)
        for (const row of result.value.sources)
          if (
            authorityKey(row) !== authority.key &&
            row.excerpt &&
            citationKeys(row.excerpt).has(authority.key)
          )
            signals.push(row.title + ': ' + row.excerpt.slice(0, 300));
    }
    const base = source
      ? {
          ...source,
          listFlag:
            source.listFlag ??
            (source.keyCite ? authority.listFlag : undefined),
        }
      : {
          keyCite: authority.keyCite,
          listFlag: authority.listFlag,
          treatment: authority.treatment,
          publisher: authority.providers.includes('lexis')
            ? 'Lexis+'
            : undefined,
        };
    if (source?.listFlag) authority.listFlag = source.listFlag;
    // The citator's page names the court in full ("Supreme Court of Ohio"
    // where a public listing said only "Ohio"), so the weight is redone.
    if (
      source?.court &&
      source.court.length > (authority.court?.length ?? 0) &&
      authority.kind === 'case'
    ) {
      authority.court = source.court;
      authority.weight = weightOf(
        authority.kind,
        source.court,
        plan.jurisdiction,
        circuitOf(plan.jurisdiction)
      );
    }
    const previous = authority.validity.status;
    const previouslyChecked = !!authority.validity.checkedBy;
    const current = assessValidity(base, signals);
    if (
      !previouslyChecked ||
      previous === 'unchecked' ||
      (current.status !== 'unchecked' &&
        worse(previous, current.status) === current.status)
    )
      authority.validity = current;
    else if (current.status !== 'unchecked')
      authority.validity = { ...authority.validity, conflict: true };
    if (source?.keyCite) authority.keyCite = source.keyCite;
    if (source?.treatment) authority.treatment = source.treatment;
    if (authority.validity.checkedBy) authority.checkedAt = now;
    if (previouslyChecked && previous !== authority.validity.status) {
      authority.changedFrom = previous;
      authority.changedAt = now;
    }
    if (authority.validity.checkedBy) checked++;
  }
  if (
    citator.length &&
    deps.isActive() &&
    checked < Math.min(queue.length, CHECK_LIMIT)
  ) {
    gaps.push(
      Math.min(queue.length, CHECK_LIMIT) -
        checked +
        ' authorities have no confirmed citator result. Review their original records before relying on them.'
    );
  }
  if (queue.length > CHECK_LIMIT && citator.length)
    gaps.push(
      queue.length -
        CHECK_LIMIT +
        ' authorities were not checked on a citator in this run (the most important ' +
        CHECK_LIMIT +
        ' were). They are marked "Not checked"; check them from the Authorities table.'
    );
  step(
    label,
    !deps.isActive()
      ? 'skipped'
      : (citator.length ? checked : publicSearches)
        ? 'done'
        : 'empty',
    citator.length
      ? checked + ' checked'
      : publicSearches + ' public searches completed',
    id
  );
}

// ---------- The memo ----------

export type MemoResult = {
  memo: string;
  uses: Map<string, { posture?: Authority['posture']; use?: string }>;
};

const memoSystem = [
  'You write a legal research memo for criminal defense counsel from the authorities listed, and nothing else.',
  'Rules:',
  '- Cite authorities only with their reference in square brackets, such as [A3]. Never cite or name a case, statute or rule that is not in the list.',
  '- Use every listed authority that bears on an issue. Do not leave one out because it is "Not checked": use it and say it was not checked.',
  '- An authority marked "Negative treatment" must never be relied on as support. Discuss it only in a section titled "Negative treatment", saying what the citator shows.',
  '- An authority marked "Caution" may be used, saying what the caution is.',
  '- Include the authority against counsel’s position and say how it could be answered.',
  '- Quote only words that appear in the listed text, in double quotation marks.',
  '- Background pages, cited as [W1], are secondary sources (articles, law reviews, court and bar pages). Use them for context, how courts apply a rule, and practical points, saying they are secondary. Never cite one as authority for a statement of law, and never name a case or statute from one unless it is also in the authorities list.',
  '- Start with a short answer, then one section per issue (binding authority first, then persuasive, then adverse), then "Negative treatment" if any, then "Background" if background pages were given, then "Gaps" repeating the gaps given.',
  'After the memo, on its own line, write ===USES=== then JSON: {"A1":{"posture":"supporting|adverse|neutral","use":"one line on how it bears on the issue"}, ...}.',
].join('\n');

/** Reference labels for the memo: A1, A2… in table order. */
export function memoRefs(authorities: Authority[]) {
  return new Map(
    authorities.map((item, index) => [item.key, 'A' + (index + 1)])
  );
}

/** Write the memo from the authorities found; a plain outline without a model. */
export async function writeMemo(
  plan: ResearchPlan,
  authorities: Authority[],
  gaps: string[],
  model: EngineDeps['model'],
  background: WebFinding[] = []
): Promise<MemoResult> {
  const refs = memoRefs(authorities);
  const uses: MemoResult['uses'] = new Map();
  const pages = background.filter(item => item.used);
  if (!model || !authorities.length)
    return {
      memo: outlineMemo(plan, authorities, gaps, refs, pages),
      uses,
    };
  const list = authorities.map(item =>
    [
      '[' + refs.get(item.key) + '] ' + item.title,
      [item.citation, item.court, item.date].filter(Boolean).join(', '),
      'Kind: ' +
        item.kind +
        '. Weight: ' +
        item.weight +
        '. Status: ' +
        statusText(item.validity.status) +
        (item.validity.reasons.length
          ? ' — ' + item.validity.reasons.join(' ')
          : ''),
      'Issues: ' + item.issues.join('; '),
      item.origin.includes('adverse')
        ? 'Found by a search for adverse authority.'
        : '',
      item.holding ? 'Holding: ' + item.holding : '',
      item.excerpt ? 'Text: ' + item.excerpt.slice(0, 1800) : '',
    ]
      .filter(Boolean)
      .join('\n')
  );
  const result = await model.bridge
    .send(
      model.selection,
      [
        {
          role: 'user',
          content: [
            memoSystem,
            '',
            (plan.mode === 'support'
              ? 'Proposition to support: '
              : 'Question: ') + plan.question,
            'Jurisdiction: ' + (plan.jurisdiction ?? 'not stated'),
            'Issues: ' + plan.issues.map(issue => issue.title).join('; '),
            plan.playbook?.instructions
              ? 'Counsel’s instructions: ' + plan.playbook.instructions
              : '',
            'Gaps: ' + (gaps.length ? gaps.join(' ') : 'none'),
            '',
            'Authorities:',
            list.join('\n\n'),
            pages.length ? '\nBackground pages (secondary sources):' : '',
            ...pages.map(
              item =>
                '[' +
                item.id +
                '] ' +
                item.title +
                ' (' +
                item.site +
                (item.date ? ', ' + item.date : '') +
                '; ' +
                webReliabilityLabel(item.reliability) +
                ')' +
                (item.concerns.length
                  ? ' Concerns: ' + item.concerns.join(' ')
                  : '') +
                '\n' +
                (item.summary ?? '')
            ),
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
      crypto.randomUUID()
    )
    .catch(() => undefined);
  if (!result?.ok)
    return {
      memo: outlineMemo(plan, authorities, gaps, refs, pages),
      uses,
    };
  const [body, tail] = result.value.text.split(/\n?===USES===\n?/);
  const parsed = tail ? parseJson(tail) : undefined;
  if (parsed && typeof parsed === 'object')
    for (const [ref, raw] of Object.entries(
      parsed as Record<string, unknown>
    )) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      uses.set(ref, {
        ...(['supporting', 'adverse', 'neutral'].includes(String(item.posture))
          ? { posture: item.posture as Authority['posture'] }
          : {}),
        ...(typeof item.use === 'string'
          ? { use: item.use.slice(0, 300) }
          : {}),
      });
    }
  // A reply that is not a memo (empty, or only data) falls back to the
  // outline, so counsel always sees every authority found.
  if (body.trim().length < 80 || !/\[A\d{1,3}\]/.test(body))
    return {
      memo: outlineMemo(plan, authorities, gaps, refs, pages),
      uses,
    };
  return { memo: checkMemo(body.trim(), authorities, refs, pages), uses };
}

function statusText(status: ValidityStatus) {
  return status === 'good'
    ? 'Good law (citator checked)'
    : status === 'caution'
      ? 'Caution'
      : status === 'negative'
        ? 'Negative treatment'
        : 'Not checked';
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’“”"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The memo as written, held to the rules: references to authorities not in
 * the list are removed, a negative authority cited outside its section is
 * marked, and a quotation not found in the cited text is marked.
 */
export function checkMemo(
  memo: string,
  authorities: Authority[],
  refs: Map<string, string>,
  background: WebFinding[] = []
) {
  const pages = new Set(background.map(item => item.id));
  const byRef = new Map<string, Authority>();
  for (const item of authorities) {
    const ref = refs.get(item.key);
    if (ref) byRef.set(ref, item);
  }
  let text = memo
    .replace(/\s*\[(A\d{1,3})\]/g, (whole, ref: string) =>
      byRef.has(ref) ? whole : ''
    )
    .replace(/\s*\[(W\d{1,3})\]/g, (whole, ref: string) =>
      pages.has(ref) ? whole : ''
    )
    // "[A4]. See also ." left where an unknown reference was removed.
    .replace(/([.;,])\s*\b(?:See also|See|Cf\.|Accord|and|or)\s*[.;,]/g, '$1')
    // "See also ." left where an unknown reference was removed.
    .replace(/\s*\b(?:See also|See|Cf\.|Accord|and|or)\s*(?=[.;,])/g, '');
  const lines = text.split('\n');
  let inNegative = false;
  text = lines
    .map(line => {
      if (/^#{1,4}\s/.test(line)) inNegative = /negative treatment/i.test(line);
      if (inNegative) return line;
      return line.replace(/\[(A\d{1,3})\]/g, (whole, ref: string) =>
        byRef.get(ref)?.validity.status === 'negative'
          ? whole + ' (negative treatment: do not rely)'
          : whole
      );
    })
    .join('\n');
  text = text.replace(
    /“([^”]{12,400})”([^[\n]{0,40})\[(A\d{1,3})\]/g,
    (whole, quote: string, between: string, ref: string) => {
      const item = byRef.get(ref);
      const source = normalize(
        (item?.holding ?? '') + ' ' + (item?.excerpt ?? '')
      );
      return source.includes(normalize(quote))
        ? whole
        : '“' +
            quote +
            '” (quotation not found in the text Ordin read)' +
            between +
            '[' +
            ref +
            ']';
    }
  );
  return text.slice(0, 60000);
}

/** A memo without a model: each issue with its authorities, by weight and status. */
export function outlineMemo(
  plan: ResearchPlan,
  authorities: Authority[],
  gaps: string[],
  refs = memoRefs(authorities),
  background: WebFinding[] = []
) {
  const line = (item: Authority) =>
    '- ' +
    item.title +
    (item.citation ? ', ' + item.citation : '') +
    ' [' +
    refs.get(item.key) +
    '] — ' +
    statusText(item.validity.status);
  const parts = [
    '## Short answer',
    '',
    'Ordin found ' +
      authorities.length +
      ' authorities. Read them below; no model wrote a summary.',
    '',
  ];
  for (const issue of plan.issues) {
    const rows = authorities.filter(
      item =>
        item.issues.includes(issue.title) && item.validity.status !== 'negative'
    );
    parts.push('## ' + issue.title, '');
    if (!rows.length) parts.push('Nothing found.', '');
    for (const weight of ['binding', 'same-state', 'persuasive'] as const) {
      const group = rows.filter(item => item.weight === weight);
      if (group.length)
        parts.push(
          '**' +
            (weight === 'binding'
              ? 'Binding'
              : weight === 'same-state'
                ? 'Same state'
                : 'Persuasive') +
            '**',
          ...group.map(line),
          ''
        );
    }
  }
  const negative = authorities.filter(
    item => item.validity.status === 'negative'
  );
  if (negative.length)
    parts.push(
      '## Negative treatment',
      '',
      ...negative.map(
        item => line(item) + ': ' + item.validity.reasons.join(' ')
      ),
      ''
    );
  if (background.length)
    parts.push(
      '## Background (secondary sources, not authority)',
      '',
      ...background.map(
        item =>
          '- ' +
          item.title +
          ' — ' +
          item.site +
          (item.date ? ', ' + item.date.slice(0, 10) : '') +
          ' [' +
          item.id +
          ']' +
          (item.summary ? ': ' + item.summary : '')
      ),
      ''
    );
  if (gaps.length) parts.push('## Gaps', '', ...gaps.map(gap => '- ' + gap));
  return parts.join('\n');
}
