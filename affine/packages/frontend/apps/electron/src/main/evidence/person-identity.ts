import type { CaseBrainPerson } from '../../shared/ordin-case-brain';

// Candidate keys are local to one case. Preserve generational suffixes,
// middle names and initials. Roles and OCR aliases are never primary keys.
export function fullName(value: string) {
  let s = value.normalize('NFKC').toLowerCase().trim();
  if (!/,\s*(?:jr|sr|ii|iii|iv)\.?$/.test(s))
    s = s.replace(/^([^,]+),\s*([^,]+)$/, '$2 $1');
  s = s
    .replace(/^(?:mr|ms|mrs|dr|officer|detective|det|deputy|sgt|ofc)\.?\s+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return /^(?:\p{L}{2,}|\p{L} \p{L}{2,})(?: \p{L}+)* \p{L}{2,}$/u.test(s) &&
    !/\b(unknown|unnamed|officer|defendant|witness|victim|pro se|unidentified|john doe|jane doe|state of|sheriff|department|police)\b/.test(
      s
    )
    ? s
    : '';
}

function identifiers(person: CaseBrainPerson) {
  const ids = new Set<string>();
  const name = fullName(person.name);
  if (!name) return ids;
  // Only use an identifier immediately attached to this name. A roster
  // can list several officers with different badges in one quote.
  const pattern = new RegExp(
    '(?:^| )' +
      name +
      ' (badge|employee id|officer id|bar number|inmate id) (?:no |number )?(\\d+)(?: |$)',
    'gu'
  );
  for (const c of person.citations) {
    const quote = c.quote
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ');
    for (const m of quote.matchAll(pattern)) ids.add(m[1] + ':' + m[2]);
  }
  return ids;
}

// Automatic joins are projections, never destructive writes. Recompute
// against all current mentions, before filtering and pagination.
export function automaticIdentities(people: CaseBrainPerson[]) {
  const groups = new Map<string, CaseBrainPerson[]>();
  const defendants = new Set<string>();
  for (const p of people) {
    const name = fullName(p.name);
    if (!name) continue;
    if (p.role === 'defendant') defendants.add(name);
    const group = groups.get(name) ?? [];
    group.push(p);
    groups.set(name, group);
  }
  const eligible = new Set<string>();
  for (const [name, group] of groups) {
    if (group.length < 2 || group.some(p => p.role !== group[0].role)) continue;
    const ids = group.map(identifiers);
    if (new Set(ids.flatMap(s => [...s])).size > 1) continue;
    const caption = new RegExp(
      '(?:^| )' +
        name +
        ' (?:pro se )?(?:indigent )?defendant(?: |$)|(?:^| )defendant ' +
        name +
        '(?: |$)',
      'u'
    );
    const uniqueDefendant =
      group[0].role === 'defendant' &&
      defendants.size === 1 &&
      group.some(p =>
        p.citations.some(c =>
          caption.test(c.quote.toLowerCase().replace(/[^\p{L}]+/gu, ' '))
        )
      );
    // A caption or appearance is stronger evidence than an alias
    // generated from a role. Never group by a surname or role alone.
    const role = group[0].role;
    const title =
      role === 'attorney'
        ? '(?:esq|esquire|counselor|counsel|argued the cause)'
        : role === 'defendant'
          ? '(?:applicant|petitioner|defendant)'
          : '';
    const named = new RegExp('(?:^| )' + name + ' ' + title + '(?: |$)', 'u');
    const formal =
      title &&
      name.split(' ').length >= 3 &&
      group.some(p =>
        p.citations.some(c =>
          named.test(
            c.quote
              .normalize('NFKC')
              .toLowerCase()
              .replace(/[^\p{L}]+/gu, ' ')
          )
        )
      );
    if (!formal && !uniqueDefendant && !ids.every(s => s.size === 1)) continue;
    for (const p of group) eligible.add(p.id);
  }
  return eligible;
}

// A transcript's abbreviated advocate label may join an appearance in
// that same document only when the complete case has a unique candidate.
export function advocateAliases(
  people: CaseBrainPerson[],
  automatic: Set<string>
) {
  const result = new Map<string, CaseBrainPerson>();
  const names = new Map<string, CaseBrainPerson[]>();
  const short = (s: string) =>
    s.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  for (const p of people) {
    const name = fullName(p.name);
    if (!name || p.role !== 'attorney') continue;
    const surname = name.slice(name.lastIndexOf(' ') + 1);
    const group = names.get(surname) ?? [];
    group.push(p);
    names.set(surname, group);
  }
  for (const p of people) {
    if (p.role !== 'attorney') continue;
    const label = short(p.name);
    const surname = /^(?:mr|ms|mrs) (\p{L}{2,})$/u.exec(label)?.[1];
    if (!surname) continue;
    const group = names.get(surname);
    if (!group || (group.length > 1 && !group.every(x => automatic.has(x.id))))
      continue;
    const sources = new Set(
      p.citations
        .filter(c => short(c.quote).startsWith(label + ':'))
        .map(c => c.sourceId)
    );
    const match = group.find(
      x =>
        x.aliases.some(a => short(a) === label) &&
        x.citations.some(
          c =>
            sources.has(c.sourceId) &&
            (
              ' ' +
              c.quote.toLowerCase().replace(/[^\p{L}]+/gu, ' ') +
              ' '
            ).includes(' ' + fullName(x.name) + ' ')
        )
    );
    if (match) result.set(p.id, match);
  }
  return result;
}
