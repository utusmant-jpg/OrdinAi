import {
  type CaseBrain,
  type CaseBrainCitation,
  type CaseBrainContradiction,
  type CaseBrainEvent,
  isReadingMismatch,
  type ReviewFocus,
  type ReviewItem,
  type ReviewResult,
  type ReviewRow,
} from '../../shared/ordin-case-brain';

// These are navigation facets, not assertions about the event. In particular,
// a citation to a motion can describe the incident rather than a court date.
const procedural = [
  /\b(?:(?:e-?)?filed|filings?|docket(?:ed)?|trial (?:date|period|management)|listed trial|pre-?trial|arraign(?:ment|ed)|deposition|deposed|subpoena|continuance|charged .+ by information|status conference|order (?:was |is )?(?:entered|signed|issued|set|requires)|court (?:had )?(?:entered|held|ordered|set|granted|denied|heard))\b/i,
  /\b(?:a|the|court|status|evidentiary|motion|bond|preliminary|suppression|scheduled) hearing\b|\bhearing (?:was|is|will|set|held|notice|date)\b/i,
  /\b(?:motion to withdraw|(?:moved|asked|allowed) to withdraw|order withdrew|appointed counsel|self-representation|certificate of service|electronic.signature|correspondence|mailed|cover sheet|(?:sent|dated) (?:a|the) letter|letter (?:was|is|bears|dated|sent)|discovery (?:notice|packet|compilation))\b/i,
];
function track(event: CaseBrainEvent) {
  if (event.clock === 'recording') return 'recording';
  if (
    event.clock === 'report' ||
    event.clock === 'receipt' ||
    event.clock === 'publication' ||
    procedural.some(pattern => pattern.test(event.text))
  )
    return 'procedure';
  return 'incident';
}

// Labels are navigational. We retain each account, even on the same day
// and topic, because it may describe a second incident or disagree.
function subject(text: string) {
  if (/\b(?:911|9-1-1|emergency call|dispatch(?:er|ed)?)\b/i.test(text))
    return 'Emergency calls and dispatch';
  if (/\b(?:arriv(?:al|ed)|respond(?:ing|ed))\b/i.test(text))
    return 'Response and arrival';
  if (
    /\b(?:interview(?:ed)?|questioning|statement|testimon(?:y|ies))\b/i.test(
      text
    )
  )
    return 'Interviews and statements';
  if (/\b(?:arrest(?:ed)?|detain(?:ed)?|taken into custody)\b/i.test(text))
    return 'Arrest and detention';
  return 'Events';
}

const passage = (c: CaseBrainCitation) =>
  JSON.stringify([c.sourceId, c.locator, c.quote]);

// A shared page alone is too broad, especially for long transcripts and
// affidavits. Link only comparisons citing the same quoted passage.
function conflictsByPassage(brain: CaseBrain) {
  const index = new Map<string, CaseBrainContradiction[]>();
  for (const row of brain.contradictions) {
    if (
      row.verification !== 'supported' ||
      isReadingMismatch(row) ||
      row.citations.some(c => c.projectId !== brain.projectId) ||
      new Set(row.citations.map(passage)).size < 2
    )
      continue;
    for (const citation of row.citations) {
      if (!citation.quote.trim()) continue;
      const key = passage(citation);
      const matches = index.get(key) ?? [];
      matches.push(row);
      index.set(key, matches);
    }
  }
  return index;
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
function dayKey(event: CaseBrainEvent) {
  const date = event.sortKey?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!date) return '';
  const instant = new Date(date);
  return Number.isFinite(instant.getTime()) &&
    instant.toISOString().startsWith(date)
    ? date
    : '';
}

function elapsed(event: CaseBrainEvent) {
  return event.when.match(/\b\d{1,4}:[0-5]\d:[0-5]\d(?:\.\d+)?\b/)?.[0];
}

const facets = {
  incident: 'Incident and other events',
  procedure: 'Reports and procedure',
  recording: 'Recording',
};
const monthFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
type Observation = {
  event: CaseBrainEvent;
  track: keyof typeof facets;
  topic: string;
  date: string;
  time: string;
  source: string;
  conflicts: CaseBrainContradiction[];
  search?: string;
};
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function ordered(a: Observation, b: Observation) {
  // Elapsed video time isn't a time of day. Keep each recording separate,
  // including when two videos have the same date and elapsed time.
  const day = compare(a.date || '~', b.date || '~');
  if (day) return day;
  if (a.track === 'recording' || b.track === 'recording') {
    if (a.track !== 'recording') return -1;
    if (b.track !== 'recording') return 1;
    const bySource = compare(a.source, b.source);
    if (bySource) return bySource;
    return compare(a.time || '~', b.time || '~');
  }
  return compare(a.time, b.time);
}
function matches(obs: Observation, terms: string[]) {
  if (!terms.length) return true;
  const e = obs.event;
  const words = (obs.search ??= [
    obs.topic,
    e.text,
    e.when,
    e.until,
    e.zone,
    e.offset,
    e.sortKey,
    obs.date && dateFormat.format(new Date(obs.date)),
    ...e.citations.flatMap(c => [c.sourceName, c.locator, c.quote]),
    ...obs.conflicts.map(c => c.text),
  ]
    .join(' ')
    .toLowerCase());
  return terms.every(term => words.includes(term));
}
function keyOf(row: Observation, detailed: boolean) {
  const e = row.event;
  if (row.track === 'recording') {
    // If there's no reliable elapsed time, don't put unknown observations
    // into a shared minute or assume that they belong at the start.
    return JSON.stringify([
      row.date,
      row.track,
      row.source,
      detailed ? row.time.split(':').slice(0, 2).join(':') || e.id : '',
    ]);
  }
  if (detailed)
    return JSON.stringify([
      row.date,
      row.track,
      e.when,
      e.until,
      e.zone,
      e.offset,
      e.clock,
      e.text.toLowerCase().replace(/\s+/g, ' ').trim(),
    ]);
  return JSON.stringify([
    row.track === 'procedure' ? row.date.slice(0, 7) : row.date,
    row.track,
    row.date ? '' : row.source,
    row.topic,
  ]);
}

function original(obs: Observation): ReviewRow {
  const { event, conflicts } = obs;
  return {
    id: event.id,
    label: facets[obs.track],
    title: event.when,
    text: event.text,
    event,
    citations: event.citations,
    conflicts,
  };
}
function groupRow(group: Observation[], detailed: boolean): ReviewRow {
  const first = group[0];
  const { date, track } = first;
  const example =
    group.find(row => row.event.disputed || row.conflicts.length) ?? first;
  const month = !detailed && track === 'procedure';
  const day = date
    ? (month ? monthFormat : dateFormat).format(new Date(date))
    : 'Undated';
  const name = first.event.citations[0]?.sourceName;
  const recording = track === 'recording';
  const title = recording
    ? [...new Set(first.event.citations.map(c => c.sourceName))].join(' · ') ||
      'Recording'
    : detailed
      ? first.event.when
      : !date && name
        ? name
        : first.topic || facets[track];
  const minute =
    recording && detailed
      ? elapsed(first.event)?.split(':').slice(0, 2).join(':')
      : '';
  return {
    id: first.event.id,
    label: day,
    title,
    detail: minute
      ? 'Elapsed ' + minute + ':00'
      : recording
        ? 'Recording'
        : detailed || !date
          ? facets[track]
          : undefined,
    text: example.event.text,
    count: group.length,
    citations: example.event.citations,
    tags:
      example.conflicts.length || example.event.disputed
        ? ['Accounts differ']
        : [],
  };
}

/** All observations stay in the source snapshot. Only one page of group
 * summaries or individual observations crosses the process boundary. */
export function buildTimeline(brain: CaseBrain, _items: ReviewItem[]) {
  const index = conflictsByPassage(brain);
  const rows: Observation[] = [];
  for (const event of brain.timeline) {
    if (event.citations.some(c => c.projectId !== brain.projectId)) continue;
    const kind = track(event);
    const time =
      kind === 'recording'
        ? (elapsed(event) ?? '').replace(/^\d+/, h => h.padStart(4, '0'))
        : (event.sortKey?.split('T')[1] ?? '');
    rows.push({
      event,
      date: dayKey(event),
      time,
      track: kind,
      topic: kind === 'incident' ? subject(event.text) : '',
      source:
        kind === 'recording'
          ? JSON.stringify(
              [...new Set(event.citations.map(c => c.sourceId))].sort()
            )
          : (event.citations[0]?.sourceId ?? event.id),
      conflicts: [
        ...new Set(event.citations.flatMap(c => index.get(passage(c)) ?? [])),
      ],
    });
  }
  rows.sort(ordered);
  // Keep only the current grouping. Paging and expanding an item then cost
  // O(page size) after first display. Earlier queries are discarded.
  let key: string | undefined;
  let filtered: Observation[] = [];
  let groups: Observation[][] = [];
  const byId = new Map<string, Observation[]>();
  const summaries = new Map<Observation[], ReviewRow>();
  return (focus: ReviewFocus): ReviewResult => {
    const { filter, mode = 'overview', id } = focus;
    const terms = (focus.query ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const detailed = mode === 'detailed';
    const next = JSON.stringify([mode, filter, terms]);
    if (next !== key) {
      filtered = rows.filter(
        row =>
          (!filter || filter === 'all' || row.track === filter) &&
          matches(row, terms)
      );
      groups = [];
      byId.clear();
      summaries.clear();
      if (mode !== 'complete') {
        const byKey = new Map<string, Observation[]>();
        for (const row of filtered) {
          const groupKey = keyOf(row, detailed);
          let group = byKey.get(groupKey);
          if (!group) {
            group = [];
            byKey.set(groupKey, group);
            groups.push(group);
            byId.set(row.event.id, group);
          }
          group.push(row);
        }
      }
      key = next;
    }
    const start = Math.max(0, Math.trunc(focus.offset ?? 0));
    const end = start + Math.max(1, Math.min(50, Math.trunc(focus.size ?? 20)));
    const observations =
      mode === 'complete' ? filtered : id ? (byId.get(id) ?? []) : undefined;
    return observations
      ? {
          total: observations.length,
          rows: observations.slice(start, end).map(original),
        }
      : {
          total: groups.length,
          rows: groups.slice(start, end).map(group => {
            const summary = summaries.get(group) ?? groupRow(group, detailed);
            summaries.set(group, summary);
            return summary;
          }),
        };
  };
}
