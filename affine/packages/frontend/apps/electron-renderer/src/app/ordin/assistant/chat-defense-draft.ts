import {
  authorityIssues,
  canIncludeFinding,
  type DefenseAuthority,
  type DefenseFinding,
} from '../sections/defense-record';
import type { CaseCitation, LibraryFile } from '../workspace-state';

export type ChatDefenseDraftKind =
  | 'motion'
  | 'memorandum'
  | 'cross-examination';

const titles: Record<ChatDefenseDraftKind, string> = {
  motion: 'Motion to suppress draft',
  memorandum: 'Defense memorandum draft',
  'cross-examination': 'Cross-examination argument draft',
};

export function defenseDraftKind(
  prompt: string
): ChatDefenseDraftKind | undefined {
  if (!/\b(?:draft|write|prepare|create)\b/i.test(prompt)) return undefined;
  if (/\bcross[-\s]?examination\b/i.test(prompt)) return 'cross-examination';
  if (/\b(?:memorandum|memo)\b/i.test(prompt)) return 'memorandum';
  // Only relief attached to the drafting verb is affirmative. A motion or
  // argument merely named inside an opposition/rebuttal clause is the object
  // being answered, not the document counsel asked Ordin to create.
  if (
    /\b(?:draft|write|prepare|create)\s+(?:(?!rebut(?:ting|tal)?\b|oppos(?:e|ing|ition)\b|respond(?:ing)?\b|response\b|counter(?:ing)?\b|refut(?:e|ing)\b|challeng(?:e|ing)\b|against\b)[\w'-]+\s+){0,6}(?:motion|argument)\s+(?:to\s+(?:suppress|exclude)|for\s+(?:suppressing|excluding))\b/i.test(
      prompt
    ) ||
    /\b(?:draft|write|prepare|create)\s+(?:(?!rebut(?:ting|tal)?\b|oppos(?:e|ing|ition)\b|respond(?:ing)?\b|response\b|counter(?:ing)?\b|refut(?:e|ing)\b|challeng(?:e|ing)\b|against\b)[\w'-]+\s+){0,6}suppression\s+(?:motion|argument)\b/i.test(
      prompt
    )
  )
    return 'motion';
  // A request to answer someone else's suppression claim seeks the opposite
  // relief; the motion builder below always asks the court to suppress.
  if (
    /\b(?:rebut(?:ting|tal)?|oppos(?:e|ing|ition)|respond(?:ing)?|counter(?:ing)?|refut(?:e|ing)|challeng(?:e|ing)|against)\b[\s\S]{0,160}\b(?:suppress(?:ing|ion|ed)?|exclud(?:e|ing|ed)|exclusion)\b/i.test(
      prompt
    )
  )
    return undefined;
  if (
    /\b(?:motion|argument)\b/i.test(prompt) &&
    (/\b(?:suppress(?:ing|ion)?|exclud(?:e|ing)|exclusion|in\s+limine)\b/i.test(
      prompt
    ) ||
      /\b(?:must|should|shall|needs?\s+to|has\s+to|have\s+to|ought\s+to)\s+be\s+(?:suppressed|excluded)\b/i.test(
        prompt
      ))
  )
    return 'motion';
  return undefined;
}

function clean(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

function findingKey(
  row: Pick<DefenseFinding, 'fileId' | 'locator' | 'observation'>
) {
  return [row.fileId ?? '', row.locator, clean(row.observation)].join('|');
}

export function proposedFindingsFromPassages(
  sources: CaseCitation[],
  prompt: string,
  existing: DefenseFinding[],
  limit = 4
) {
  const seen = new Set(existing.map(findingKey));
  const issue = clean(prompt).slice(0, 160) || 'Chat drafting issue';
  const rows: DefenseFinding[] = [];
  for (const source of sources) {
    if (rows.length >= limit) break;
    if (!source.text.trim() || source.unconfirmedSpeech) continue;
    const row: DefenseFinding = {
      id: crypto.randomUUID(),
      charge: 'Chat drafting',
      automaticDraft: true,
      element: issue,
      observation: source.text.trim(),
      correction: '',
      witness: '',
      nextStep: '',
      direction: 'unresolved',
      status: 'proposed',
      privateNote: false,
      fileId: source.sourceId,
      locator: source.locator,
    };
    const key = findingKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

function authoritiesIn(rows: DefenseFinding[]) {
  const seen = new Set<string>();
  const authorities: DefenseAuthority[] = [];
  for (const row of rows) {
    if (row.privateNote) continue;
    for (const authority of row.authorities ?? []) {
      const key = [authority.url, authority.citation, authority.title].join(
        '|'
      );
      if (seen.has(key) || authorityIssues(authority).length) continue;
      seen.add(key);
      authorities.push(authority);
    }
  }
  return authorities;
}

function citationTail(file: LibraryFile) {
  return (
    'original ' + file.id + (file.sha256 ? ' · SHA-256: ' + file.sha256 : '')
  );
}

export function buildChatDefenseDraft(
  kind: ChatDefenseDraftKind,
  rows: DefenseFinding[],
  files: LibraryFile[]
): {
  text?: string;
  error?: string;
  evidenceRows: DefenseFinding[];
  authorities: DefenseAuthority[];
} {
  const evidenceRows = rows
    .filter(
      row =>
        canIncludeFinding(row, files) &&
        row.fileId &&
        files.some(file => file.id === row.fileId)
    )
    .slice(0, 6);
  const authorities = authoritiesIn(rows).slice(0, 6);
  if (!evidenceRows.length)
    return {
      evidenceRows,
      authorities,
      error:
        'No proposed case-fact passages with current originals are saved yet. Ask the case chat about the facts first so Ordin can pin exact discovery passages before drafting.',
    };
  if (!authorities.length)
    return {
      evidenceRows,
      authorities,
      error:
        'No verified research authority with an exact retrieved passage is pinned for this matter yet. Run legal research first; Ordin will pin top authorities as proposed Defense Review entries.',
    };
  const lines = [
    titles[kind],
    'COUNSEL REVIEW DRAFT — NOT FOR FILING',
    'Every factual proposition uses an internal [E:…] evidence key. Every legal proposition uses a separate internal [A:…] authority key. The two citation systems are intentionally distinct.',
    '',
    'Evidence record — exact discovery passages',
  ];
  for (const [index, row] of evidenceRows.entries()) {
    const file = files.find(item => item.id === row.fileId);
    if (!file) continue;
    const secondFile = row.secondFileId
      ? files.find(item => item.id === row.secondFileId)
      : undefined;
    lines.push(
      '',
      index + 1 + '. ' + row.charge + ' — ' + row.element,
      'Proposed factual proposition [E:' +
        row.id +
        ']: ' +
        (row.correction || row.observation),
      'Evidence citation [E:' +
        row.id +
        ']: ' +
        file.name +
        ' · ' +
        row.locator +
        ' · ' +
        citationTail(file),
      ...(secondFile
        ? [
            'Second evidence citation [E:' +
              row.id +
              ']: ' +
              secondFile.name +
              ' · ' +
              (row.secondLocator ?? '') +
              ' · ' +
              citationTail(secondFile),
          ]
        : []),
      'Evidence direction: ' + row.direction,
      'Review status: ' +
        row.status +
        '; counsel must resolve this before filing.'
    );
  }
  lines.push('', 'Authority framework — exact retrieved legal passages');
  for (const [index, authority] of authorities.entries()) {
    lines.push(
      '',
      index + 1 + '. ' + authority.title,
      'Proposed legal proposition [A:' +
        authority.id +
        ']: ' +
        authority.passage,
      'Authority citation [A:' +
        authority.id +
        ']: ' +
        authority.citation +
        ' — ' +
        authority.title,
      'Court/jurisdiction: ' + (authority.court.trim() || 'not verified'),
      'Precedential weight: unverified research candidate',
      'Treatment: ' + (authority.treatment.trim() || 'unverified'),
      'Pinpoint: ' + (authority.pinpoint?.trim() || 'unverified')
    );
  }
  lines.push('', 'Structured defense use');
  if (kind === 'motion')
    lines.push(
      'Counsel may use each evidence proposition above with the authority framework to argue that the challenged evidence should be suppressed. Ordin does not decide the factual or legal fit; that application is reserved for counsel.',
      '',
      'Requested relief: suppress the challenged evidence and grant any further relief the court finds proper.'
    );
  else if (kind === 'memorandum')
    lines.push(
      'Counsel may use the evidence record and authority framework above as the verified factual and legal spine of the memorandum. Ordin does not decide the merits or the factual/legal fit; analysis and advocacy remain reserved for counsel.'
    );
  else
    lines.push(
      'Counsel may use each exact evidence passage as a confrontation or impeachment anchor and the authority framework to explain why the point matters. Ordin does not decide witness strategy or the factual/legal fit; examination choices remain reserved for counsel.'
    );
  lines.push(
    '',
    'Counsel review required: verify every factual proposition, legal pinpoint, unresolved item, adverse authority, jurisdiction, date, edition, and treatment before any use outside this workspace.'
  );
  return { text: lines.join('\n') + '\n', evidenceRows, authorities };
}
