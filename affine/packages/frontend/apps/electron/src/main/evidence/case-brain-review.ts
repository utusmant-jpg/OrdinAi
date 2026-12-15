import { createHash } from 'node:crypto';

import {
  type CaseBrain,
  type CaseBrainCitation,
  type CaseBrainPerson,
  caseBrainRoleLabel,
  emptyCaseBrain,
  isReadingMismatch,
  type OverviewPage,
  type OverviewRequest,
  type ReviewItem,
  type ReviewState,
} from '../../shared/ordin-case-brain';
import {
  accountedPdf,
  type DiscoveryFile,
  type DiscoveryPassage,
} from '../../shared/ordin-discovery';
import {
  recordingCoverageLocator,
  recordingInspectionErrorLocator,
} from '../../shared/ordin-recordings';
import {
  advocateAliases,
  automaticIdentities,
  fullName,
} from './person-identity';
import { timecode } from './recording-plan';

export type CaseReviews = {
  displayNames?: Record<string, string>;
  choices?: Record<string, ReviewState>;
  flags?: Record<string, ReviewItem[]>;
  inventory?: string[];
};
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{N}\p{L}]+/gu, ' ')
    .trim();
const key = (c: CaseBrainCitation) =>
  [c.sourceId, c.originalHash, c.locator, c.readingHash, c.quote].join('\0');

/** A decision belongs to these readings, not to a mutable row offset. */
export function flag(
  category: ReviewItem['category'],
  text: string,
  citations: CaseBrainCitation[],
  reference?: string
): ReviewItem {
  const id = createHash('sha256')
    .update(JSON.stringify([category, text, citations.map(key).sort()]))
    .digest('hex');
  return {
    id,
    category,
    text,
    citations,
    state: 'pending',
    ...(reference ? { reference } : {}),
  };
}

export function inspectSource(
  projectId: string,
  file: Pick<
    DiscoveryFile,
    'name' | 'id' | 'sha256' | 'pdfCoverage' | 'sourceStatus'
  >,
  passages: DiscoveryPassage[],
  hash: (p: DiscoveryPassage) => string
) {
  const out: ReviewItem[] = [];
  const cite = (
    locator: string,
    quote = '',
    readingHash?: string
  ): CaseBrainCitation => ({
    projectId,
    sourceId: file.id,
    sourceName: file.name,
    originalHash: file.sha256,
    locator,
    quote,
    readingHash,
  });
  const failed = new Set(file.pdfCoverage?.failedPages);
  for (const page of failed)
    out.push(
      flag(
        'Failed read',
        'Page ' + page + ' could not be read. Check the original in Files.',
        [cite('Page ' + page)]
      )
    );
  for (const [start, end] of file.pdfCoverage?.gaps ?? []) {
    if (start === end && failed.has(start)) continue;
    const withheld = [
      ...(file.pdfCoverage?.blank ?? []),
      ...(file.pdfCoverage?.redacted ?? []),
    ].some(([a, b]) => a <= start && b >= end);
    if (!withheld)
      out.push(
        flag(
          'Uncertain read',
          (start === end ? 'Page ' + start : 'Pages ' + start + '–' + end) +
            (start === end ? ' has' : ' have') +
            ' no searchable reading. Check the original.',
          [cite('Page ' + start)]
        )
      );
  }
  if (
    !out.length &&
    ['failed', 'no-text', 'unsupported', 'partial'].includes(
      file.sourceStatus
    ) &&
    file.pdfCoverage?.state !== 'indexing' &&
    !(file.sourceStatus === 'partial' && accountedPdf(file.pdfCoverage))
  )
    out.push(
      flag(
        file.sourceStatus === 'failed' ? 'Failed read' : 'Uncertain read',
        'The file has incomplete coverage. Check Files for details.',
        [cite(passages[0]?.locator ?? 'Original')]
      )
    );
  for (const passage of passages) {
    if (passage.locator === recordingInspectionErrorLocator) {
      out.push(
        flag(
          'Failed read',
          'Recording inspection failed. Check the original.',
          [cite(passage.locator, '', hash(passage))]
        )
      );
      continue;
    }
    if (passage.locator === recordingCoverageLocator) {
      const gaps = /\b([1-9]\d*) recording gaps remain\./i.exec(passage.text);
      const first = /First gap: (\w+) track (\d+) at ([\d.]+) seconds/i.exec(
        passage.text
      );
      if (gaps) {
        const location =
          first && Number.isFinite(Number(first[3]))
            ? (first[1] === 'audio' ? 'Audio ' : 'Frame at ') +
              timecode(Number(first[3])) +
              ' · track ' +
              first[2]
            : passage.locator;
        out.push(
          flag(
            'Uncertain read',
            gaps[1] +
              ' recording checks need verification. Check the affected interval in Files.',
            [cite(location, '', hash(passage))]
          )
        );
      }
      continue;
    }
    let digest: string | undefined;
    const at = (quote: string) =>
      cite(passage.locator, quote, (digest ??= hash(passage)));
    for (const m of passage.text.matchAll(
      /\[(?:unclear|inaudible|illegible|uncertain|unreadable)(?:[^\]\n]{0,60})\]/gi
    )) {
      const excerpt = passage.text.slice(
        Math.max(0, m.index - 60),
        m.index + m[0].length + 60
      );
      out.push(
        flag('Uncertain read', 'Verify the unclear passage in the original.', [
          at(excerpt),
        ])
      );
    }
    // Explicit references only. A missing match in a filename inventory
    // cannot establish that a recording exists or was withheld.
    for (const m of passage.text.matchAll(
      /\b(?:attachment|appendix|exhibit|camera|interview)(?:\s+(?:no\.?|number))?(?:\s*#\s*|\s+)(?:[A-Z]?\d+[A-Z]?(?:[.-]\d+)*|[A-Z])\b|\b[\w-]+\.(?:mp4|mov|wav|m4a|mp3|pdf|jpe?g|png)\b/gi
    )) {
      const label = m[0];
      // A camera number is often the current recording's own overlay.
      // Only an explicit reference to footage is a lead for another file.
      if (/^camera\b/i.test(label)) {
        const before = passage.text.slice(Math.max(0, m.index - 64), m.index);
        const after = passage.text.slice(
          m.index + label.length,
          m.index + label.length + 64
        );
        if (
          !/\b(?:footage|recording|video|clip)(?:\s+(?:from|of|on|for|by))?\s*(?:the\s+)?$/i.test(
            before
          ) &&
          !/^(?:['’]s)?\s+(?:footage|recording|video|clip)\b/i.test(after)
        )
          continue;
      }
      if (/\b(?:is|at|to|on|of|by|a)$/i.test(label) && !/[A-Z]$/.test(label))
        continue;
      const ref = normalize(label.replace(/\s+(?:no\.?|number)\s+/i, ' '));
      out.push(
        flag(
          'Missing item',
          label +
            ' — referenced but not located in the file inventory. Check names and the production list.',
          [at(label)],
          ref
        )
      );
    }
  }
  return out;
}

// Spelling and word-order similarities alone are suggestions. Automatic
// links require independent support from the record.
function aliasKeys(person: CaseBrainPerson) {
  const keys = new Set<string>();
  for (const value of [person.name, ...person.aliases]) {
    const words = normalize(value.normalize('NFKD').replace(/\p{M}/gu, ''))
      .replace(
        /^(?:officer|ofc|detective|det|sergeant|sgt|deputy|mr|mrs|ms|dr) /,
        ''
      )
      .split(' ');
    if (words.length < 2 || words.some(w => !/^[\p{L}]+$/u.test(w))) continue;
    const full = words.slice().sort().join(' ');
    keys.add('name/' + full);
    if (words.length !== 2 || words.some(w => w.length < 2)) continue;
    // One omission or substitution in a longer name component, with
    // the other component intact. No pairwise scan over the case.
    for (const [i, word] of words.entries()) {
      if (word.length < 4 || word.length > 64) continue;
      const prefix = 'spelling/' + i + '/' + words[1 - i] + '/';
      keys.add(prefix + word);
      if (word.length >= 5)
        for (let j = 0; j < word.length; j++)
          keys.add(prefix + word.slice(0, j) + word.slice(j + 1));
    }
  }
  return [...keys];
}

export function reviewItems(
  brain: CaseBrain,
  store: CaseReviews
): ReviewItem[] {
  const results = new Map<string, ReviewItem>();
  const add = (item: ReviewItem) => {
    if (
      !item.citations.length ||
      item.citations.some(c => c.projectId !== brain.projectId)
    )
      return;
    results.set(item.id, {
      ...item,
      state: store.choices?.[item.id] ?? item.state,
    });
  };
  const mentions = new Map<string, ReviewItem>();
  const inventory = new Map<string, string[]>();
  if (
    Object.values(store.flags ?? {}).some(group =>
      group.some(item => item.reference)
    )
  )
    for (const name of store.inventory ?? []) {
      const normalized = normalize(name);
      for (const word of new Set(normalized.split(' '))) {
        const files = inventory.get(word) ?? [];
        files.push(' ' + normalized + ' ');
        inventory.set(word, files);
      }
    }
  const located = new Map<string, boolean>();
  for (const group of Object.values(store.flags ?? {}))
    for (const item of group) {
      if (!item.reference) {
        add(item);
        continue;
      }
      const ref = item.reference;
      let found = located.get(ref);
      if (found === undefined) {
        const candidates = ref
          .split(' ')
          .map(word => inventory.get(word) ?? [])
          .sort((a, b) => a.length - b.length)[0];
        found = candidates.some(name => name.includes(' ' + ref + ' '));
        located.set(ref, found);
      }
      if (found) continue;
      const existing = mentions.get(ref);
      if (existing) existing.citations.push(...item.citations);
      else mentions.set(ref, { ...item, citations: [...item.citations] });
    }
  for (const item of mentions.values()) {
    const unique = new Map(item.citations.map(c => [key(c), c]));
    add(flag(item.category, item.text, [...unique.values()], item.reference));
  }
  for (const conflict of brain.contradictions) {
    const verify = isReadingMismatch(conflict);
    add(
      flag(
        verify ? 'Uncertain read' : 'Conflict',
        (verify ? 'Verify readings' : (conflict.kind ?? 'Possible conflict')) +
          ' — ' +
          conflict.text,
        conflict.citations
      )
    );
  }
  // A lead is searchable evidence, not an assignment. Restore any
  // decisions made in earlier versions without creating new queue rows.
  if (Object.keys(store.choices ?? {}).length)
    for (const q of brain.questions) {
      const lead = [q.kind, q.text, q.limitation].filter(Boolean).join(' · ');
      const previous = flag('Lead', lead, [
        ...q.citations,
        ...(q.counter ?? []),
      ]);
      if (store.choices?.[previous.id]) add(previous);
    }
  // Keep exact matches first so stored joins retain their original identifiers.
  const names = new Map<string, CaseBrainPerson>();
  const variants = new Map<string, CaseBrainPerson>();
  const automatic = automaticIdentities(brain.people);
  const advocates = advocateAliases(brain.people, automatic);
  const suggest = (
    other: CaseBrainPerson,
    person: CaseBrainPerson,
    linked = false
  ) => {
    const item = flag(
      'Identity',
      'Check whether ' +
        other.name +
        ' and ' +
        person.name +
        ' are the same person.',
      [...other.citations, ...person.citations]
    );
    item.identities = [other.id, person.id];
    // Stable through added citations. Respect choices saved by old versions.
    const stable = createHash('sha256')
      .update(
        JSON.stringify([
          'identity',
          brain.projectId,
          ...[other.id, person.id].sort(),
        ])
      )
      .digest('hex');
    if (!store.choices?.[item.id]) item.id = stable;
    if (
      linked ||
      (automatic.has(person.id) &&
        automatic.has(other.id) &&
        fullName(person.name) === fullName(other.name))
    ) {
      item.automatic = true;
      item.state = 'joined';
    }
    add(item);
  };
  for (const person of brain.people) {
    const advocate = advocates.get(person.id);
    if (advocate) {
      suggest(advocate, person, true);
      continue;
    }
    const name =
      (automatic.has(person.id) && fullName(person.name)) ||
      normalize(
        person.name.replace(/^(?:officer|det\.?|mr\.?|ms\.?|dr\.?)\s+/i, '')
      );
    if (!name) continue;
    const other = names.get(name);
    if (other) {
      suggest(other, person);
      continue;
    }
    names.set(name, person);
    const keys = aliasKeys(person);
    const similar = keys.map(k => variants.get(k)).find(Boolean);
    if (similar) suggest(similar, person);
    for (const k of keys) if (!variants.has(k)) variants.set(k, person);
  }
  return [...results.values()];
}

/** Joining is a view over the preserved records. Undo needs no reconstruction. */
export function reviewedPeople(
  people: CaseBrainPerson[],
  reviews: ReviewItem[],
  displayNames: Record<string, string> = {}
) {
  const pairs = reviews.filter(
    (item): item is ReviewItem & Required<Pick<ReviewItem, 'identities'>> =>
      item.identities?.length === 2
  );
  const joins = pairs.filter(i => i.state === 'joined');
  const renamed = (person: CaseBrainPerson) => {
    const label = Object.hasOwn(displayNames, person.id)
      ? displayNames[person.id]
      : undefined;
    return label
      ? {
          ...person,
          originalName: person.name,
          name: label,
          aliases: [person.name, ...person.aliases],
        }
      : person;
  };
  if (!joins.length) return people.map(renamed);
  // Resolve chains of approved spelling variants regardless of review order.
  const parent = new Map(people.map(p => [p.id, p.id]));
  function root(id: string) {
    if (!parent.has(id)) return;
    let cursor = id;
    let next = parent.get(cursor);
    while (next !== undefined && next !== cursor) {
      cursor = next;
      next = parent.get(cursor);
    }
    parent.set(id, cursor);
    return cursor;
  }
  const apart = pairs.filter(r => r.state === 'resolved');
  for (const item of joins.sort(
    (a, b) => Number(!!a.automatic) - Number(!!b.automatic)
  )) {
    const [a, b] = item.identities.map(root);
    if (!a || !b || a === b) continue;
    if (
      apart.some(r => {
        const [left, right] = r.identities.map(root);
        return (left === a && right === b) || (left === b && right === a);
      })
    )
      continue;
    parent.set(b, a);
  }
  const groups = new Map<string, CaseBrainPerson[]>();
  for (const p of people) {
    const id = root(p.id) ?? p.id;
    const group = groups.get(id) ?? [];
    group.push(p);
    groups.set(id, group);
  }
  const links = new Map<
    string,
    NonNullable<CaseBrainPerson['joinedSources']>
  >();
  for (const item of joins) {
    const [a, b] = item.identities;
    const id = root(a);
    if (!id || id !== root(b)) continue;
    const group = links.get(id) ?? [];
    group.push({
      id: item.id,
      source: item.citations.at(-1)?.sourceName ?? item.text,
    });
    links.set(id, group);
  }
  return [...groups].map(([rootId, group]) => {
    const main =
      group.find(p => Object.hasOwn(displayNames, p.id)) ??
      (/^(?:mr|ms|mrs)\.?\s+\S+$/i.test(group[0].name)
        ? group.find(p => fullName(p.name))
        : undefined) ??
      group[0];
    if (group.length === 1) return renamed(main);
    const aliases = [
      ...new Set(group.flatMap(p => [p.name, ...p.aliases])),
    ].filter(name => name !== main.name);
    const citations = [
      ...new Map(
        group.flatMap(p => p.citations).map(c => [key(c), c])
      ).values(),
    ];
    return renamed({
      ...main,
      joinedSources: links.get(rootId),
      possibleMentions: group.flatMap(p => p.possibleMentions ?? []),
      aliases: aliases.filter(
        a =>
          !/\b(?:defendant|pro se|inmate|indigent|witness)\b|#|\d{5}/i.test(a)
      ),
      citations,
      role: group.every(p => p.role === main.role)
        ? main.role
        : ('other' as const),
      note: group.find(p => p.note)?.note,
    });
  });
}

export function overviewPage(
  brain: CaseBrain,
  request: OverviewRequest,
  items: ReviewItem[]
): OverviewPage {
  const { section } = request;
  const terms = (request.query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const matches = (
    row:
      | CaseBrain['people'][number]
      | CaseBrain['timeline'][number]
      | CaseBrain['facts'][number]
      | CaseBrain['questions'][number]
      | ReviewItem
  ) => {
    if (!terms.length) return true;
    const fields =
      'name' in row
        ? [row.name, caseBrainRoleLabel[row.role], row.note, ...row.aliases]
        : [
            row.text,
            'category' in row ? row.category : '',
            'kind' in row ? row.kind : '',
            'when' in row
              ? [
                  row.when,
                  row.until,
                  row.clock,
                  row.zone,
                  row.offset,
                  row.disputed ? 'disputed' : '',
                ].join(' ')
              : '',
            'link' in row && row.link ? Object.values(row.link).join(' ') : '',
            'limitation' in row ? row.limitation : '',
          ];
    const sources = [
      ...row.citations,
      ...('possibleMentions' in row ? (row.possibleMentions ?? []) : []),
      ...('counter' in row ? (row.counter ?? []) : []),
    ];
    const haystack = [
      ...fields,
      ...sources.flatMap(c => [c.sourceName, c.locator, c.quote]),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every(term => haystack.includes(term));
  };
  const review = items.filter(
    item =>
      (request.state === 'all' ||
        (request.state ?? 'pending') === item.state) &&
      matches(item)
  );
  const groups = {
    people: brain.people.filter(matches),
    timeline: brain.timeline.filter(matches),
    facts: brain.facts.filter(matches),
    contradictions: brain.contradictions.filter(matches),
    questions: brain.questions.filter(matches),
    review,
  };
  const rank = {
    defendant: 0,
    victim: 1,
    officer: 2,
    witness: 3,
    expert: 4,
    attorney: 5,
    other: 6,
  };
  if (section === 'people')
    groups.people.sort(
      (a, b) =>
        rank[a.role] - rank[b.role] || b.citations.length - a.citations.length
    );
  if (section === 'contradictions')
    groups.contradictions.sort(
      (a, b) => Number(isReadingMismatch(a)) - Number(isReadingMismatch(b))
    );
  const totals = {
    people: groups.people.length,
    timeline: groups.timeline.length,
    facts: groups.facts.length,
    contradictions: groups.contradictions.filter(e => !isReadingMismatch(e))
      .length,
    questions: groups.questions.length,
    review: review.length,
  };
  const matched = groups[section].length;
  const size = Math.max(1, Math.min(100, Math.trunc(request.size ?? 40)));
  const requested = Math.max(0, Math.trunc(request.offset ?? 0));
  const offset =
    requested < matched
      ? requested
      : Math.max(0, Math.floor((matched - 1) / size) * size);
  const data = emptyCaseBrain(brain.projectId);
  data.updatedAt = brain.updatedAt;
  if (section !== 'review')
    Object.assign(data, {
      [section]: groups[section].slice(offset, offset + size),
    });
  const empty = !(
    brain.people.length ||
    brain.timeline.length ||
    brain.questions.length ||
    brain.facts.length ||
    brain.contradictions.length ||
    items.length
  );
  return {
    data,
    matched,
    totals,
    empty,
    size,
    offset,
    review: section === 'review' ? review.slice(offset, offset + size) : [],
  };
}
