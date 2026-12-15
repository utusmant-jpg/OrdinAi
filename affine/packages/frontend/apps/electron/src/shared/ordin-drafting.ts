import type { PriorFinding } from './ordin-case';
import type {
  LegalPinpointPart,
  ResearchBindingRank,
  ResearchPinpoint,
  ResearchTreatmentStatus,
} from './ordin-research';

export type DefenseAuthority = {
  id: string;
  title: string;
  citation: string;
  court: string;
  date: string;
  publisher: string;
  url: string;
  passage: string;
  excerpt: string;
  posture: 'supporting' | 'adverse';
  weight: 'binding' | 'persuasive' | 'unverified';
  treatment: string;
  edition?: string;
  pinpoint?: string;
  pinpointLabel?: string;
  pinpointFragment?: string;
  pinpointKind?: 'reporter-page' | 'paragraph' | 'statute-subsection';
  sourcePart?: LegalPinpointPart;
  treatmentStatus?: ResearchTreatmentStatus;
  treatmentDepth?: 1 | 2 | 3 | 4;
  bindingRank?: ResearchBindingRank;
  topics?: string[];
  holding?: string;
};
export type CountSource = {
  fileId: string;
  locator: string;
  count: string;
  allegedDate: string;
  sha256?: string;
};
export type FindingReview = {
  status: PriorFinding['status'];
  correction: string;
  reason: string;
  at: number;
  law?: { authorityId: string; edition: string; instruction: string };
};
export type DefenseFinding = PriorFinding & {
  /** Generated alongside a draft, as distinct from a deliberate save. */
  automaticDraft?: true;
  countSource?: CountSource;
  history?: FindingReview[];
  authorities?: DefenseAuthority[];
  comparisonKind?: 'cross-exhibit-contradiction';
  secondFileId?: string;
  secondLocator?: string;
  secondObservation?: string;
};
export const packetNames = {
  discovery: 'Supplemental discovery request',
  witness: 'Witness examination outline',
  hearing: 'Hearing preparation packet',
  motion: 'Motion to suppress draft',
};

export function packetFileName(
  kind: keyof typeof packetNames,
  project: string
) {
  return (
    (project
      .replace(/[^\p{L}\p{N} -]+/gu, ' ')
      .trim()
      .slice(0, 75) || 'Project') +
    ' - ' +
    packetNames[kind] +
    '.txt'
  );
}

export const statementAssessments = {
  contradiction: 'Actual contradiction',
  'different-clock': 'Different clock',
  'separate-incident': 'Separate incident',
  'approximate-recollection': 'Approximate recollection',
  omission: 'Omission, not a contradiction',
  'lookalike-nonissue': 'Lookalike nonissue',
} as const;
export type StatementAssessment = keyof typeof statementAssessments;
export type StatementPairReview = {
  assessment: StatementAssessment;
  reason: string;
  reviewedAt: number;
};
export const hearingExhibitStatuses = {
  proposed: 'Proposed',
  offered: 'Offered',
  admitted: 'Admitted',
} as const;
export type HearingExhibitStatus = keyof typeof hearingExhibitStatuses;
export type HearingExhibit = {
  id: string;
  fileId: string;
  locator: string;
  label: string;
  status: HearingExhibitStatus;
  digest: string;
  pinnedAt: number;
  updatedAt: number;
};
export type WitnessStatementPair = {
  id: string;
  witness: string;
  priorFindingId: string;
  laterFindingId: string;
  assessment: StatementAssessment;
  reason: string;
  createdAt: number;
  updatedAt: number;
  reviews: StatementPairReview[];
};
const assessmentIds = Object.keys(statementAssessments);

function validCountSource(value: unknown): value is CountSource {
  const row = value as CountSource | null;
  return (
    !!row &&
    [row.fileId, row.locator, row.count, row.allegedDate].every(
      v => typeof v === 'string'
    ) &&
    !!row.fileId &&
    !!row.locator &&
    !!row.count &&
    (!row.sha256 || typeof row.sha256 === 'string')
  );
}
function validReview(value: unknown): value is FindingReview {
  const row = value as FindingReview | null;
  return (
    !!row &&
    ['proposed', 'confirmed', 'disputed'].includes(row.status) &&
    Number.isFinite(row.at) &&
    typeof row.correction === 'string' &&
    typeof row.reason === 'string' &&
    (row.law === undefined ||
      (!!row.law &&
        [row.law.authorityId, row.law.edition, row.law.instruction].every(
          v => typeof v === 'string' && !!v.trim()
        )))
  );
}
export function validFinding(row: unknown): row is DefenseFinding {
  if (!row || typeof row !== 'object') return false;
  const v = row as Record<string, unknown>;
  return (
    [
      'id',
      'charge',
      'element',
      'observation',
      'correction',
      'witness',
      'nextStep',
      'locator',
    ].every(k => typeof v[k] === 'string') &&
    (v.automaticDraft === undefined || v.automaticDraft === true) &&
    (v.countSource === undefined || validCountSource(v.countSource)) &&
    (v.history === undefined ||
      (Array.isArray(v.history) && v.history.every(validReview))) &&
    (v.question === undefined || typeof v.question === 'string') &&
    ['supports', 'undermines', 'unresolved'].includes(String(v.direction)) &&
    ['proposed', 'confirmed', 'disputed'].includes(String(v.status)) &&
    (v.sourceState === undefined ||
      ['current', 'unlinked', 'changed', 'unavailable'].includes(
        String(v.sourceState)
      )) &&
    typeof v.privateNote === 'boolean' &&
    (v.fileId === undefined || typeof v.fileId === 'string') &&
    (v.comparisonKind === undefined ||
      v.comparisonKind === 'cross-exhibit-contradiction') &&
    (v.secondFileId === undefined || typeof v.secondFileId === 'string') &&
    (v.secondLocator === undefined || typeof v.secondLocator === 'string') &&
    (v.secondObservation === undefined ||
      typeof v.secondObservation === 'string') &&
    (v.comparisonKind === undefined ||
      (typeof v.secondFileId === 'string' &&
        typeof v.secondLocator === 'string' &&
        typeof v.secondObservation === 'string')) &&
    (v.comparisonKind !== undefined ||
      (v.secondFileId === undefined &&
        v.secondLocator === undefined &&
        v.secondObservation === undefined))
  );
}
export function validHearingExhibit(row: unknown): row is HearingExhibit {
  if (!row || typeof row !== 'object') return false;
  const v = row as Record<string, unknown>;
  return (
    ['id', 'fileId', 'locator', 'label', 'digest'].every(
      k => typeof v[k] === 'string'
    ) &&
    String(v.locator).length <= 240 &&
    String(v.label).length <= 120 &&
    /^[\da-f]{64}$/.test(String(v.digest)) &&
    Object.keys(hearingExhibitStatuses).includes(String(v.status)) &&
    typeof v.pinnedAt === 'number' &&
    Number.isFinite(v.pinnedAt) &&
    typeof v.updatedAt === 'number' &&
    Number.isFinite(v.updatedAt)
  );
}
export function validStatementPair(row: unknown): row is WitnessStatementPair {
  if (!row || typeof row !== 'object') return false;
  const v = row as Record<string, unknown>;
  const review = (item: unknown) => {
    if (!item || typeof item !== 'object') return false;
    const r = item as Record<string, unknown>;
    return (
      assessmentIds.includes(String(r.assessment)) &&
      typeof r.reason === 'string' &&
      typeof r.reviewedAt === 'number' &&
      Number.isFinite(r.reviewedAt)
    );
  };
  return (
    ['id', 'witness', 'priorFindingId', 'laterFindingId', 'reason'].every(
      k => typeof v[k] === 'string'
    ) &&
    assessmentIds.includes(String(v.assessment)) &&
    v.priorFindingId !== v.laterFindingId &&
    typeof v.createdAt === 'number' &&
    Number.isFinite(v.createdAt) &&
    typeof v.updatedAt === 'number' &&
    Number.isFinite(v.updatedAt) &&
    Array.isArray(v.reviews) &&
    v.reviews.length > 0 &&
    v.reviews.every(review)
  );
}
export function findingSourceState(
  row: DefenseFinding,
  files: { id: string; sha256?: string }[]
) {
  if (row.sourceState === 'changed' || row.sourceState === 'unavailable')
    return row.sourceState;
  if (row.countSource) {
    const instrument = files.find(file => file.id === row.countSource?.fileId);
    if (!instrument) return 'unavailable';
    if (row.countSource.sha256 && instrument.sha256 !== row.countSource.sha256)
      return 'changed';
  }
  if (row.fileId)
    return row.sourceState !== 'unlinked' &&
      files.some(file => file.id === row.fileId) &&
      (!row.secondFileId || files.some(file => file.id === row.secondFileId))
      ? 'current'
      : 'unavailable';
  if (row.sourceState === 'current' || (!row.sourceState && row.locator.trim()))
    return 'unavailable';
  return 'unlinked';
}
export function canIncludeFinding(
  row: DefenseFinding,
  files: { id: string }[]
) {
  const source = findingSourceState(row, files);
  return !row.privateNote && (source === 'current' || source === 'unlinked');
}
function findingAccount(row: DefenseFinding) {
  return row.correction || row.observation;
}

export function normalizedLegalText(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}
export function legalPinpointName(pinpoint: ResearchPinpoint) {
  if (pinpoint.kind === 'reporter-page')
    return 'reporter page ' + pinpoint.label;
  if (pinpoint.kind === 'paragraph') return 'paragraph ' + pinpoint.label;
  return 'statute subsection ' + pinpoint.label;
}
export function legalPinpointMatches(
  source: { pinpoints?: ResearchPinpoint[] },
  passage: string
) {
  const wanted = normalizedLegalText(passage);
  if (!wanted) return [];
  return (source.pinpoints ?? []).filter(pinpoint =>
    normalizedLegalText(pinpoint.text).includes(wanted)
  );
}

export function authorityIssues(authority: DefenseAuthority) {
  const issues: string[] = [];
  if (!authority.citation.trim()) issues.push('missing citation');
  if (!authority.passage.trim())
    issues.push('missing exact supporting passage');
  else if (!authority.excerpt.includes(authority.passage))
    issues.push('passage is not verbatim in the saved authority text');
  if (!authority.url.trim()) issues.push('missing authority source');
  return issues;
}
function authorityBindingRankText(authority: DefenseAuthority) {
  switch (authority.bindingRank) {
    case 'enacted-law':
      return 'enacted law';
    case 'supreme-court':
      return 'U.S. Supreme Court authority';
    case 'selected-court':
      return 'selected-court authority';
    case 'home-jurisdiction':
      return 'home-jurisdiction authority';
    case 'persuasive-court':
      return 'persuasive-court authority';
    default:
      return 'unverified';
  }
}

function authorityLines(authority: DefenseAuthority) {
  return [
    (authority.posture === 'adverse'
      ? 'Adverse authority: '
      : 'Supporting authority: ') +
      authority.citation +
      ' — ' +
      authority.title,
    'Court/jurisdiction: ' + (authority.court.trim() || 'not verified'),
    'Date: ' + (authority.date.trim() || 'not verified'),
    'Precedential weight: ' +
      (authority.weight === 'unverified'
        ? 'not verified by counsel'
        : authority.weight),
    'Counsel classification: ' +
      (authority.posture === 'adverse' ? 'adverse' : 'supporting') +
      '; source part: ' +
      (authority.sourcePart && authority.sourcePart !== 'unverified'
        ? authority.sourcePart.replace('_', ' ')
        : 'unverified'),
    'Legal pinpoint: ' +
      (authority.pinpoint?.trim()
        ? authority.pinpoint
        : 'unverified — no reporter page, numbered paragraph, or statute subsection was verified'),
    'Edition/version: ' +
      (authority.edition?.trim() ||
        'unverified or not applicable to this authority'),
    'Treatment: ' +
      (authority.treatment.trim() ||
        'Unverified — no current-law or subsequent-treatment check was performed.') +
      (authority.treatmentStatus
        ? ' [' + authority.treatmentStatus.replace('-', ' ') + ']'
        : ''),
    'Binding court rank: ' + authorityBindingRankText(authority),
    ...(authority.holding?.trim()
      ? ['Extracted key holding: ' + authority.holding.trim()]
      : []),
    ...(authority.topics?.length
      ? ['Headnote/topic leads: ' + authority.topics.join('; ')]
      : []),
    'Exact supporting passage: “' + authority.passage + '”',
    'Authority source: ' +
      [authority.publisher, authority.url].filter(Boolean).join(' · '),
  ];
}

export type MotionDraftCheck = {
  level: 'pass' | 'warning' | 'error';
  text: string;
};
function citationKeys(text: string, prefix: 'E' | 'A') {
  return [
    ...new Set(
      [...text.matchAll(new RegExp('\\[' + prefix + ':([-\\w]+)\\]', 'g'))].map(
        match => match[1]
      )
    ),
  ];
}
function citationOriginalDigests(draft: string, key: string, fileId: string) {
  const escapedFileId = fileId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const originalPattern = new RegExp(
    '\\boriginal\\s+' + escapedFileId + '(?=\\s*(?:·|$))'
  );
  return draft
    .split('\n')
    .filter(line => line.includes(key) && originalPattern.test(line))
    .flatMap(line =>
      Array.from(line.matchAll(/SHA-256: ([\da-f]{64})/g), match => match[1])
    );
}
export function motionDraftReview(
  draft: string,
  rows: DefenseFinding[],
  files: { id: string; name: string }[],
  digests: Record<string, string> = {}
): MotionDraftCheck[] {
  const checks: MotionDraftCheck[] = [];
  if (!/COUNSEL REVIEW DRAFT/i.test(draft))
    checks.push({
      level: 'error',
      text: 'The counsel-review-only label was removed from the motion draft.',
    });
  else
    checks.push({
      level: 'pass',
      text: 'Counsel-review-only label is present.',
    });
  const propositionLines = draft.split('\n');
  for (const line of propositionLines.filter(row =>
    /proposed factual proposition/i.test(row)
  ))
    if (!/\[E:[-\w]+\]/.test(line))
      checks.push({
        level: 'error',
        text: 'A proposed factual proposition is not tied to an evidence citation key.',
      });
  for (const line of propositionLines.filter(row =>
    /proposed legal proposition/i.test(row)
  ))
    if (!/\[A:[-\w]+\]/.test(line))
      checks.push({
        level: 'error',
        text: 'A proposed legal proposition is not tied to an authority citation key.',
      });
  const evidenceIds = citationKeys(draft, 'E');
  if (!evidenceIds.length)
    checks.push({
      level: 'error',
      text: 'No factual proposition is tied to an evidence citation key.',
    });
  for (const id of evidenceIds) {
    const row = rows.find(item => item.id === id);
    if (!row) {
      checks.push({
        level: 'error',
        text:
          'Evidence citation [E:' + id + '] no longer matches a saved finding.',
      });
      continue;
    }
    const file = files.find(item => item.id === row.fileId);
    if (row.countSource && !row.privateNote) {
      const count = row.countSource;
      const verified = digests[count.fileId];
      if (
        !files.some(f => f.id === count.fileId) ||
        !/^[a-f0-9]{64}$/.test(verified ?? '') ||
        (count.sha256 && verified !== count.sha256) ||
        !citationOriginalDigests(
          draft,
          '[E:' + id + ']',
          count.fileId
        ).includes(verified)
      ) {
        checks.push({
          level: 'error',
          text: 'Charging document for [E:' + id + '] could not be verified.',
        });
      }
    }
    if (row.sourceState === 'changed' || row.sourceState === 'unavailable')
      checks.push({
        level: 'error',
        text: 'Evidence citation [E:' + id + '] requires a current source.',
      });
    if (row.privateNote)
      checks.push({
        level: 'error',
        text:
          'Evidence citation [E:' + id + '] refers to a private counsel note.',
      });
    else if (!file)
      checks.push({
        level: 'warning',
        text:
          'Evidence citation [E:' +
          id +
          '] has no current linked original; treat the factual proposition as unverified.',
      });
    else if (!/^[\da-f]{64}$/.test(digests[file.id] ?? ''))
      checks.push({
        level: 'error',
        text:
          'The original for evidence citation [E:' +
          id +
          '] could not be verified.',
      });
    else {
      const key = '[E:' + id + ']';
      const shownDigests = citationOriginalDigests(draft, key, file.id);
      if (!shownDigests.length)
        checks.push({
          level: 'error',
          text:
            'Evidence citation ' +
            key +
            ' does not display the verified SHA-256 digest.',
        });
      else if (shownDigests.some(digest => digest !== digests[file.id]))
        checks.push({
          level: 'error',
          text:
            'Evidence citation ' +
            key +
            ' displays a SHA-256 digest that does not match the verified original.',
        });
      else
        checks.push({
          level: 'pass',
          text:
            'Evidence citation [E:' + id + '] matches the verified original.',
        });
    }
    if (!row.privateNote && row.secondFileId) {
      const secondFile = files.find(item => item.id === row.secondFileId);
      const key = '[E:' + id + ']';
      if (!secondFile)
        checks.push({
          level: 'error',
          text:
            'Second evidence citation ' +
            key +
            ' has no current linked original; treat the paired account as unverified.',
        });
      else if (!/^[\da-f]{64}$/.test(digests[secondFile.id] ?? ''))
        checks.push({
          level: 'error',
          text:
            'The second original for evidence citation ' +
            key +
            ' could not be verified.',
        });
      else {
        const shownDigests = citationOriginalDigests(draft, key, secondFile.id);
        if (!shownDigests.length)
          checks.push({
            level: 'error',
            text:
              'Second evidence citation ' +
              key +
              ' does not display the verified SHA-256 digest.',
          });
        else if (shownDigests.some(digest => digest !== digests[secondFile.id]))
          checks.push({
            level: 'error',
            text:
              'Second evidence citation ' +
              key +
              ' displays a SHA-256 digest that does not match the verified original.',
          });
        else
          checks.push({
            level: 'pass',
            text:
              'Second evidence citation ' +
              key +
              ' matches the verified original.',
          });
      }
    }
    if (row.status !== 'confirmed')
      checks.push({
        level: 'warning',
        text:
          'Factual proposition [E:' +
          id +
          '] remains ' +
          row.status +
          ' rather than confirmed by counsel.',
      });
    if (row.direction === 'unresolved')
      checks.push({
        level: 'warning',
        text: 'Factual proposition [E:' + id + '] is still marked unresolved.',
      });
  }
  const authorityIds = citationKeys(draft, 'A');
  if (!authorityIds.length)
    checks.push({
      level: 'error',
      text: 'No legal proposition is tied to an authority citation key.',
    });
  const citedRows = new Set<string>();
  for (const id of authorityIds) {
    const owner = rows.find(item =>
      (item.authorities ?? []).some(authority => authority.id === id)
    );
    const authority = owner?.authorities?.find(item => item.id === id);
    if (!owner || !authority) {
      checks.push({
        level: 'error',
        text:
          'Authority citation [A:' + id + '] no longer matches saved research.',
      });
      continue;
    }
    citedRows.add(owner.id);
    if (owner.privateNote)
      checks.push({
        level: 'error',
        text:
          'Authority citation [A:' + id + '] refers to a private counsel note.',
      });
    if (!authority.excerpt.includes(authority.passage))
      checks.push({
        level: 'error',
        text:
          'Authority citation [A:' +
          id +
          '] is not verbatim in the saved source text.',
      });
    else
      checks.push({
        level: 'pass',
        text:
          'Authority citation [A:' +
          id +
          '] remains verbatim in its saved source.',
      });
    const proposition = 'Proposed legal proposition [A:' + authority.id + ']: ';
    const quotation = proposition + authority.passage;
    const citationLine = 'Authority citation [A:' + authority.id + ']:';
    const exactQuotation = new RegExp(
      escapeLiteral(quotation) +
        '[ \\t]*(?:\\r?\\n[ \\t]*)+' +
        escapeLiteral(citationLine)
    );
    if (!draft.endsWith(quotation) && !exactQuotation.test(draft))
      checks.push({
        level: 'error',
        text:
          'Authority citation [A:' +
          id +
          '] no longer quotes the saved authority passage exactly.',
      });
    if (!authority.pinpoint?.trim())
      checks.push({
        level: 'warning',
        text:
          'Authority citation [A:' +
          id +
          '] uses an explicitly unverified pinpoint; counsel must verify the locator before filing.',
      });
    if (authority.posture === 'adverse')
      checks.push({
        level: 'warning',
        text:
          'Adverse authority [A:' +
          id +
          '] is included and requires counsel review before filing.',
      });
  }
  for (const id of evidenceIds) {
    const row = rows.find(item => item.id === id);
    if (
      row &&
      citedRows.has(row.id) &&
      !(row.authorities ?? []).some(
        authority => authority.posture === 'adverse'
      )
    )
      checks.push({
        level: 'warning',
        text:
          'No adverse authority is saved for factual proposition [E:' +
          id +
          ']; this is not a statement that none exists.',
      });
  }
  return checks;
}

export function parseRedactionTerms(input: string) {
  const seen = new Set<string>();
  return input
    .split(/\r?\n/)
    .map(term => term.trim())
    .filter(term => {
      if (!term || seen.has(term.toLowerCase())) return false;
      seen.add(term.toLowerCase());
      return true;
    });
}
function escapeLiteral(term: string) {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
export function applyPacketRedactions(text: string, terms: string[]) {
  let redacted = text,
    count = 0;
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(escapeLiteral(term), 'gi');
    redacted = redacted.replace(pattern, () => {
      count++;
      return '[redacted]';
    });
  }
  return { text: redacted, count };
}
export function defensePacket(
  kind: keyof typeof packetNames,
  rows: DefenseFinding[],
  files: { id: string; name: string }[],
  digests: Record<string, string> = {},
  pairs: WitnessStatementPair[] = []
) {
  if (!rows.length || rows.some(row => !canIncludeFinding(row, files)))
    return {
      error:
        'Choose shared findings with a current source or no linked source.',
    };
  if (
    rows.some(
      row =>
        row.countSource?.sha256 &&
        digests[row.countSource.fileId] &&
        row.countSource.sha256 !== digests[row.countSource.fileId]
    )
  )
    return {
      error: 'Check the version of the charging document before continuing.',
    };
  if (kind === 'discovery' && rows.some(r => r.direction !== 'unresolved'))
    return { error: 'Select unresolved findings for a discovery request.' };
  if (
    kind === 'witness' &&
    rows.some(r => !r.witness.trim() || r.witness !== rows[0].witness)
  )
    return { error: 'Select findings for the same named witness.' };
  const authorityProblem = rows.flatMap(row =>
    (row.authorities ?? []).flatMap(authority =>
      authorityIssues(authority).map(
        issue => row.charge + ' / ' + row.element + ': ' + issue
      )
    )
  )[0];
  if (authorityProblem)
    return { error: 'Check legal authority: ' + authorityProblem + '.' };
  const citationTail = (file: { id: string }) =>
    'original ' +
    file.id +
    (digests[file.id] ? ' · SHA-256: ' + digests[file.id] : '');
  const originalCitation = (file: { id: string; name: string }) =>
    file.name + ' · ' + citationTail(file);
  const sourceLine = (row: DefenseFinding) => {
    const file = files.find(f => f.id === row.fileId);
    return file
      ? file.name + ' · ' + row.locator + ' · ' + citationTail(file)
      : 'No source linked';
  };
  const secondSourceLine = (row: DefenseFinding) => {
    if (!row.secondFileId) return undefined;
    const file = files.find(f => f.id === row.secondFileId);
    return file
      ? file.name +
          ' · ' +
          (row.secondLocator || '') +
          ' · ' +
          citationTail(file)
      : 'Second source unavailable';
  };
  const lines =
    kind === 'motion'
      ? [
          packetNames[kind],
          'COUNSEL REVIEW DRAFT — NOT FOR FILING',
          'Every factual and legal proposition below carries an internal citation key so counsel can recheck it before use.',
        ]
      : [packetNames[kind], 'Draft for counsel review'];
  if (kind === 'witness') lines.push('Witness: ' + rows[0].witness);
  if (kind === 'witness') {
    const selectedIds = new Set(
      rows.filter(row => row.fileId && row.locator.trim()).map(row => row.id)
    );
    const comparisons = pairs.filter(
      pair =>
        pair.assessment === 'contradiction' &&
        selectedIds.has(pair.priorFindingId) &&
        selectedIds.has(pair.laterFindingId)
    );
    if (comparisons.length) {
      lines.push(
        '',
        'Counsel-assessed witness account comparisons',
        'Verification boundary: Ordin preserves these quotations and original locations; it does not independently verify whether the accounts factually conflict.'
      );
      comparisons.forEach((pair, index) => {
        const prior = rows.find(row => row.id === pair.priorFindingId);
        const later = rows.find(row => row.id === pair.laterFindingId);
        if (!prior || !later) return;
        lines.push('', 'Comparison ' + (index + 1));
        for (const [label, row] of [
          ['Prior account', prior],
          ['Later account', later],
        ] as const) {
          lines.push(
            label + ': ' + row.observation,
            'Question answered: ' + (row.question || 'Not recorded'),
            'Source: ' + sourceLine(row)
          );
        }
        lines.push(
          'Counsel assessment: Actual contradiction',
          'Counsel examination use: Establish which question each account answered, then use both original locations before confronting the witness.'
        );
        if (pair.reason) lines.push('Counsel note: ' + pair.reason);
      });
    }
  }
  if (kind === 'hearing') {
    lines.push('', 'Proposed exhibit index');
    const exhibits = files.filter(f =>
      rows.some(
        r =>
          r.fileId === f.id ||
          r.secondFileId === f.id ||
          r.countSource?.fileId === f.id
      )
    );
    lines.push(
      ...(exhibits.length
        ? exhibits.map(f => originalCitation(f))
        : ['No original exhibits linked.'])
    );
  }
  rows.forEach((r, i) => {
    lines.push('', i + 1 + '. ' + r.charge + ' — ' + r.element);
    const count = r.countSource;
    const instrument = files.find(file => file.id === count?.fileId);
    if (count && instrument)
      lines.push(
        'Charging document [E:' +
          r.id +
          '] ' +
          count.count +
          ' · ' +
          (count.allegedDate || 'Date unspecified') +
          ' · ' +
          instrument.name +
          ' · ' +
          count.locator +
          ' · ' +
          citationTail(instrument)
      );
    const observation = findingAccount(r);
    if (kind === 'discovery')
      lines.push(
        'Material requested: ' + (r.nextStep || observation),
        'Basis: ' + observation,
        'If unavailable, identify the custodian and describe the search for this material.'
      );
    if (kind === 'witness') {
      if (
        !r.fileId ||
        !r.locator.trim() ||
        (r.secondFileId && !r.secondLocator?.trim())
      ) {
        lines.push(
          'Foundation only. Locate the original before using this account.',
          'What, if anything, did you observe personally?'
        );
      } else {
        lines.push(
          'Objective — ' +
            (r.direction === 'supports'
              ? 'Test the basis for the prosecution evidence'
              : r.direction === 'undermines'
                ? 'Preserve the favorable account'
                : 'Clarify the open issue'),
          'Foundation [E:' + r.id + '] ' + sourceLine(r),
          'What did you personally observe concerning ' + r.element + '?',
          'Which details came from later review or another person?',
          ...(r.question
            ? ['Earlier question for counsel to check — ' + r.question]
            : []),
          'Record for comparison: ' + observation,
          ...(r.secondFileId
            ? [
                'Compare the second account — ' + r.secondObservation,
                'Was this the same occasion?',
              ]
            : []),
          'If recognized, ask “What was happening immediately before and after that point?”',
          'If disputed, ask “Which part do you disagree with?” Check the complete original before confronting the witness.',
          'If memory is uncertain, ask “What would help you recall?” Do not supply an answer.',
          'Potential challenge — attribution or missing context. Establish who made the statement and whether the account is complete.'
        );
      }
    }
    if (kind === 'hearing') {
      lines.push(
        'Finding: ' + observation,
        'Evidence direction: ' + r.direction
      );
      if (r.comparisonKind === 'cross-exhibit-contradiction')
        lines.push(
          'Second account: ' + (r.secondObservation || 'Not recorded')
        );
    }
    if (kind === 'motion')
      lines.push(
        'Proposed factual proposition [E:' + r.id + ']: ' + observation,
        'Evidence citation [E:' +
          r.id +
          ']: ' +
          (files.some(file => file.id === r.fileId)
            ? sourceLine(r)
            : 'No source linked — factual proposition unverified'),
        'Evidence direction: ' + r.direction,
        r.direction === 'unresolved' || r.status !== 'confirmed'
          ? 'Unresolved review item: this proposition is ' +
              r.direction +
              ' and ' +
              r.status +
              '; counsel must resolve it before filing.'
          : 'Counsel review status: confirmed.'
      );
    if (r.nextStep && kind !== 'discovery')
      lines.push('Follow-up: ' + r.nextStep);
    if (r.authorities?.length) {
      lines.push('Legal authorities — distinct from evidence citations');
      for (const authority of r.authorities) {
        if (kind === 'motion')
          lines.push(
            'Proposed legal proposition [A:' +
              authority.id +
              ']: ' +
              authority.passage,
            'Authority citation [A:' +
              authority.id +
              ']: ' +
              authority.citation +
              ' — ' +
              authority.title
          );
        lines.push(...authorityLines(authority));
      }
      if (!r.authorities.some(authority => authority.posture === 'adverse'))
        lines.push(
          'Adverse authority: none saved for this issue. This is not a statement that none exists.'
        );
    }
    lines.push(
      'Review: ' + r.status,
      'Source: ' +
        sourceLine(r) +
        (kind === 'motion' ? ' [E:' + r.id + ']' : '')
    );
    const secondSource = secondSourceLine(r);
    if (secondSource)
      lines.push(
        (kind === 'motion'
          ? 'Second source [E:' + r.id + ']: '
          : 'Second source: ') + secondSource
      );
  });
  if (kind === 'motion')
    lines.push(
      '',
      'Requested relief: suppress the challenged evidence and grant any further relief the court finds proper.',
      'Counsel review required: verify every factual proposition, legal pinpoint, unresolved item, adverse authority, jurisdiction, date, edition, and treatment before any use outside this workspace.'
    );
  return { text: lines.join('\n') + '\n' };
}
