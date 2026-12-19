import {
  type CaseBrain,
  type CaseBrainCitation,
  type CaseBrainPerson,
  caseBrainRoleLabel,
  isReadingMismatch,
  type ReviewFocus,
  type ReviewItem,
  type ReviewResult,
  type ReviewRow,
} from '../../shared/ordin-case-brain';
import { fullName } from './person-identity';

const roles = [
  'defendant',
  'victim',
  'witness',
  'officer',
  'expert',
  'attorney',
  'other',
];
const groups = [
  'Statements',
  'Accounts',
  'Differences',
  'Events',
  'Relationships',
  'Mentions',
  'Sources',
  'Possible matches',
] as const;
type Group = (typeof groups)[number];

function citationKey(c: CaseBrainCitation) {
  return JSON.stringify([
    c.sourceId,
    c.originalHash,
    c.readingHash,
    c.locator,
    c.quote,
  ]);
}

function profile(person: CaseBrainPerson) {
  return {
    person,
    rows: new Map<Group, ReviewRow[]>(),
    sources: new Map<string, CaseBrainCitation>(),
    statements: new Set<string>(),
  };
}
type Profile = ReturnType<typeof profile>;

function append(p: Profile, group: Group, row: ReviewRow) {
  let rows = p.rows.get(group);
  if (!rows) p.rows.set(group, (rows = []));
  rows.push(row);
  if (group !== 'Possible matches')
    for (const c of row.citations) p.sources.set(citationKey(c), c);
}

// Link passages by unambiguous full names only. Never assign a statement on
// the strength of a surname, party label or merely sharing a source file.
type Node = { next: Map<string, Node>; profile?: Profile | null };
const words = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
function indexNames(profiles: Profile[]) {
  const root: Node = { next: new Map() };
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const { person } of profiles) {
    const name = fullName(person.originalName ?? person.name);
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  for (const p of profiles) {
    const { person } = p;
    const primary = fullName(person.originalName ?? person.name);
    for (const name of [
      person.originalName ?? person.name,
      ...person.aliases,
    ]) {
      const normalized = fullName(name);
      if (!normalized) continue;
      let node = root;
      for (const token of words(normalized)) {
        let child = node.next.get(token);
        if (!child) {
          child = { next: new Map() };
          node.next.set(token, child);
        }
        node = child;
      }
      // Even an alias reported on only one of two identical profiles
      // cannot by itself establish which person a new passage concerns.
      node.profile =
        primary &&
        !repeated.has(primary) &&
        (node.profile === undefined || node.profile === p)
          ? p
          : null;
    }
  }
  return (text: string) => {
    const tokens = words(text);
    const matches = new Map<Profile, boolean>();
    for (let i = 0; i < tokens.length; i++) {
      let node: Node | undefined = root;
      let hit: Profile | null | undefined;
      let end = i;
      for (let j = i; j < tokens.length; j++) {
        node = node.next.get(tokens[j]);
        if (!node) break;
        if (node.profile !== undefined) {
          hit = node.profile;
          end = j;
        }
      }
      if (hit && !/^(?:jr|sr|ii|iii|iv)$/.test(tokens[end + 1] ?? '')) {
        const explicit =
          /^(?:said|stated|testified|reported|explained|told|denied|wrote|answered|recalled|replied|described|says|states)$/.test(
            tokens[end + 1] ?? ''
          ) ||
          (tokens[i - 2] === 'according' && tokens[i - 1] === 'to');
        matches.set(hit, explicit || !!matches.get(hit));
      }
      i = end;
    }
    return matches;
  };
}

/** Input people have already been joined and renamed by reviewedPeople.
 * Build once per case revision, then page both the directory and each
 * profile. Never copy the full evidence graph into a directory response. */
export function buildPeople(brain: CaseBrain, _items?: ReviewItem[]) {
  const valid = (c: CaseBrainCitation) => c.projectId === brain.projectId;
  const profiles = brain.people
    .filter(p => p.citations.length && p.citations.every(valid))
    .map(profile);
  const named = indexNames(profiles);
  const byId = new Map(profiles.map(p => [p.person.id, p]));
  const statements = (c: CaseBrainCitation) => {
    const prefix = /^\s*([^:\n]{2,100})\s*:/.exec(c.quote)?.[1];
    const speaker = prefix && fullName(prefix);
    for (const [p, reported] of named(c.quote)) {
      const label =
        !!speaker &&
        [p.person.originalName ?? p.person.name, ...p.person.aliases].some(
          n => fullName(n) === speaker
        );
      if (!reported && !label) continue;
      const id = citationKey(c);
      if (p.statements.has(id)) continue;
      p.statements.add(id);
      append(p, 'Statements', {
        id,
        label: label ? 'Speaker label' : 'Reported statement',
        title: '',
        text: c.quote,
        citations: [c],
      });
    }
  };
  for (const p of profiles) {
    for (const c of p.person.citations) {
      p.sources.set(citationKey(c), c);
      statements(c);
    }
    for (const c of p.person.possibleMentions ?? [])
      if (valid(c)) {
        append(p, 'Possible matches', {
          id: citationKey(c),
          title: '',
          text: c.quote,
          label: 'Possible mention',
          citations: [c],
        });
      }
  }
  for (const [group, entries] of [
    ['Events', brain.timeline],
    ['Mentions', brain.facts],
    ['Differences', brain.contradictions],
  ] as const) {
    for (const row of entries) {
      if (!row.citations.length || !row.citations.every(valid)) continue;
      if (
        group === 'Differences' &&
        (!('verification' in row) ||
          row.verification !== 'supported' ||
          row.citations.length < 2 ||
          isReadingMismatch(row))
      )
        continue;
      const subjects = named(row.text);
      const link = 'link' in row && row.link;
      const endpoints = link
        ? named(link.subject + ' / ' + link.object)
        : undefined;
      if (endpoints) for (const p of endpoints.keys()) subjects.set(p, false);
      for (const c of row.citations) {
        if (!('basis' in row && row.basis === 'inference')) statements(c);
        if (!subjects.size && row.citations.length === 1)
          for (const p of named(c.quote).keys()) subjects.set(p, false);
      }
      const event = 'when' in row ? row : undefined;
      const item: ReviewRow = {
        id: row.id,
        title: event?.when ?? '',
        text: row.text,
        citations: row.citations,
        label: event
          ? event.disputed
            ? 'Disputed time'
            : (event.clock ?? 'event')
          : group === 'Differences'
            ? 'Accounts differ'
            : ('basis' in row && row.basis) || 'Mention',
        event,
      };
      for (const [p, attributed] of subjects) {
        // A summary referring to a statement is distinct from an explicit
        // speaker label in the source itself.
        if (
          attributed &&
          group !== 'Differences' &&
          !('basis' in row && row.basis === 'inference') &&
          !row.citations.some(c => p.statements.has(citationKey(c)))
        ) {
          append(p, 'Accounts', {
            ...item,
            id: group + ':' + item.id,
            label: 'Account in summary',
          });
        }
        if (link && endpoints?.has(p)) {
          append(p, 'Relationships', {
            ...item,
            title: [link.subject, link.relation, link.object].join(' '),
          });
        } else append(p, group, item);
      }
    }
  }
  const names = new Map<string, number>();
  for (const p of profiles) {
    const name = p.person.name.toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
    p.rows
      .get('Events')
      ?.sort((a, b) =>
        (a.event?.sortKey ?? '~').localeCompare(b.event?.sortKey ?? '~')
      );
    p.statements.clear();
  }

  const directory = profiles
    .sort(
      (a, b) =>
        roles.indexOf(a.person.role) - roles.indexOf(b.person.role) ||
        b.sources.size - a.sources.size ||
        a.person.name.localeCompare(b.person.name)
    )
    .map(p => {
      const { citations, ...person } = p.person;
      delete person.possibleMentions;
      const tags = groups.filter(
        group => group === 'Sources' || p.rows.has(group)
      );
      const label = caseBrainRoleLabel[person.role];
      const entry: ReviewRow = {
        id: person.id,
        title: person.name,
        label,
        text: person.note ?? '',
        count: p.sources.size,
        detail:
          (names.get(person.name.toLowerCase()) ?? 0) > 1
            ? citations[0]?.sourceName
            : undefined,
        person: { ...person, citations: [] },
        tags,
        citations: citations.slice(0, 1),
      };
      const search = [person.name, label, ...person.aliases]
        .join(' ')
        .toLowerCase();
      return { entry, search };
    });

  // Group homonyms in the navigation only. Each source profile remains
  // independently selectable, editable and comparable, even after a split.
  const key = (row: ReviewRow) =>
    row.person?.role + '|' + row.title.toLowerCase().trim();
  const sameName = new Map<string, ReviewRow[]>();
  for (const { entry } of directory) {
    const group = sameName.get(key(entry)) ?? [];
    group.push(entry);
    sameName.set(key(entry), group);
  }
  return (focus: ReviewFocus): ReviewResult => {
    const offset = Math.max(0, Math.trunc(focus.offset ?? 0)),
      size = Math.max(1, Math.min(50, Math.trunc(focus.size ?? 20)));
    if (!focus.id) {
      const terms =
        focus.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const matches =
        !terms.length && !focus.filter
          ? directory
          : directory.filter(
              ({ entry, search }) =>
                (!focus.filter || focus.filter === entry.person?.role) &&
                terms.every(t => search.includes(t))
            );
      if (focus.mode === 'Directory') {
        const seen = new Set<string>(),
          rows: ReviewRow[] = [];
        for (const { entry } of matches) {
          const id = key(entry);
          if (seen.has(id)) continue;
          seen.add(id);
          if (seen.size <= offset || rows.length >= size) continue;
          const profiles = sameName.get(id) ?? [entry];
          rows.push(
            profiles.length === 1
              ? entry
              : {
                  ...entry,
                  detail: profiles.length + ' profiles',
                  count: undefined,
                }
          );
        }
        return { rows, total: seen.size };
      }
      return {
        rows: matches.slice(offset, offset + size).map(m => m.entry),
        total: matches.length,
      };
    }
    const p = byId.get(focus.id);
    if (!p) return { rows: [], total: 0 };
    if (focus.mode === 'Profiles') {
      const rows =
        sameName.get(
          p.person.role + '|' + p.person.name.toLowerCase().trim()
        ) ?? [];
      // An alias search can match a later record in this name group.
      const start = rows.findIndex(row => row.id === focus.id);
      const ordered =
        start > 0 ? [...rows.slice(start), ...rows.slice(0, start)] : rows;
      return { rows: ordered.slice(offset, offset + size), total: rows.length };
    }
    if (focus.mode === 'Sources') {
      const rows: ReviewRow[] = [];
      let i = 0;
      for (const [id, c] of p.sources) {
        if (i++ < offset) continue;
        rows.push({
          id,
          title: '',
          label: 'Source',
          text: c.quote,
          citations: [c],
        });
        if (rows.length >= size) break;
      }
      return { rows, total: p.sources.size };
    }
    if (!focus.mode) {
      const rows = groups.flatMap(g => p.rows.get(g)?.slice(0, 1) ?? []);
      return { rows, total: rows.length };
    }
    const rows = p.rows.get(focus.mode as Group) ?? [];
    return { rows: rows.slice(offset, offset + size), total: rows.length };
  };
}
