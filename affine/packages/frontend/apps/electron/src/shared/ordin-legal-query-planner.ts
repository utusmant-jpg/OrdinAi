// Shared legal-research query planner. It encodes provider syntax differences
// without sending anything or contacting a provider; counsel still reviews and
// edits every outgoing query.

export type LegalQueryProvider =
  | 'westlaw'
  | 'lexis'
  | 'courtlistener'
  | 'govinfo'
  | 'cap';

export type LegalQueryAngleId =
  | 'precision-boolean'
  | 'natural-language'
  | 'statute-rule'
  | 'headnote-key-number'
  | 'negative-treatment';

export type ProviderQuery = {
  query?: string;
  notes: string[];
};

export type LegalQueryAngle = {
  id: LegalQueryAngleId;
  label: string;
  purpose: string;
  methodology: string;
  providers: Record<LegalQueryProvider, ProviderQuery>;
};

export type LegalQueryPlan = {
  question: string;
  issues: { id: string; label: string }[];
  citations: {
    usCode: { title: string; section: string }[];
    cases: string[];
    caseNames: string[];
    keyNumbers: string[];
  };
  angles: LegalQueryAngle[];
  methodology: string[];
};

type IssueDefinition = {
  id: string;
  label: string;
  re: RegExp;
  // Matches only when no more specific issue was found. "Fourth Amendment"
  // alone covers force, stops and searches, so it must not decide the issue.
  weak?: RegExp;
  clause: string;
  publicGroups: string[][];
};

const issueDefinitions: IssueDefinition[] = [
  {
    id: 'excessive-force',
    label: 'Excessive or deadly force',
    re: /\b(?:excessive|deadly|lethal|unreasonable|use of) force\b|\b(?:police|officer|trooper|deputy)[- ](?:involved )?shooting\b|\bshot (?:at|by)\b|\bfleeing (?:felon|suspect|driver|vehicle)\b|\bmoving (?:vehicle|car)\b|\btennessee v\.? garner\b|\bgraham v\.? connor\b|\bscott v\.? harris\b|\bplumhoff\b|\bbarnes v\.? felix\b/i,
    clause:
      '(("deadly force" OR "excessive force" OR "use of force" OR shoot! OR shot) /p ("Fourth Amendment" OR seiz! OR reasonabl! OR garner OR graham))',
    publicGroups: [
      ['"deadly force"', '"excessive force"', '"use of force"', 'shooting'],
      ['"Fourth Amendment"', 'seizure', 'reasonable', 'reasonableness'],
    ],
  },
  {
    id: 'qualified-immunity',
    label: 'Qualified immunity and civil-rights claims',
    re: /\bqualified immunity\b|\bclearly established\b|\b(?:section|§)\s*1983\b|\b42 U\.?S\.?C\.? §?\s*1983\b|\bmonell\b|\bcivil rights (?:claim|suit|action)\b/i,
    clause:
      '(("qualified immunity" OR "clearly established" OR "1983") /p (officer OR police OR constitutional))',
    publicGroups: [
      ['"qualified immunity"', '"clearly established"', '"1983"'],
      ['officer', 'police', 'constitutional'],
    ],
  },
  {
    id: 'miranda-interrogation',
    label: 'Miranda and custodial interrogation',
    re: /\bmiranda\b|\bcustodial interrogation\b|\bright to remain silent\b|\binterrogat(?:ion|ed|ing)\b/i,
    clause:
      '((miranda OR "right to remain silent" OR "right to counsel") /p (custod! OR interrogat!) /p (waiv! OR voluntar!))',
    publicGroups: [
      ['miranda', '"right to remain silent"', '"right to counsel"'],
      ['custody', 'custodial', 'interrogation', 'interrogated'],
      ['waiver', 'waived', 'voluntary', 'voluntariness'],
    ],
  },
  {
    id: 'suppression-fourth-amendment',
    label: 'Fourth Amendment suppression',
    re: /\b(?:suppress(?:ion)?|exclusionary rule|unreasonable search|search (?:and|or) seizure|warrantless|traffic stop|terry stop)\b/i,
    weak: /\b(?:fourth|4th) amendment\b/i,
    clause:
      '((suppress! OR exclud!) /p ("unreasonable search" OR warrantless OR search OR seizure OR "Fourth Amendment"))',
    publicGroups: [
      ['suppress', 'suppression', 'exclude', 'exclusion'],
      [
        '"unreasonable search"',
        'warrantless',
        'search',
        'seizure',
        '"Fourth Amendment"',
      ],
    ],
  },
  {
    id: 'due-process-confession',
    label: 'Due process and involuntary confession',
    re: /\bdue process\b|\bfundamental fairness\b|\bcoerced confession\b|\bvoluntariness\b|\binvoluntary\b/i,
    clause:
      '("due process" /p (voluntar! OR coerc! OR confession OR "fundamental fairness"))',
    publicGroups: [
      ['"due process"'],
      [
        'voluntary',
        'voluntariness',
        'coerced',
        'coercion',
        'confession',
        '"fundamental fairness"',
      ],
    ],
  },
  {
    id: 'brady-discovery',
    label: 'Brady and discovery violations',
    re: /\bbrady\b|\bgiglio\b|\bexculpatory\b|\bdiscovery violation\b|\bsuppress(?:ed|ing)? evidence\b/i,
    clause:
      '((brady OR giglio OR exculpatory OR impeachment) /p (suppress! OR nondisclosure OR disclosure OR material!))',
    publicGroups: [
      ['brady', 'giglio', 'exculpatory', 'impeachment'],
      ['suppressed', 'nondisclosure', 'disclosure', 'material', 'materiality'],
    ],
  },
  {
    id: 'confrontation',
    label: 'Confrontation Clause',
    re: /\bconfrontation\b|\btestimonial\b|\bcrawford\b|\bhearsay\b/i,
    clause:
      '((confrontation OR crawford OR testimonial OR hearsay) /p (witness OR statement OR declarant))',
    publicGroups: [
      ['confrontation', 'crawford', 'testimonial', 'hearsay'],
      ['witness', 'statement', 'declarant'],
    ],
  },
  {
    id: 'ineffective-assistance',
    label: 'Ineffective assistance of counsel',
    re: /\bineffective assistance\b|\biac\b|\bstrickland\b/i,
    clause:
      '(("ineffective assistance" OR strickland) /p ("deficient performance" OR prejudice))',
    publicGroups: [
      ['"ineffective assistance"', 'strickland'],
      ['"deficient performance"', 'prejudice'],
    ],
  },
  {
    id: 'sufficiency',
    label: 'Sufficiency of the evidence',
    re: /\bsufficiency\b|\binsufficient evidence\b|\brational trier\b/i,
    clause:
      '(("sufficiency of the evidence" OR "insufficient evidence") /p ("rational trier" OR jackson))',
    publicGroups: [
      ['"sufficiency of the evidence"', '"insufficient evidence"'],
      ['"rational trier"', 'jackson'],
    ],
  },
  {
    id: 'sentencing',
    label: 'Sentencing',
    re: /\bsentenc(?:e|ing)\b|\bblakely\b|\bapprendi\b|\bcruel and unusual\b/i,
    clause:
      '(sentenc! /p (proportionality OR guideline! OR apprendi OR blakely OR "cruel and unusual"))',
    publicGroups: [
      ['sentencing', 'sentence'],
      [
        'proportionality',
        'guidelines',
        'apprendi',
        'blakely',
        '"cruel and unusual"',
      ],
    ],
  },
  {
    id: 'bail-detention',
    label: 'Bail and pretrial detention',
    re: /\bbail\b|\bpretrial detention\b|\bbond\b|\bpreventive detention\b/i,
    clause:
      '((bail OR bond OR "pretrial detention") /p (excessive OR detention OR danger! OR flight))',
    publicGroups: [
      ['bail', 'bond', '"pretrial detention"'],
      ['excessive', 'detention', 'dangerousness', 'flight'],
    ],
  },
  {
    id: 'identification',
    label: 'Eyewitness identification',
    re: /\bidentification\b|\blineup\b|\bshow-?up\b|\bsuggestive\b/i,
    clause:
      '(("eyewitness identification" OR lineup OR show-up OR showup) /p (suggest! OR reliability OR "due process"))',
    publicGroups: [
      ['"eyewitness identification"', 'lineup', 'show-up', 'showup'],
      ['suggestive', 'suggestiveness', 'reliability', '"due process"'],
    ],
  },
  {
    id: 'expert-forensic',
    label: 'Expert and forensic evidence',
    re: /\bdaubert\b|\bexpert\b|\bforensic\b|\bfrye\b|\breliab(?:le|ility)\b.*\b(?:expert|science|forensic)\b/i,
    clause:
      '((daubert OR frye OR expert OR forensic) /p (reliab! OR admissib! OR science OR scientific))',
    publicGroups: [
      ['daubert', 'frye', 'expert', 'forensic'],
      [
        'reliable',
        'reliability',
        'admissible',
        'admissibility',
        'science',
        'scientific',
      ],
    ],
  },
  {
    id: 'joinder-severance',
    label: 'Joinder and severance',
    re: /\bjoinder\b|\bseverance\b|\bmisjoinder\b|\bjoint trial\b|\bco-?defendant\b/i,
    clause:
      '((joinder OR severance OR misjoinder) /p (prejudice OR co-defendant OR "joint trial"))',
    publicGroups: [
      ['joinder', 'severance', 'misjoinder'],
      ['prejudice', 'co-defendant', '"joint trial"'],
    ],
  },
  {
    id: 'probable-cause',
    label: 'Probable cause',
    re: /\bprobable cause\b/i,
    clause: '("probable cause" /p (totality OR arrest OR "search warrant"))',
    publicGroups: [
      ['"probable cause"'],
      ['totality', 'arrest', '"search warrant"'],
    ],
  },
  {
    id: 'jury-instruction',
    label: 'Jury instructions',
    re: /\bjury instruction\b|\bjury charge\b|\blesser included\b/i,
    clause:
      '(("jury instruction" OR "jury charge") /p (error OR "lesser included"))',
    publicGroups: [
      ['"jury instruction"', '"jury charge"'],
      ['error', '"lesser included"'],
    ],
  },
  {
    id: 'double-jeopardy',
    label: 'Double jeopardy',
    re: /\bdouble jeopardy\b|\bmultiplicity\b|\bmultiple punishments\b/i,
    clause:
      '("double jeopardy" /p (multiplicity OR "multiple punishments" OR "same offense"))',
    publicGroups: [
      ['"double jeopardy"'],
      ['multiplicity', '"multiple punishments"', '"same offense"'],
    ],
  },
];

const stopWords = new Set(
  'a an the of and or to in on for with by is are was were what does do did can could should would case law legal about when defense criminal whether under after before motion issue counsel defendant evidence'.split(
    ' '
  )
);

const expanderRoots: Record<string, string> = {
  suppress: 'suppress!',
  suppression: 'suppress!',
  exclude: 'exclud!',
  exclusion: 'exclud!',
  custody: 'custod!',
  custodial: 'custod!',
  interrogate: 'interrogat!',
  interrogated: 'interrogat!',
  interrogation: 'interrogat!',
  voluntary: 'voluntar!',
  voluntariness: 'voluntar!',
  waive: 'waiv!',
  waived: 'waiv!',
  waiver: 'waiv!',
  inconsistent: 'inconsist!',
  inconsistency: 'inconsist!',
  contradict: 'contradict!',
  contradictory: 'contradict!',
  contradiction: 'contradict!',
  record: 'record!',
  recorded: 'record!',
  recording: 'record!',
  authenticate: 'authent!',
  authentication: 'authent!',
  reliability: 'reliab!',
  reliable: 'reliab!',
  admissible: 'admissib!',
  admissibility: 'admissib!',
  disclose: 'disclos!',
  disclosure: 'disclos!',
  disclosed: 'disclos!',
  impeach: 'impeach!',
  impeachment: 'impeach!',
  identify: 'identif!',
  identification: 'identif!',
  suggestive: 'suggest!',
  suggestiveness: 'suggest!',
  sentencing: 'sentenc!',
  sentence: 'sentenc!',
  seize: 'seiz!',
  seizure: 'seiz!',
};

const usCodePattern =
  /\b([1-9]|[1-4]\d|5[0-4])\s+U\.?\s*S\.?\s*C\.?\s*§?\s*(\d{1,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?)(?![\da-z-])/gi;
const reporterPattern =
  /\b\d{1,4}\s+(?:U\.?\s?S\.?|S\.?\s?Ct\.?|F\.?(?:\s?(?:2d|3d|4th))?|F\.\s?Supp\.?(?:\s?[23]d)?|N\.?\s?E\.?(?:\s?[23]d)?|N\.?\s?W\.?(?:\s?[23]d)?|S\.?\s?E\.?(?:\s?[23]d)?|S\.?\s?W\.?(?:\s?[23]d)?|P\.?(?:\s?[23]d)?|A\.?(?:\s?[23]d)?)\s+\d{1,4}[a-z]?\b/gi;
const keyNumberPattern = /\b\d{1,3}[A-Z]{0,4}k\d+(?:\.\d+)?\b/g;

function collapse(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function detectIssues(question: string) {
  const strong = issueDefinitions.filter(issue => issue.re.test(question));
  if (strong.length) return strong.slice(0, 4);
  return issueDefinitions
    .filter(issue => issue.weak?.test(question))
    .slice(0, 4);
}

const notPartyWord =
  /^(?:the|a|an|in|see|cf|compare|contrast|discuss|apply|applying|under|per|and|or|first|fourth|fifth|sixth|eighth|fourteenth|amendment|clause|court|police)$/i;

// Case names the lawyer typed, such as "Tennessee v. Garner". They lead the
// treatment search when no reporter citation was given.
function detectCaseNames(question: string) {
  const out: string[] = [];
  const pattern =
    /((?:[A-Z][\w.'&-]*\s+){0,2}[A-Z][\w.'&-]*)\s+v(?:s)?\.?\s+((?:[A-Z][\w.'&-]*)(?:\s+[A-Z][\w.'&-]*)?)/g;
  for (const match of question.matchAll(pattern)) {
    const first = match[1].split(/\s+/).filter(word => !notPartyWord.test(word));
    const second = match[2].split(/\s+/).filter(word => !notPartyWord.test(word));
    if (!first.length || !second.length) continue;
    const name = first.join(' ') + ' v. ' + second.join(' ').replace(/[.,;:]+$/, '');
    if (!out.includes(name)) out.push(name);
    if (out.length >= 3) break;
  }
  return out;
}

function detectUsCode(question: string) {
  const seen = new Set<string>();
  const out: { title: string; section: string }[] = [];
  for (const match of question.matchAll(usCodePattern)) {
    const key = match[1] + '-' + match[2].toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ title: match[1], section: match[2].toLowerCase() });
    }
    if (out.length >= 3) break;
  }
  return out;
}

function detectList(question: string, pattern: RegExp, limit: number) {
  return [
    ...new Set(
      [...question.matchAll(pattern)].map(match => collapse(match[0]))
    ),
  ].slice(0, limit);
}

function genericTerms(question: string) {
  const tokens = [
    ...new Set(
      (question.toLowerCase().match(/\b[a-z][a-z-]{2,}\b/g) ?? [])
        .filter(token => !stopWords.has(token))
        .filter(
          token => !/^(usc|section|statute|colorado|westlaw|lexis)$/.test(token)
        )
    ),
  ];
  return tokens.slice(0, 8).map(token => expanderRoots[token] ?? token);
}

function genericClause(question: string) {
  const terms = genericTerms(question);
  if (!terms.length) return '(criminal OR defense) /p (procedure OR evidence)';
  if (terms.length === 1) return terms[0];
  const first = terms.slice(0, Math.ceil(terms.length / 2)).join(' OR ');
  const second = terms.slice(Math.ceil(terms.length / 2)).join(' OR ');
  return '((' + first + ') /p (' + second + '))';
}

function booleanClause(question: string, issues: IssueDefinition[]) {
  if (!issues.length) return genericClause(question);
  if (issues.length === 1) return issues[0].clause;
  return '(' + issues.map(issue => issue.clause).join(' OR ') + ')';
}

function publicBoolean(groups: string[][], fallbackQuestion: string) {
  if (!groups.length) {
    const terms = genericTerms(fallbackQuestion).map(term =>
      term.replace(/!$/, '')
    );
    return terms.length ? terms.join(' AND ') : fallbackQuestion;
  }
  return groups.map(group => '(' + group.join(' OR ') + ')').join(' AND ');
}

function matchingParen(text: string, openIndex: number) {
  let depth = 0;
  let quote = false;
  for (let index = openIndex; index < text.length; index++) {
    const char = text[index];
    if (char === '"') quote = !quote;
    if (quote) continue;
    if (char === '(') depth++;
    if (char === ')') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function unwrapEditorialFields(query: string) {
  let out = '';
  let index = 0;
  const field = /^(?:sy\s*,\s*di|to)\s*\(/i;
  while (index < query.length) {
    const match = query.slice(index).match(field);
    if (!match) {
      out += query[index];
      index++;
      continue;
    }
    const openIndex = index + match[0].length - 1;
    const closeIndex = matchingParen(query, openIndex);
    if (closeIndex < 0) {
      out += query[index];
      index++;
      continue;
    }
    out += query.slice(index + match[0].length, closeIndex);
    index = closeIndex + 1;
  }
  return out;
}

function translateLexis(query: string) {
  return query
    .replace(/sy\s*,\s*di\s*\(/gi, 'HEADNOTES(')
    .replace(/\bTO\(/gi, 'HEADNOTES(')
    .replace(/\bCO\(/gi, 'COURT(')
    .replace(/\bDA\((?:aft|after)\s+([^()]+)\)/gi, 'date aft $1')
    .replace(/\bDA\((?:bef|before)\s+([^()]+)\)/gi, 'date bef $1')
    .replace(/\s*%\s*/g, ' AND NOT ')
    .replace(/([A-Za-z])\*(?=[A-Za-z])/g, '$1?')
    .replace(/\s+/g, ' ')
    .trim();
}

function translateCourtListener(query: string) {
  let out = unwrapEditorialFields(query.trim());
  out = out
    .replace(/(?:AND|&)\s*(?:CO|DA)\([^()]*\)/gi, '')
    .replace(/\b(?:CO|DA)\([^()]*\)\s*(?:AND|&)?/gi, '')
    .replace(/\bATLEAST(\d+)\(([^()]*)\)/gi, '$2')
    .replace(/\s\/\d+\s/g, ' AND ')
    .replace(/\s\/[sp]\s/gi, ' AND ')
    .replace(/\s\+\d+\s/g, ' AND ')
    .replace(/\s\+[sp]\s/gi, ' AND ')
    .replace(/([\p{L}\p{N}])!(?=\s|\)|$)/gu, '$1*')
    .replace(/(^|\s)#(?=[\p{L}])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

function westlawGroupClause(groups: string[][]) {
  return groups.map(group => '(' + group.join(' OR ') + ')').join(' AND ');
}

function providerSet(input: {
  westlaw?: string;
  natural?: string;
  lexis?: string;
  publicQuery?: string;
  govinfo?: string;
  cap?: string;
  westlawNotes?: string[];
  lexisNotes?: string[];
  publicNotes?: string[];
  govinfoNotes?: string[];
  capNotes?: string[];
}): Record<LegalQueryProvider, ProviderQuery> {
  return {
    westlaw: {
      query: input.westlaw,
      notes: input.westlawNotes ?? [],
    },
    lexis: {
      query:
        input.lexis ??
        (input.westlaw ? translateLexis(input.westlaw) : input.natural),
      notes: input.lexisNotes ?? [],
    },
    courtlistener: {
      query:
        input.publicQuery ??
        (input.westlaw ? translateCourtListener(input.westlaw) : input.natural),
      notes: input.publicNotes ?? [],
    },
    govinfo: {
      query: input.govinfo,
      notes: input.govinfoNotes ?? [],
    },
    cap: {
      query: input.cap,
      notes: input.capNotes ?? [],
    },
  };
}

export function translateLegalQuery(
  query: string,
  provider: Exclude<LegalQueryProvider, 'govinfo' | 'cap'>
) {
  if (provider === 'westlaw') return query;
  if (provider === 'lexis') return translateLexis(query);
  return translateCourtListener(query);
}

const plannerMethodology = [
  'Pair a natural-language search with a precision Boolean Terms & Connectors search; do not rely on either mode alone.',
  'Resolve exact statutes and rules first, then use annotated statutes and notes of decisions to find interpretive cases.',
  'Search synopsis/digest or headnote fields so the issue is significant, not merely mentioned; after finding one good case, expand through its exact editorial headnote or Key Number rather than inventing a number.',
  'Look backward at cases cited by a good case and forward through citing references; validate every lead with KeyCite or Shepard’s before reliance.',
  'Run adverse-authority and negative-treatment searches so counsel sees unfavorable law early. Public treatment probes are not citator replacements.',
  'Use court and date field restrictions deliberately; never let an automatic date restriction exclude seminal authority unless counsel asks for it.',
];

export function buildLegalQueryPlan(questionInput: string): LegalQueryPlan {
  const question = collapse(questionInput).slice(0, 2000);
  const analysisQuestion = question.replace(/\[name\]/gi, ' ');
  const issues = detectIssues(analysisQuestion);
  const usCode = detectUsCode(analysisQuestion);
  const cases = detectList(analysisQuestion, reporterPattern, 3);
  const keyNumbers = detectList(analysisQuestion, keyNumberPattern, 2);
  const caseNames = detectCaseNames(analysisQuestion);
  const core = booleanClause(analysisQuestion, issues);
  const primary = issues[0];
  const publicCore = publicBoolean(
    primary?.publicGroups ?? [],
    analysisQuestion
  );
  const firstUsCode = usCode[0];
  const firstCase = cases[0];
  const firstKeyNumber = keyNumbers[0];
  const headnoteTerms = primary
    ? westlawGroupClause(primary.publicGroups)
    : core;
  const headnoteCore = firstKeyNumber
    ? 'TO(' + firstKeyNumber + ')'
    : 'sy,di(' + headnoteTerms + ')';
  const treatmentTerms =
    '(overrul! OR abrogat! OR revers! OR vacat! OR distinguish! OR limit! OR criticiz! OR "no longer good law")';
  const caseAlternatives = firstCase
    ? [...new Set([firstCase, firstCase.replace(/\./g, '')])]
        .map(value => '"' + value.replace(/"/g, '') + '"')
        .join(' OR ')
    : '';
  const namedCases = caseNames
    .map(name => '"' + name.replace(/"/g, '') + '"')
    .join(' OR ');
  const treatmentCore = firstCase
    ? '(' + caseAlternatives + ') /p ' + treatmentTerms
    : namedCases
      ? '(' + namedCases + ') /p ' + treatmentTerms
      : core + ' /p ' + treatmentTerms;
  const statuteCore = firstUsCode
    ? '"' + firstUsCode.title + ' U.S.C. § ' + firstUsCode.section + '"'
    : core + ' /p (statute OR rule OR section)';

  const angles: LegalQueryAngle[] = [
    {
      id: 'precision-boolean',
      label: 'Terms & connectors',
      purpose: 'Finds cases that discuss this issue in depth, not just in passing.',
      methodology:
        'Uses OR synonym groups with paragraph proximity and synopsis/digest editorial fields. Westlaw /p means same paragraph; Lexis treats /p as approximately 75 words. Counsel can loosen /p to /n or remove the field restriction if recall is too narrow.',
      providers: providerSet({
        westlaw: 'sy,di(' + core + ')',
        publicQuery: publicCore,
        westlawNotes: [
          'Terms & Connectors: /p same paragraph, /s same sentence, /n within n terms, ! root expander, * universal character, % exclusion.',
        ],
        lexisNotes: [
          'Lexis translation preserves /p, /s, /n, ATLEASTn and !; Westlaw universal * becomes Lexis ?; % becomes AND NOT.',
        ],
        publicNotes: [
          'CourtListener does not implement commercial /p or editorial synopsis/digest fields, so proximity is translated into explicit grouped Boolean AND/OR and trailing ! becomes wildcard *. Court/date field restrictions and ATLEAST frequency limits are not portable; apply public filters separately.',
        ],
      }),
    },
    {
      id: 'natural-language',
      label: 'Plain-English search',
      purpose:
        'Capture conceptual relevance and ranking signals that Boolean queries can miss.',
      methodology:
        'Run alongside the precision Boolean search, especially at the start of research or when the defense theory is not yet reduced to stable terms.',
      providers: providerSet({
        natural: question,
        westlaw: question,
        publicQuery: question,
        westlawNotes: [
          'Natural-language and Boolean results should be compared, not treated as duplicates.',
        ],
        lexisNotes: [
          'Run as a natural-language search separately from the Boolean translation.',
        ],
        publicNotes: [
          'Public natural-language query uses the exact reviewed question without Boolean operators.',
        ],
      }),
    },
    {
      id: 'statute-rule',
      label: 'Statute or rule',
      purpose:
        'Resolve the governing text before relying on case interpretation.',
      methodology:
        'Search the exact statute or rule first, then use annotated-code notes of decisions. Annotations are research leads and must be opened in the underlying cases.',
      providers: providerSet({
        westlaw: statuteCore,
        publicQuery: translateCourtListener(statuteCore),
        govinfo: firstUsCode
          ? firstUsCode.title + ' U.S.C. § ' + firstUsCode.section
          : undefined,
        westlawNotes: [
          'After retrieving the section, use annotated statutes and notes of decisions for interpretive cases.',
        ],
        lexisNotes: [
          'After retrieving the section, use statute annotations and citing references for interpretive cases.',
        ],
        publicNotes: [
          'Public sources do not provide commercial annotated-code editorial analysis.',
        ],
        govinfoNotes: firstUsCode
          ? [
              'GovInfo lookup is limited to the exact whole U.S. Code section; annotations and currentness still require verification.',
            ]
          : [
              'No exact U.S. Code citation detected, so no GovInfo section lookup is planned.',
            ],
      }),
    },
    {
      id: 'headnote-key-number',
      label: 'Headnotes & Key Numbers',
      purpose:
        'Expand from editorially indexed points of law instead of relying only on keywords.',
      methodology:
        'West synopsis and digest fields contain editorial summaries, headnotes, topics, and Key Numbers. Once one good case is found, use its exact headnote, topic, Key Number, and citing references for that headnote. Do not invent a Key Number.',
      providers: providerSet({
        westlaw: headnoteCore,
        lexis: 'HEADNOTES(' + translateLexis(headnoteTerms) + ')',
        publicQuery: publicCore,
        cap: firstCase,
        westlawNotes: [
          firstKeyNumber
            ? 'Uses the exact Key Number detected in the question. Verify its topic and scope in Westlaw.'
            : 'No exact Key Number was detected; this starts in synopsis/digest and counsel should substitute the exact TO/Key Number from one good case.',
        ],
        lexisNotes: [
          'Translated into Lexis HEADNOTES terms. West Key Numbers are West-only; use Lexis headnote topics and headnote-specific citing references after finding a good case.',
        ],
        publicNotes: [
          'Public sources lack West Key Numbers and Lexis editorial headnotes; this is an approximate keyword expansion only.',
        ],
        capNotes: firstCase
          ? [
              'CAP can look up the exact cited reporter case when freely available.',
            ]
          : ['No reporter citation detected for a CAP exact-case lookup.'],
      }),
    },
    {
      id: 'negative-treatment',
      label: 'Negative treatment',
      purpose:
        'Surface harmful authority and treatment risks before they surprise the defense.',
      methodology:
        'Search for overruling, abrogation, reversal, vacatur, distinguishing, limitation, and criticism. This query is a lead generator only: KeyCite or Shepard’s must validate history, negative treatment, and citing references for the precise point of law.',
      providers: providerSet({
        westlaw: treatmentCore,
        publicQuery: translateCourtListener(treatmentCore),
        cap: firstCase,
        westlawNotes: [
          'Run KeyCite on every lead authority: red/yellow/blue-striped flags, direct history, negative citing references, and overruling risk.',
        ],
        lexisNotes: [
          'Run Shepard’s on every lead authority: red/orange/yellow signals, history, treatment, and citing references for the relevant headnote.',
        ],
        publicNotes: [
          'A public keyword treatment probe is not a citator check and cannot establish that authority remains good law.',
        ],
        capNotes: firstCase
          ? [
              'Use the exact citation to retrieve the base case; CAP does not provide a citator.',
            ]
          : ['No reporter citation detected for a CAP exact-case lookup.'],
      }),
    },
  ];

  return {
    question,
    issues: issues.map(issue => ({ id: issue.id, label: issue.label })),
    citations: { usCode, cases, caseNames, keyNumbers },
    angles,
    methodology: plannerMethodology,
  };
}
