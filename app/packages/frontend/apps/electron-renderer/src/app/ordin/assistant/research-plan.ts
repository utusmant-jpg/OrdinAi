import type {
  ResearchAuthorityPosture,
  ResearchAuthorityWeight,
  ResearchBindingRank,
  ResearchSource,
  ResearchTraceStep,
  ResearchTreatmentStatus,
} from '@affine/electron/ordin-research';
import { publicResearchHighCourts } from '@affine/electron/ordin-research';

import { assessValidity } from '../research/validity';
import { compareQuote } from './quote-verification';

export type ResearchIssue = {
  id: string;
  label: string;
  queryTerms: string;
};

const issuePatterns: {
  id: string;
  label: string;
  re: RegExp;
  terms: string;
}[] = [
  {
    id: 'suppression-fourth-amendment',
    label: 'Fourth Amendment suppression',
    re: /\b(?:suppress(?:ion)?|fourth amendment|4th amendment|unreasonable search|search (?:and|or) seizure|warrantless|traffic stop|terry stop)\b/i,
    terms: 'suppression unreasonable search seizure warrantless',
  },
  {
    id: 'miranda-interrogation',
    label: 'Miranda and custodial interrogation',
    re: /\bmiranda\b|\bcustodial interrogation\b|\bright to remain silent\b|\binterrogat(?:ion|ed|ing)\b/i,
    terms: 'Miranda custodial interrogation waiver',
  },
  {
    id: 'due-process',
    label: 'Due process',
    re: /\bdue process\b|\bfundamental fairness\b|\bcoerced confession\b|\bvoluntariness\b/i,
    terms: 'due process involuntary confession',
  },
  {
    id: 'brady-discovery',
    label: 'Brady and discovery violations',
    re: /\bbrady\b|\bgiglio\b|\bexculpatory\b|\bdiscovery violation\b|\bsuppress(?:ed|ing)? evidence\b/i,
    terms: 'Brady exculpatory material nondisclosure',
  },
  {
    id: 'confrontation',
    label: 'Confrontation Clause',
    re: /\bconfrontation\b|\btestimonial\b|\bcrawford\b|\bhearsay\b/i,
    terms: 'confrontation testimonial hearsay Crawford',
  },
  {
    id: 'ineffective-assistance',
    label: 'Ineffective assistance of counsel',
    re: /\bineffective assistance\b|\biac\b|\bstrickland\b/i,
    terms: 'ineffective assistance deficient performance prejudice Strickland',
  },
  {
    id: 'sufficiency',
    label: 'Sufficiency of the evidence',
    re: /\bsufficiency\b|\binsufficient evidence\b|\brational trier\b/i,
    terms: 'sufficiency of the evidence rational trier of fact',
  },
  {
    id: 'sentencing',
    label: 'Sentencing',
    re: /\bsentenc(?:e|ing)\b|\bblakely\b|\bapprendi\b|\bcruel and unusual\b/i,
    terms: 'sentencing guidelines proportionality',
  },
  {
    id: 'bail-detention',
    label: 'Bail and pretrial detention',
    re: /\bbail\b|\bpretrial detention\b|\bbond\b|\bpreventive detention\b/i,
    terms: 'bail pretrial detention excessive bail',
  },
  {
    id: 'identification',
    label: 'Eyewitness identification',
    re: /\bidentification\b|\blineup\b|\bshow-?up\b|\bsuggestive\b/i,
    terms: 'suggestive eyewitness identification reliability due process',
  },
  {
    id: 'expert-evidence',
    label: 'Expert and forensic evidence',
    re: /\bdaubert\b|\bexpert\b|\bforensic\b|\bfrye\b|\breliab(?:le|ility)\b.*\b(?:expert|science|forensic)\b/i,
    terms: 'expert forensic reliability admissibility Daubert',
  },
  {
    id: 'joinder-severance',
    label: 'Joinder and severance',
    re: /\bjoinder\b|\bseverance\b|\bmisjoinder\b|\bjoint trial\b|\bco-?defendant\b/i,
    terms: 'joinder severance prejudice co-defendant',
  },
  {
    id: 'probable-cause',
    label: 'Probable cause',
    re: /\bprobable cause\b/i,
    terms: 'probable cause arrest search warrant totality',
  },
  {
    id: 'jury-instruction',
    label: 'Jury instructions',
    re: /\bjury instruction\b|\bjury charge\b|\blesser included\b/i,
    terms: 'jury instruction error lesser included offense',
  },
  {
    id: 'double-jeopardy',
    label: 'Double jeopardy',
    re: /\bdouble jeopardy\b|\bmultiplicity\b|\bmultiple punishments\b/i,
    terms: 'double jeopardy multiplicity separate punishments',
  },
];

export function detectResearchIssues(query: string): ResearchIssue[] {
  const found = issuePatterns
    .filter(row => row.re.test(query))
    .map(row => ({ id: row.id, label: row.label, queryTerms: row.terms }));
  if (found.length) return found.slice(0, 4);
  return [
    {
      id: 'general-issue',
      label: 'General legal issue',
      queryTerms: '',
    },
  ];
}

// Keep companion sections under the same title only when the request marks them
// as sections. A date, page or another title following a code is not a section.
const usCodePattern =
  /\b([1-9]|[1-4]\d|5[0-4])\s+U\.?\s*S\.?\s*C(?:ode)?\.?\s*(§§?|sections?)?\s*([1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?)(?![\da-z-])((?:\s*\([a-z\d]{1,5}\))*)/gi;

export function requestedSections(query: string) {
  const out: { title: string; section: string; subsection: string }[] = [];
  for (const match of query.matchAll(usCodePattern)) {
    const title = match[1];
    out.push({
      title,
      section: match[3].toLowerCase(),
      subsection: match[4].replace(/\s/g, ''),
    });
    const plural = /^(?:§§|sections)$/i.test(match[2] ?? '');
    let tail = query.slice(match.index + match[0].length);
    while (true) {
      const next =
        /^\s*(?:,\s*(?:and\s+|or\s+)?|(?:and|or|vs\.?|with|&)\s+)(§|section)?\s*([1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?)(?![\da-z-])((?:\s*\([a-z\d]{1,5}\))*)(?!\s*(?:U\.?\s*S\.?|F\.))/i.exec(
          tail
        );
      if (!next || (!plural && !next[1])) break;
      out.push({
        title,
        section: next[2].toLowerCase(),
        subsection: next[3].replace(/\s/g, ''),
      });
      tail = tail.slice(next[0].length);
    }
  }
  return out;
}

export function detectJurisdictionMentions(query: string) {
  // A party or a reporter in a case citation isn't a jurisdiction selection.
  const lower = query
    .toLowerCase()
    .replace(
      /\b(?:west virginia|new (?:york|mexico|jersey|hampshire)|(?:north|south) (?:carolina|dakota)|rhode island|[\w-]+)\s+v(?:s)?\.?\s+(?:west virginia|new (?:york|mexico|jersey|hampshire)|(?:north|south) (?:carolina|dakota)|rhode island|[\w-]+)\b/g,
      ' '
    )
    .replace(/\b\d{4}-ohio-\d+|\bohio st\.|\bsite:\S+/g, ' ')
    .replace(/\bscotus\b/g, 'u.s. supreme court')
    .replace(/\b([1-9]|1[01])(?:st|nd|rd|th)\b/g, (_, n) =>
      publicResearchHighCourts['ca' + n].split(' ')[1].toLowerCase()
    )
    .replace(/\bcir(?:c|cuits?)?\b/g, 'circuit')
    .replace(
      /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh) (?:and|vs\.?|or|versus) (?=\w+ circuit\b)/g,
      '$1 circuit '
    );
  const mentions = new Set<string>();
  for (const label of Object.values(publicResearchHighCourts)) {
    const aliases = new Set([label.toLowerCase()]);
    const stripped = label
      .toLowerCase()
      .replace(/^u\.s\.\s+/, '')
      .replace(
        /\b(?:supreme judicial court|supreme court of appeals|supreme court|court of criminal appeals|court of appeals|circuit)\b/g,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped.length >= 4)
      aliases.add(
        /^u\.s\..*\bcircuit\b/i.test(label) ? stripped + ' circuit' : stripped
      );
    const text =
      stripped === 'virginia'
        ? lower.replace(/\bwest virginia\b/g, ' ')
        : lower;
    for (const alias of aliases) {
      const escaped = alias.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
      if (new RegExp('(^|[^a-z])' + escaped + '([^a-z]|$)', 'i').test(text))
        mentions.add(label);
    }
  }
  return [...mentions];
}

export function extractStatuteCitations(query: string) {
  const seen = new Set<string>();
  const out: { title: string; section: string }[] = [];
  for (const { title, section } of requestedSections(query)) {
    const key = title + '-' + section;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ title, section });
    }
  }
  return out;
}

export function keywordQuery(query: string, issue: ResearchIssue) {
  const stop = new Set(
    'a an the of and or to in on for with by is are was were what does do did can could should would case law legal about when defense criminal'.split(
      ' '
    )
  );
  const words = [
    ...new Set(
      (query.toLowerCase().match(/\b[a-z][a-z-]{2,}\b/g) ?? []).filter(
        word => !stop.has(word) && !/^(usc|u\.s\.c\.)$/.test(word)
      )
    ),
  ].slice(0, 6);
  const merged = [...new Set([...issue.queryTerms.split(' '), ...words])];
  return merged.slice(0, 12).join(' ');
}

export function traceStep(
  step: ResearchTraceStep['step'],
  label: string,
  status: ResearchTraceStep['status'],
  detail?: string,
  results?: number
): ResearchTraceStep {
  return {
    step,
    label,
    status,
    ...(detail ? { detail: detail.slice(0, 500) } : {}),
    ...(results === undefined ? {} : { results }),
  };
}

const adverseLanguage =
  /\b(?:reject(?:ed|s)?|no (?:error|violation|merit)|(?:deny|denied|affirm(?:ed)?)\b.{0,80}\b(?:motion|suppression|appeal|claim)|against (?:the )?defendant|did not violate|was not violated|properly (?:denied|admitted|convicted))\b/i;
const supportingLanguage =
  /\b(?:reverse[sd]?|vacate[sd]?|remand(?:ed)?|grant(?:ed)?\b.{0,60}\b(?:suppression|motion)|suppressed|violated|violation of|unconstitutional|inadmissible)\b/i;

const ordinalWords: Record<string, string> = {
  '1st': 'first',
  '2nd': 'second',
  '3rd': 'third',
  '4th': 'fourth',
  '5th': 'fifth',
  '6th': 'sixth',
  '7th': 'seventh',
  '8th': 'eighth',
  '9th': 'ninth',
  '10th': 'tenth',
  '11th': 'eleventh',
};

function courtTokens(text: string) {
  return text
    .toLowerCase()
    .replace(
      /\b(?:1st|2nd|3rd|[4-9]th|10th|11th)\b/g,
      token => ordinalWords[token] ?? token
    )
    .replace(/\bu\.?\s?s\.?\b/g, ' united states ')
    .replace(/\bcir\.?\b/g, ' circuit ')
    .replace(/\bct\.?\b/g, ' court ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(
      token =>
        token &&
        ![
          'united',
          'states',
          'court',
          'courts',
          'of',
          'the',
          'for',
          'appeals',
          'appellate',
        ].includes(token)
    )
    .sort()
    .join(' ');
}

function courtsMatch(sourceText: string, courtLabel: string) {
  const haystack = sourceText
    .split(/(?:\s[-–—]\s|\s*\|\s*|\n)/)
    .map(courtTokens)
    .filter(Boolean);
  const needle = courtTokens(courtLabel);
  return !!needle && haystack.some(value => value === needle);
}

function supremeCourtAuthority(source: ResearchSource, courtText: string) {
  const courtOnly = (source.court ?? '')
    .toLowerCase()
    .replace(/[.,]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    /supreme court of the united states/i.test(courtText) ||
    ['supreme court', 'united states supreme court', 'scotus'].includes(
      courtOnly
    ) ||
    (source.citation
      ? /\b\d{1,4}\s+u\.?\s*s\.?\s+\d{1,4}\b/i.test(source.citation) &&
        !/u\.?\s*s\.?\s*c/i.test(source.citation)
      : false)
  );
}

function courtVenueText(source: ResearchSource) {
  return [source.court, source.publisher].filter(Boolean).join(' ');
}

export function classifyAuthority(
  source: ResearchSource,
  courtLabel: string | undefined,
  jurisdiction: string | undefined
): { weight: ResearchAuthorityWeight; posture: ResearchAuthorityPosture } {
  const courtText = [source.court, source.publisher, source.title]
    .filter(Boolean)
    .join(' ');
  let weight: ResearchAuthorityWeight = 'unverified';
  if (
    source.excerptKind === 'statute' ||
    supremeCourtAuthority(source, courtText)
  )
    weight = 'controlling';
  else if (courtLabel && source.court && courtsMatch(source.court, courtLabel))
    weight = 'controlling';
  else if (
    jurisdiction &&
    !courtLabel &&
    courtVenueText(source).toLowerCase().includes(jurisdiction.toLowerCase()) &&
    /supreme|court of criminal appeals|court of appeals/i.test(
      courtVenueText(source)
    )
  )
    weight = 'controlling';
  else if (source.court) weight = 'persuasive';
  let posture: ResearchAuthorityPosture = 'unverified';
  const text = [source.excerpt].filter(Boolean).join(' ');
  if (text) {
    if (adverseLanguage.test(text)) posture = 'adverse';
    else if (supportingLanguage.test(text)) posture = 'supporting';
    else posture = 'neutral';
  }
  return { weight, posture };
}

export function parseTreatmentStatus(treatment: string | undefined): {
  status: ResearchTreatmentStatus;
  depth?: 1 | 2 | 3 | 4;
} {
  if (!treatment?.trim()) return { status: 'unverified' };
  const text = treatment.toLowerCase();
  let depth: 1 | 2 | 3 | 4 | undefined;
  const stars = treatment.match(/[★⭐]/g)?.length;
  if (stars) depth = Math.min(4, stars) as 1 | 2 | 3 | 4;
  const numbered = text.match(
    /(?:depth(?: of treatment)?|keycite|shepard'?s)?\D{0,24}([1-4])\s*(?:of\s*4\s*)?stars?\b/
  );
  if (numbered) depth = Number(numbered[1]) as 1 | 2 | 3 | 4;
  if (!depth) {
    if (/\bexamin(?:ed|es|ing)\b/.test(text)) depth = 4;
    else if (/\bdiscuss(?:ed|es|ing)\b/.test(text)) depth = 3;
    else if (/\bcit(?:ed|es|ing)\b/.test(text)) depth = 2;
    else if (/\bmention(?:ed|s|ing)\b/.test(text)) depth = 1;
  }
  const limited =
    /limited public|not a citator|unverified|were not verified|remain unverified/.test(
      text
    );
  if (/negative treatment of another authority/.test(text))
    return { status: 'unverified', depth };
  if (/potentially negative treatment/.test(text) && limited)
    return { status: 'caution', depth };
  if (/no negative treatment|no subsequent negative treatment/.test(text))
    return { status: limited ? 'unverified' : 'good-law', depth };
  if (
    /red flag|overruled|abrogated|reversed|vacated|no longer good law|superseded/.test(
      text
    )
  )
    return { status: 'negative', depth };
  if (
    /yellow flag|caution|criticized|questioned|distinguish(?:ed|ing)|limited by|called into doubt/.test(
      text
    )
  )
    return { status: 'caution', depth };
  if (/negative treatment/.test(text)) return { status: 'negative', depth };
  if (/green flag|positive treatment|good law|affirmed|approved/.test(text))
    return { status: limited ? 'unverified' : 'good-law', depth };
  return { status: 'unverified', depth };
}

export function bindingRankFor(
  source: ResearchSource,
  courtLabel: string | undefined,
  jurisdiction: string | undefined
): ResearchBindingRank {
  if (source.excerptKind === 'statute') return 'enacted-law';
  const courtText = [source.court, source.publisher, source.title]
    .filter(Boolean)
    .join(' ');
  if (supremeCourtAuthority(source, courtText)) return 'supreme-court';
  if (courtLabel && source.court && courtsMatch(source.court, courtLabel))
    return 'selected-court';
  if (
    jurisdiction &&
    !courtLabel &&
    courtVenueText(source).toLowerCase().includes(jurisdiction.toLowerCase()) &&
    /supreme|court of criminal appeals|court of appeals/i.test(
      courtVenueText(source)
    )
  )
    return 'home-jurisdiction';
  if (source.court) return 'persuasive-court';
  return 'unverified-court';
}

function keyCiteCountTab(text: string | undefined) {
  return text && /\(\s*0\s*\)\s*$/.test(text) ? undefined : text;
}

export function enrichAuthority(
  source: ResearchSource,
  courtLabel: string | undefined,
  jurisdiction: string | undefined
) {
  const classification = classifyAuthority(source, courtLabel, jurisdiction);
  source.weight = source.weight ?? classification.weight;
  source.posture = source.posture ?? classification.posture;
  source.bindingRank =
    source.bindingRank ?? bindingRankFor(source, courtLabel, jurisdiction);
  if (source.keyCite) {
    const keyCite = source.keyCite;
    const noNegative =
      keyCite.negativeTreatment &&
      /\(\s*0\s*\)\s*$/.test(keyCite.negativeTreatment)
        ? 'Provider citator tab shows no negative treatment'
        : undefined;
    const keyCiteTreatment = [
      keyCite.flag,
      keyCite.negativeTreatmentDetail,
      keyCiteCountTab(keyCite.negativeTreatment),
      noNegative,
      keyCiteCountTab(keyCite.history),
      keyCiteCountTab(keyCite.citingReferences),
      ...(keyCite.depthOfTreatment ?? []),
    ]
      .filter(Boolean)
      .join('; ');
    if (keyCiteTreatment) {
      const providerTreatment =
        'Provider citator indicators: ' +
        keyCiteTreatment +
        ' Verify the full provider citator report before relying on the authority.';
      source.treatment =
        !source.treatment ||
        /Subsequent treatment and current validity were not verified|Westlaw KeyCite document indicators/.test(
          source.treatment
        )
          ? providerTreatment
          : source.treatment + ' ' + providerTreatment;
    }
    const editorialTopics = [
      ...(source.topics ?? []),
      ...(keyCite.headnotes ?? []),
      ...(keyCite.keyNumbers ?? []),
    ]
      .map(topic => topic.replace(/\s+/g, ' ').trim())
      .filter(topic => topic.length >= 4);
    if (editorialTopics.length)
      source.topics = [...new Set(editorialTopics)].slice(0, 8);
    if (!source.holding && keyCite.headnotes?.[0])
      source.holding = keyCite.headnotes[0].slice(0, 1000);
  }
  if (!source.treatment)
    source.treatment =
      'Subsequent treatment and current validity were not verified by a citator.';
  const treatment = parseTreatmentStatus(source.treatment);
  source.treatmentStatus = source.treatmentStatus ?? treatment.status;
  source.treatmentDepth = source.treatmentDepth ?? treatment.depth;
}

export function snowballCandidates(
  sources: ResearchSource[],
  excludedCitations: Set<string>,
  limit: number,
  retrievedSources: ResearchSource[] = sources
) {
  const existing = new Set(
    retrievedSources.flatMap(source =>
      source.citation ? [normalizeCite(source.citation)] : []
    )
  );
  const candidates: {
    citation: string;
    key: string;
    kind: 'case' | 'statute';
  }[] = [];
  for (const source of prioritizeResearchAuthorities(sources)) {
    for (const cited of source.citedAuthorities ?? []) {
      const key = normalizeCite(cited.citation);
      if (
        !key ||
        existing.has(key) ||
        excludedCitations.has(key) ||
        candidates.some(row => row.key === key)
      )
        continue;
      candidates.push({
        citation: cited.citation,
        key,
        kind: cited.kind,
      });
      if (candidates.length >= limit) return candidates;
    }
  }
  return candidates;
}

export function topicSnowballQueries(
  sources: ResearchSource[],
  baseQuery: string,
  limit = 2
) {
  const stop = new Set(
    'criminal law headnote topic topics court held holding case defendant state united states with from that this into were was are and for the'.split(
      ' '
    )
  );
  const baseWords = new Set(
    (baseQuery.toLowerCase().match(/\b[a-z][a-z-]{3,}\b/g) ?? []).filter(
      word => !stop.has(word)
    )
  );
  const queries: string[] = [];
  const seen = new Set<string>();
  for (const source of prioritizeResearchAuthorities(sources)) {
    if (source.excerptKind !== 'opinion') continue;
    for (const topic of source.topics ?? []) {
      const words = [
        ...new Set(
          (topic.toLowerCase().match(/\b[a-z][a-z-]{3,}\b/g) ?? []).filter(
            word => !stop.has(word)
          )
        ),
      ];
      const novel = words.filter(word => !baseWords.has(word));
      if (novel.length < 2) continue;
      const query = [...baseWords]
        .slice(0, 5)
        .concat(novel)
        .slice(0, 10)
        .join(' ');
      const key = query.replace(/\s+/g, ' ').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      queries.push(query);
      if (queries.length >= limit) return queries;
    }
  }
  return queries;
}

export function coverageGapReport(
  sources: ResearchSource[],
  options: {
    snowballSearches: number;
    courtListenerBlocked?: boolean;
    statuteLookups?: number;
    unresolvedSnowballCitations?: number;
  }
) {
  const gaps: string[] = [];
  const unverifiedTreatment = sources.filter(
    source => (source.treatmentStatus ?? 'unverified') === 'unverified'
  ).length;
  if (unverifiedTreatment)
    gaps.push(
      unverifiedTreatment +
        ' authorit' +
        (unverifiedTreatment === 1 ? 'y has' : 'ies have') +
        ' no verified citator treatment; current validity remains counsel-review work.'
    );
  if (!sources.some(source => source.excerptKind === 'opinion'))
    gaps.push(
      'No full opinion text was retrieved; snippets or lookup-only records cannot support exhaustive recall.'
    );
  if (!options.snowballSearches)
    gaps.push(
      'No cited-authority snowball pass ran, so backward citation chains remain unexplored beyond the seed results.'
    );
  else
    gaps.push(
      'Citation and topic snowballing was bounded to ' +
        options.snowballSearches +
        ' follow-up search' +
        (options.snowballSearches === 1 ? '' : 'es') +
        '; deeper chains and forward citing references remain outside this public pass.'
    );
  if (!sources.some(source => source.posture === 'adverse'))
    gaps.push(
      'No adverse authority was located in the bounded public pass; that absence is not proof that adverse authority does not exist.'
    );
  if (options.unresolvedSnowballCitations)
    gaps.push(
      options.unresolvedSnowballCitations +
        ' cited-authority follow-up search' +
        (options.unresolvedSnowballCitations === 1 ? '' : 'es') +
        ' did not resolve to a result carrying the exact extracted citation; those chains require manual citator or reporter verification.'
    );
  if (!options.statuteLookups)
    gaps.push(
      'No additional statutory lookup round ran beyond authority detected directly in the approved query.'
    );
  if (options.courtListenerBlocked)
    gaps.push(
      'Public opinions search was blocked or rate-limited. Coverage and treatment checks are incomplete.'
    );
  gaps.push(
    'Review each authority in a citator. The authority card shows available treatment indicators only.'
  );
  return 'Coverage & potential gaps\n- ' + gaps.join('\n- ');
}

export function prioritizeResearchAuthorities(sources: ResearchSource[]) {
  const weightRank = (source: ResearchSource) =>
    source.weight === 'controlling'
      ? 0
      : source.weight === 'persuasive'
        ? 1
        : source.excerptKind === 'statute'
          ? 0
          : 2;
  const postureRank = (source: ResearchSource) =>
    source.posture === 'adverse'
      ? 0
      : source.posture === 'supporting'
        ? 1
        : source.posture === 'neutral'
          ? 2
          : 3;
  const bindingRank = (source: ResearchSource) =>
    source.bindingRank === 'enacted-law'
      ? 0
      : source.bindingRank === 'supreme-court'
        ? 1
        : source.bindingRank === 'selected-court' ||
            source.bindingRank === 'home-jurisdiction'
          ? 2
          : source.bindingRank === 'persuasive-court'
            ? 3
            : 4;
  return sources
    .map((source, index) => ({ source, index }))
    .sort(
      (a, b) =>
        weightRank(a.source) - weightRank(b.source) ||
        postureRank(a.source) - postureRank(b.source) ||
        bindingRank(a.source) - bindingRank(b.source) ||
        a.index - b.index
    )
    .map(row => row.source);
}

export function dedupeSources(sources: ResearchSource[]) {
  const seen = new Set<string>();
  const out: ResearchSource[] = [];
  for (const source of sources) {
    const key = source.citation
      ? 'citation:' + normalizeCite(source.citation)
      : source.url || source.title;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }
  return out;
}

const reporterCitation =
  /\b\d{1,4}\s+(?:U\.?\s?S\.?|S\.?\s?Ct\.?|F\.?(?:\s?(?:2d|3d|4th))?|F\.\s?Supp\.?(?:\s?[23]d)?|N\.?\s?E\.?(?:\s?[23]d)?|N\.?\s?W\.?(?:\s?[23]d)?|S\.?\s?E\.?(?:\s?[23]d)?|S\.?\s?W\.?(?:\s?[23]d)?|P\.?(?:\s?[23]d)?|A\.?(?:\s?[23]d)?|Cal(?:\.\s?(?:2d|3d|4th|5th))?|Ohio\s(?:App|St)\.?(?:\s?[23]d)?|U\.?\s?S\.?\s?C\.?)\s+\d{1,4}[a-z]?(?:\s*,\s*(?:at\s+)?\d{1,4})?\b/gi;

const usCodeCitation =
  /\b\d{1,2}\s+U\.?\s*S\.?\s*C\.?\s*§?\s*\d{1,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?\b/gi;

const nonReporterCitation =
  /\b(?:19|20)\d{2}\s+(?:(?:[A-Z][A-Za-z]{1,15}\.?|[A-Z]\.\s?[A-Z]\.?)(?:\s(?:App|Ct|Dist|Cir)\.?)?|WL|W\.L\.|[A-Z][A-Za-z.]*\s+LEXIS)\s+\d{1,8}\b/g;

function normalizeCite(text: string) {
  return text.replace(/[\s.]+/g, '').toLowerCase();
}

function citationKey(text: string) {
  return normalizeCite(text).replace(/§/g, '');
}

const versusCaseName =
  /\b(?:In re\s+|Ex parte\s+)?[A-Z][A-Za-z'’`.-]*(?:\s+(?:of|the|de|del|for|and|[A-Z][A-Za-z'’`.-]*)){0,5}\s+v\.\s+[A-Z][A-Za-z'’`.-]*(?:\s+(?:of|the|de|del|for|and|[A-Z][A-Za-z'’`.-]*)){0,5}/g;

function normalizeCaseName(value: string) {
  return value
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9]+/g, '');
}

function outputCaseNames(text: string) {
  return [...text.matchAll(versusCaseName)].map(match =>
    normalizeCaseName(match[0].replace(/^\s*(?:in re|ex parte)\s+/i, ''))
  );
}

function citationVariants(citation: string) {
  return citation
    .split(/[;,]/)
    .map(part => part.trim().replace(/^\*+/, ''))
    .filter(Boolean);
}

function pinpointCitations(citation: string, label: string) {
  if (!/^\d{1,4}$/.test(label)) return [];
  const [primary] = citationVariants(citation);
  if (!primary) return [];
  const match = primary.match(/^(\d{1,4})\s+(.+?)\s+\d{1,4}[a-z]?$/i);
  return match ? [match[1] + ' ' + match[2] + ' ' + label] : [];
}

export function validateAuthorityReply(
  text: string,
  sources: ResearchSource[]
): string[] {
  const issues: string[] = [];
  let validMarkers = 0;
  for (const match of text.matchAll(/\[r(\d+)\]/gi)) {
    const index = Number(match[1]);
    if (
      match[0] !== '[R' + index + ']' ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > sources.length
    )
      issues.push(match[0]);
    else validMarkers++;
  }
  if (!validMarkers && sources.length)
    issues.push('missing retrieved authority citation');
  for (const match of text.replace(/\[r\d+\]/gi, ' ').matchAll(/\bR(\d+)\b/g)) {
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 1 || index > sources.length)
      issues.push('R' + match[1]);
  }
  const known = new Set(
    sources
      .flatMap(source => [
        ...citationVariants(source.citation ?? ''),
        ...(source.pinpoints ?? []).flatMap(pinpoint =>
          pinpointCitations(source.citation ?? '', pinpoint.label)
        ),
      ])
      .map(citation => citationKey(citation))
      .filter(Boolean)
  );
  const knownPinpointPages = new Set(
    sources.flatMap(source =>
      (source.pinpoints ?? [])
        .map(pinpoint => pinpoint.label)
        .filter(label => /^\d{1,4}$/.test(label))
    )
  );
  const knownPinpointPairs = new Set(
    sources.flatMap(source => {
      const [primary] = citationVariants(source.citation ?? '');
      const base = citationKey(primary ?? '');
      return (source.pinpoints ?? [])
        .filter(pinpoint => /^\d{1,4}$/.test(pinpoint.label))
        .map(pinpoint => base + '@' + pinpoint.label);
    })
  );
  const knownCaseNames = new Set(
    sources.map(source =>
      normalizeCaseName(
        source.title
          .replace(/\s*\([^()]*\)\s*$/, '')
          .split(/,(?:\s*\d|\s*No\.)/)[0] ?? ''
      )
    )
  );
  for (const match of text.matchAll(usCodeCitation)) {
    const normalized = citationKey(match[0]);
    if (!known.has(normalized))
      issues.push('unverified citation “' + match[0] + '”');
  }
  for (const match of text.matchAll(reporterCitation)) {
    const pinpoint = match[0].match(/,\s*(?:at\s+)?(\d{1,4})$/);
    if (pinpoint) {
      const base = match[0].slice(0, match[0].lastIndexOf(','));
      const baseKey = citationKey(base);
      if (
        !known.has(baseKey) ||
        !knownPinpointPairs.has(baseKey + '@' + pinpoint[1])
      )
        issues.push('unverified citation “' + match[0] + '”');
      continue;
    }
    const normalized = citationKey(match[0]);
    if (!known.has(normalized))
      issues.push('unverified citation “' + match[0] + '”');
  }
  for (const match of text.matchAll(nonReporterCitation)) {
    const normalized = citationKey(match[0]);
    if (!known.has(normalized))
      issues.push('unverified citation “' + match[0] + '”');
  }
  for (const match of text.matchAll(/\bat\s+(\d{1,4})\b/g)) {
    if (!knownPinpointPages.has(match[1]))
      issues.push('unverified pinpoint “at ' + match[1] + '”');
  }
  for (const name of outputCaseNames(text)) {
    if (name && !knownCaseNames.has(name))
      issues.push('unverified case name in analysis');
  }
  // Check the particular record cited, not the union of the entire library.
  // Snippets and editorial headnotes cannot authenticate verbatim holdings.
  for (const line of text.split(/\n|(?<=[.!?])\s+(?!\[R)(?=[A-Z“"])/u)) {
    const refs = [...line.matchAll(/\[R(\d+)\]/g)]
      .map(m => sources[Number(m[1]) - 1])
      .filter(Boolean);
    if (!refs.length) continue;
    if (refs.some(source => source.nameOnly))
      issues.push('case identity not established');
    for (const match of line.matchAll(/“([^”]{6,})”|"([^"]{6,})"/g)) {
      const q = match[1] ?? match[2];
      if (q.trim().split(/\s+/).length < 3) continue;
      const verified = refs.some(
        source =>
          source.title === q ||
          [
            ...(source.excerptKind === 'opinion' ||
            source.excerptKind === 'statute'
              ? [source.excerpt]
              : []),
            ...(source.pinpoints ?? []).map(point => point.text),
          ].some(
            span => span && /^(?:Exact|Matches)/.test(compareQuote(q, span))
          )
      );
      if (!verified)
        issues.push('quotation not found in the cited authority text');
    }
    if (
      /\b(?:is|remains|still)\s+(?:valid|good law|binding precedent)|\bno negative treatment\b/i.test(
        line
      ) &&
      refs.some(
        source =>
          assessValidity(source).status !== 'good' ||
          source.treatmentStatus === 'negative' ||
          source.treatmentStatus === 'caution'
      )
    )
      issues.push('current treatment not established');
    if (
      /\b(?:is|remains|constitutes)\s+(?:binding|controlling)\b/i.test(line) &&
      refs.some(
        source =>
          source.weight !== 'controlling' ||
          source.treatmentStatus === 'negative' ||
          assessValidity(source).status === 'negative'
      )
    )
      issues.push('controlling weight not established');
    for (const pinpoint of line.matchAll(/\bat\s+(\d{1,4})\b/g)) {
      if (
        !refs.some(source =>
          source.pinpoints?.some(p => p.label === pinpoint[1])
        )
      )
        issues.push('pinpoint not found in the cited authority');
    }
  }
  return [...new Set(issues)];
}

export function fallbackResearchReport(
  _prompt: string,
  sources: ResearchSource[],
  courtLabel: string | undefined
) {
  if (!sources.length)
    return (
      'No readable public results found' +
      (courtLabel ? ' for ' + courtLabel : '') +
      '. This does not establish that no relevant authority exists.'
    );
  const lines = sources.slice(0, 10).map((source, index) => {
    const ref = '[R' + (index + 1) + ']';
    const kind =
      source.excerptKind === 'statute'
        ? 'statute'
        : source.excerptKind === 'opinion'
          ? 'opinion'
          : 'search result';
    const weight =
      source.weight === 'controlling'
        ? 'controlling authority candidate'
        : source.weight === 'persuasive'
          ? 'persuasive authority candidate'
          : 'authority of unverified weight';
    const posture =
      source.posture === 'supporting'
        ? 'excerpt contains favorable-sounding language'
        : source.posture === 'adverse'
          ? 'potentially adverse language'
          : 'posture not classified';
    const meta = [source.citation, source.court, source.date]
      .filter(Boolean)
      .join(' · ');
    return (
      ref +
      ' ' +
      source.title +
      (meta ? ' (' + meta + ')' : '') +
      ' — ' +
      kind +
      ', ' +
      weight +
      ', ' +
      posture +
      '.'
    );
  });
  const adverse = sources
    .slice(0, 10)
    .map((source, index) => ({ source, index }))
    .filter(row => row.source.posture === 'adverse');
  const header =
    'Public research results' +
    (courtLabel ? ' for ' + courtLabel : '') +
    ': ' +
    sources.length +
    ' authorities retrieved across the research rounds below.';
  const adverseLine = adverse.length
    ? '\n\nPotentially adverse authority requiring counsel review: ' +
      adverse.map(row => '[R' + (row.index + 1) + ']').join(' ') +
      '.'
    : '';
  return header + '\n\n' + lines.join('\n') + adverseLine;
}
