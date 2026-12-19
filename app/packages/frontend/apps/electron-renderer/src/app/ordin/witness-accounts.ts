import type {
  CaseBrain,
  CaseBrainCitation,
  CaseBrainPerson,
} from '@affine/electron/ordin-case-brain';

import type { DefenseFinding } from './sections/defense-record';
import type {
  CaseCitation,
  LibraryFile,
  WorkspaceState,
} from './workspace-state';

export type Account = {
  key: string;
  citation: CaseBrainCitation;
  kind:
    | 'Transcript'
    | 'Reported statement'
    | 'Quoted in document'
    | 'Document excerpt'
    | 'Video frame'
    | 'Photo';
  dates: string[];
  sortKey?: string;
  explicit: boolean;
  attribution:
    | 'Named in excerpt'
    | 'Attributed in source'
    | 'Linked by overview'
    | 'Speaker label';
};
export type AccountGroup = { person: CaseBrainPerson; accounts: Account[] };
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const clean = (s: string) =>
  norm(s).replace(
    /^(?:ofc|officer|detective|det|mr|mrs|ms|dr|sgt|deputy) /,
    ''
  );
const verbs =
  /^(?:told|said|explained|recalled|indicated|stated|testified|reported|described|denied|wrote|says|testifies|states|reports|saw|observed|remembers|heard|noticed|replied|answered)\b/;
function sourceKind(c: CaseBrainCitation, reported: boolean): Account['kind'] {
  if (/^Frame at /i.test(c.locator)) return 'Video frame';
  if (/^Audio |^Transcript\b/i.test(c.locator)) return 'Transcript';
  if (/\.(?:png|jpe?g|webp)$/i.test(c.sourceName)) return 'Photo';
  if (/[“"][^"”]+[”"]/.test(c.quote)) return 'Quoted in document';
  return reported ? 'Reported statement' : 'Document excerpt';
}
// Index unique spellings for this matter. A surname shared by two people
// is never sufficient to attach a passage to either person's account.
function nameIndex(people: CaseBrainPerson[]) {
  const names = new Map<string, string | null>();
  const localNames = new Map<string, string | null>();
  let longest = 1;
  const register = (value: string, id: string) => {
    if (!value) return;
    longest = Math.max(longest, value.split(' ').length);
    names.set(value, !names.has(value) || names.get(value) === id ? id : null);
  };
  for (const p of people) {
    const name = clean(p.name);
    register(name, p.id);
    // Duplicated full names stay source-specific until counsel joins them.
    if (name.includes(' '))
      for (const c of p.citations) {
        const key = c.sourceId + '\0' + name;
        localNames.set(
          key,
          !localNames.has(key) || localNames.get(key) === p.id ? p.id : null
        );
      }
    const last = name.split(' ').at(-1);
    if (last && last.length >= 3) register(last, p.id);
    for (const alias of p.aliases) register(clean(alias), p.id);
  }
  return (text: string, sourceId?: string) => {
    const found = new Map<string, boolean>();
    const words = norm(text).split(' ');
    for (let i = 0; i < words.length; i++) {
      for (let size = Math.min(longest, words.length - i); size > 0; size--) {
        const key = words.slice(i, i + size).join(' ');
        if (!names.has(key)) continue;
        const id =
          names.get(key) ??
          (sourceId ? localNames.get(sourceId + '\0' + key) : null);
        if (id)
          found.set(
            id,
            !!found.get(id) ||
              verbs.test(words[i + size] ?? '') ||
              words[i - 1] === 'per' ||
              (words[i - 1] === 'to' && words[i - 2] === 'according')
          );
        i += size - 1;
        break;
      }
    }
    return found;
  };
}
type DateInfo = { label: string; sortKey?: string };
function sourceCurrent(
  c: CaseBrainCitation,
  file: LibraryFile | undefined,
  projectId: string
) {
  return (
    file?.projectId === projectId &&
    c.projectId === projectId &&
    !!c.locator.trim() &&
    !!c.quote.trim() &&
    (!c.originalHash || c.originalHash === file.sha256)
  );
}
export function witnessAccounts(
  brain: CaseBrain,
  files: LibraryFile[]
): AccountGroup[] {
  const available = new Map(
    files.filter(f => f.projectId === brain.projectId).map(f => [f.id, f])
  );
  const usable = (c: CaseBrainCitation) =>
    sourceCurrent(c, available.get(c.sourceId), brain.projectId);
  const people = brain.people.filter(p => p.citations.some(usable));
  const names = nameIndex(brain.people);
  const groupsById = new Map(people.map(p => [p.id, p]));
  const groups = new Map(people.map(p => [p.id, new Map<string, Account>()]));
  function add(
    c: CaseBrainCitation,
    options: {
      owner?: string;
      description?: string;
      reported?: boolean;
      date?: DateInfo;
    } = {}
  ) {
    const file = available.get(c.sourceId);
    if (!file || !usable(c)) return;
    const named = names(c.quote, c.sourceId);
    const prefix = /^\s*([^:\n]{2,80})\s*:\s*\S/.exec(c.quote);
    const speaker = prefix ? names(prefix[1], c.sourceId) : undefined;
    const context = options.description
      ? names(options.description, c.sourceId)
      : new Map<string, boolean>();
    const owners = new Set([...named.keys(), ...context.keys()]);
    if (options.owner) owners.add(options.owner);
    for (const id of owners) {
      const map = groups.get(id);
      if (!map) continue;
      // Same original, location and text may recur in the timeline,
      // fact list and a renamed production. Preserve distinct readings.
      const key = JSON.stringify([
        file.sha256 || file.id,
        c.locator,
        c.quote.trim(),
      ]);
      const label =
        !!speaker?.has(id) &&
        speaker.size === 1 &&
        !!prefix &&
        [groupsById.get(id)?.name, ...(groupsById.get(id)?.aliases ?? [])].some(
          n =>
            n &&
            (clean(n) === clean(prefix[1]) ||
              clean(n).split(' ').at(-1) === clean(prefix[1]))
        );
      const explicit = !!named.get(id) || label;
      const attribution = label
        ? 'Speaker label'
        : explicit
          ? 'Attributed in source'
          : named.has(id)
            ? 'Named in excerpt'
            : 'Linked by overview';
      const kind = sourceKind(c, !!options.reported || explicit);
      const row =
        map.get(key) ??
        ({
          key,
          citation: {
            ...c,
            sourceName: file.name,
            originalHash: c.originalHash ?? file.sha256,
          },
          attribution,
          kind,
          dates: [],
          explicit,
        } as Account);
      if (kind === 'Reported statement') row.kind = kind;

      if (options.date && !row.dates.includes(options.date.label)) {
        row.dates.push(options.date.label);
        // A date of the underlying event is not necessarily the day it was described.
        if (options.date.sortKey) row.sortKey = options.date.sortKey;
      }
      map.set(key, row);
    }
  }
  for (const p of people) for (const c of p.citations) add(c, { owner: p.id });
  for (const f of brain.facts) {
    if (!f.citations.every(usable) || f.basis === 'inference') continue;
    for (const c of f.citations)
      add(c, {
        description: f.citations.length === 1 ? f.text : undefined,
        reported: f.basis === 'reported',
      });
  }
  for (const e of brain.timeline) {
    if (!e.citations.every(usable)) continue;
    const clock = e.clock && e.clock !== 'unknown' ? e.clock : 'timeline';
    for (const c of e.citations)
      add(c, {
        description: e.citations.length === 1 ? e.text : undefined,
        date: e.when
          ? {
              label: [
                clock[0].toUpperCase() + clock.slice(1),
                e.when,
                e.zone,
                e.disputed ? 'disputed' : '',
              ]
                .filter(Boolean)
                .join(' · '),
              sortKey:
                !e.disputed && ['report', 'recording', 'spoken'].includes(clock)
                  ? e.sortKey
                  : undefined,
            }
          : undefined,
      });
  }
  for (const f of brain.contradictions)
    if (f.verification === 'supported') for (const c of f.citations) add(c);
  return people
    .map(person => {
      const accounts = [...(groups.get(person.id)?.values() ?? [])].sort(
        (a, b) =>
          Number(!!b.sortKey) - Number(!!a.sortKey) ||
          (a.sortKey ?? '').localeCompare(b.sortKey ?? '') ||
          Number(b.explicit) - Number(a.explicit) ||
          a.citation.sourceName.localeCompare(
            b.citation.sourceName,
            undefined,
            { numeric: true }
          ) ||
          a.citation.locator.localeCompare(b.citation.locator, undefined, {
            numeric: true,
          })
      );
      return { person, accounts };
    })
    .filter(g => g.accounts.length)
    .sort(
      (a, b) =>
        Number(b.accounts.length > 1) - Number(a.accounts.length > 1) ||
        Number(b.person.role === 'witness') -
          Number(a.person.role === 'witness') ||
        Number(b.accounts.some(r => r.explicit)) -
          Number(a.accounts.some(r => r.explicit)) ||
        b.accounts.length - a.accounts.length ||
        a.person.name.localeCompare(b.person.name)
    );
}

const facets = [
  {
    words:
      /\b(?:white|gray|grey|silver|red|black|blue|green|brown|yellow|purple|orange|pink|beige|maroon|navy|gold|tan)\b/gi,
    topic: 'color',
    question: 'What could you see of the color in that light?',
  },
  {
    words: /\b\d+(?:\.\d+)?\s*(?:feet|ft|yards|meters|miles|blocks)\b/gi,
    topic: 'distance',
    question: 'What was your reference point for estimating that distance?',
  },
  {
    words: /\b\d+(?:\.\d+)?\s*(?:mph|km\/h)\b/gi,
    topic: 'speed',
    question: 'How was the speed measured or estimated?',
  },
  {
    words:
      /\b(?:\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))\b/gi,
    topic: 'time',
    question: 'Which event and which clock does that time refer to?',
  },
];
function values(text: string, regex: RegExp) {
  return [
    ...new Set(
      (text.match(regex) ?? []).map(t =>
        t
          .trim()
          .toLowerCase()
          .replace(/^grey$/, 'gray')
      )
    ),
  ];
}
const uncertain =
  /\b(?:could(?:n['’]t| not) tell|(?:was|am|is) (?:not|never) (?:sure|certain)|unsure|uncertain|maybe|might have|approximately|about (?:a (?:minute|second|hour|day|week|month|year)|\d+(?:[:.]\d+)?)|as far as I (?:know|recall)|I (?:think|guess))\b/i;
const detailTerms = (s: string) =>
  new Set(
    norm(s)
      .split(' ')
      .filter(
        word =>
          word.length >= 4 &&
          !/^(?:that|this|they|then|with|from|said|when|there|here|were|them|have|will|just|very|been|stated|about|going|told|some|what|their|could|would|know|only|after|before|into|well|which|okay|really|around)$/.test(
            word
          )
      )
  );
// Rank alternatives for convenience only. Similar wording does not prove
// an event match, and the lawyer can select any other linked passage.
export function relatedPassage(first: Account, others: Account[]) {
  const terms = detailTerms(first.citation.quote);
  const features = facets.filter(
    f => values(first.citation.quote, f.words).length
  );
  let selected: Account | undefined,
    max = -Infinity;
  for (const row of others) {
    const overlap = [...detailTerms(row.citation.quote)].filter(word =>
      terms.has(word)
    ).length;
    const different = row.citation.sourceId !== first.citation.sourceId;
    const media = (row.kind === 'Transcript') !== (first.kind === 'Transcript');
    const shared = features.filter(
      f => values(row.citation.quote, f.words).length
    ).length;
    const score =
      Math.min(overlap, 5) +
      shared * 4 +
      (different
        ? 6
        : row.citation.locator === first.citation.locator
          ? -8
          : 0) +
      (media ? 1 : 0);
    if (score > max) {
      selected = row;
      max = score;
    }
  }
  return selected;
}
export function accountQuestion(row: Account) {
  if (row.kind === 'Video frame' || row.kind === 'Photo')
    return 'Which details in this image do you recognize from your own observation?';
  if (!row.explicit && row.attribution === 'Named in excerpt')
    return 'What can you confirm from your own observation about this reference to you?';
  if (uncertain.test(row.citation.quote))
    return 'Which parts could you identify with certainty at the time?';
  const detail = facets.find(f => values(row.citation.quote, f.words).length);
  if (detail) return detail.question;
  if (row.kind === 'Transcript')
    return 'Who was speaking, and what were they responding to at this point?';
  if (row.kind === 'Reported statement')
    return 'What did you say in your own words when this account was recorded?';
  return 'Which details in this passage did you personally observe?';
}
export function differingDetail(a: Account, b: Account) {
  for (const f of facets) {
    const first = values(a.citation.quote, f.words),
      second = values(b.citation.quote, f.words);
    if (
      first.length &&
      second.length &&
      (first.length !== second.length || first.some(x => !second.includes(x)))
    )
      return { first, second, facet: f };
  }
  return undefined;
}
export function compareAccounts(a: Account, b: Account) {
  if (
    (a.citation.originalHash || a.citation.sourceId) ===
      (b.citation.originalHash || b.citation.sourceId) &&
    a.citation.locator === b.citation.locator
  )
    return 'Both excerpts point to the same passage. They do not independently corroborate each other.';
  const detail = differingDetail(a, b);
  if (detail) {
    const { first, second, facet: f } = detail;
    return (
      'The first passage mentions ' +
      first.join(' and ') +
      '. The second mentions ' +
      second.join(' and ') +
      '. ' +
      (f.topic === 'time'
        ? 'Do both times refer to the same event and clock?'
        : 'Do both descriptions refer to the same thing at the same moment?')
    );
  }
  const words = detailTerms(a.citation.quote);
  if (
    (!a.explicit || !b.explicit) &&
    ![...detailTerms(b.citation.quote)].some(word => words.has(word))
  )
    return 'What connects these passages to the same event, and who is speaking in each?';
  const hedges = [a, b].map(row => uncertain.exec(row.citation.quote)?.[0]);
  if (!!hedges[0] !== !!hedges[1])
    return (
      'The ' +
      (hedges[0] ? 'first' : 'second') +
      ' passage uses “' +
      (hedges[0] || hedges[1]) +
      '”. Does the other passage preserve that qualification?'
    );
  if (
    (a.kind === 'Transcript') !== (b.kind === 'Transcript') &&
    ![a.kind, b.kind].some(k => k === 'Photo' || k === 'Video frame')
  )
    return 'Which details come from the speaker’s own words, and which come from the written account?';
  return 'Are the accounts describing the same event? Look for details one source adds or leaves out.';
}
export function saveWitnessFindings(
  state: WorkspaceState,
  projectId: string,
  witness: string,
  rows: Account[],
  now: number
) {
  const files = new Map(
    state.files.filter(f => f.projectId === projectId).map(f => [f.id, f])
  );
  if (
    !rows.length ||
    !rows.every(r =>
      sourceCurrent(r.citation, files.get(r.citation.sourceId), projectId)
    )
  )
    return state;
  return {
    ...state,
    projects: state.projects.map(p => {
      if (p.id !== projectId) return p;
      const findings = [...(p.findings ?? [])];
      for (const row of rows) {
        const c = row.citation;
        const observation = [row.kind, row.attribution, c.quote].join(' · ');
        if (
          findings.some(
            f =>
              f.witness === witness &&
              f.fileId === c.sourceId &&
              f.locator === c.locator &&
              f.observation === observation
          )
        )
          continue;
        const finding: DefenseFinding = {
          id: crypto.randomUUID(),
          charge: 'Witness examination',
          element: 'Account comparison',
          observation,
          correction: '',
          witness,
          question: accountQuestion(row),
          nextStep: 'Compare the wording and context with the original.',
          direction: 'unresolved',
          status: 'proposed',
          privateNote: false,
          sourceState: 'current',
          fileId: c.sourceId,
          locator: c.locator,
        };
        findings.push(finding);
      }
      return findings.length === p.findings?.length
        ? p
        : { ...p, findings, updatedAt: now };
    }),
  };
}

export function witnessAccountAnswer(
  question: string,
  brain: CaseBrain,
  files: LibraryFile[]
): { text: string; sources: CaseCitation[] } | undefined {
  if (
    !/\b(?:accounts?|versions?|statements?|testimony|stories|story)\b/i.test(
      question
    ) ||
    !/\b(?:compare|differences?|differ|changed?|show|list|trace|inconsisten\w*)\b/i.test(
      question
    )
  )
    return;
  const groups = witnessAccounts(brain, files);
  const names = nameIndex(brain.people);
  const ids = names(question.replace(/[’']s\b/g, ''));
  if (ids.size !== 1) return;
  const group = groups.find(g => ids.has(g.person.id));
  if (!group || group.accounts.length < 2) return;
  const sources: CaseCitation[] = [];
  const literal = (value: string) =>
    value.replace(/\s+/g, ' ').replace(/([\\*_[\]`<>])/g, '\\$1');
  const lines = group.accounts.map(row => {
    const c = row.citation;
    sources.push({
      projectId: c.projectId,
      sourceId: c.sourceId,
      sourceName: c.sourceName,
      locator: c.locator,
      text: c.quote,
      ...(c.originalHash ? { sourceSha256: c.originalHash } : {}),
    });
    return (
      '- **' +
      [row.kind, row.attribution, ...row.dates].map(literal).join(' · ') +
      '** — “' +
      literal(c.quote) +
      '” [S' +
      sources.length +
      ']'
    );
  });
  const text = [
    '**' +
      literal(group.person.name) +
      ' · ' +
      sources.length +
      ' linked passages**',
    lines.join('\n'),
    compareAccounts(group.accounts[0], group.accounts[1]),
  ].join('\n\n');
  if (text.length > 24000) return;
  return { text, sources };
}
