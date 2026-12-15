import './case-overview.css';

import {
  type CaseBrain,
  type CaseBrainCitation,
  caseBrainRoleLabel,
  type CaseBrainStatus,
  emptyCaseBrain,
  isReadingMismatch,
  type OverviewPage,
  type OverviewRequest,
  type OverviewSection,
  type ReviewItem,
  type ReviewState,
} from '@affine/electron/ordin-case-brain';
import {
  HelpIcon,
  SearchIcon,
  StarIcon,
  TimelineIcon,
  UserIcon,
} from '@blocksuite/icons/rc';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { useDocumentDock } from './document-dock';
import { evidenceConnections } from './evidence-connections';
import { LocationView } from './sections/location-view';
import {
  CiteChip,
  RsIcon,
  shortFileName,
  shortLocator,
} from './sections/review-suite-ui';
import { plainLocator } from './sections/source-label';
import { EmptyState, type SegOption, SegTabs, Status } from './ui/kit';
import { matterSpendLine, useUsageSummary } from './usage-summary';
import { WitnessComparison } from './witness-comparison';
import type { LibraryFile, WorkspaceState } from './workspace-state';

/**
 * What Ordin found in a case: a timeline, the people, conflicts between
 * accounts, key facts and open questions, kept up to date from the case's
 * files. Every line links to the page or moment it came from; opening one
 * keeps the current conversation or review in place.
 *
 * The Review page shows one panel at a time under its own tabs (`view`).
 * The viewer beside a chat shows the same panels with a small tab strip.
 */
const sections = [
  ['timeline', 'Timeline'],
  ['people', 'People'],
  ['contradictions', 'Conflicts'],
  ['facts', 'Key facts'],
  ['questions', 'Open questions'],
] as const;
export type OverviewView =
  | OverviewSection
  | 'connections'
  | 'accounts'
  | 'locations';
type SectionKey = (typeof sections)[number][0];

/** The name and one-line purpose of each panel, in everyday words. */
export const overviewViews: Record<
  OverviewView,
  { label: string; title: string; lede: string }
> = {
  timeline: {
    label: 'Timeline',
    title: 'Timeline',
    lede: 'What happened, in order. Open a source to see the exact page or moment.',
  },
  people: {
    label: 'People',
    title: 'People',
    lede: 'Everyone named in the files, and what the files say about them.',
  },
  contradictions: {
    label: 'Conflicts',
    title: 'Conflicts',
    lede: 'Places where two accounts do not agree. Read both sides before you rely on either.',
  },
  facts: {
    label: 'Key facts',
    title: 'Key facts',
    lede: 'The facts that matter most, each with the page or moment it comes from.',
  },
  questions: {
    label: 'Open questions',
    title: 'Open questions',
    lede: 'Questions raised while reading the files. Search All entries to compare them with other passages.',
  },
  review: {
    label: 'Source notes',
    title: 'Source notes and decisions',
    lede: 'Places where Ordin was not sure. Open the source, look for yourself, then say what you decided.',
  },
  accounts: {
    label: 'Compare accounts',
    title: 'Compare what people said',
    lede: 'Put two things one person said side by side and see what differs.',
  },
  locations: {
    label: 'Places',
    title: 'Places',
    lede: 'Locations with coordinates found in the files, in time order.',
  },
  connections: {
    label: 'Connections',
    title: 'How things connect',
    lede: 'Pick a person, an event or a file to see everything linked to it.',
  },
};

export function caseOverviewStatusLine(
  status: CaseBrainStatus | undefined,
  empty: boolean
) {
  if (status?.state === 'off')
    return 'Choose a model in Settings → Evidence to build this overview from the case files.';
  if (status?.notice && !status.pendingFiles) return status.notice;
  if (status?.notice && status.pendingFiles > 0)
    return (
      status.notice +
      ' ' +
      status.pendingFiles +
      ' file' +
      (status.pendingFiles === 1 ? ' is' : 's are') +
      ' still to read.'
    );
  if (status?.state === 'idle' && status.pendingFiles > 0)
    return (
      status.pendingFiles +
      ' file' +
      (status.pendingFiles === 1 ? ' is' : 's are') +
      ' still to read. Ordin tries again on its own.'
    );
  if (
    (status?.state === 'running' || status?.state === 'queued') &&
    status.pendingFiles > 0
  )
    return (
      'Reading ' +
      status.pendingFiles +
      ' more file' +
      (status.pendingFiles === 1 ? '' : 's') +
      '…'
    );
  if (empty)
    return 'Ordin fills this in as it reads the case files. Every line links to its source.';
  return 'Built from the case files. Every line links to its source.';
}

export function useCaseBrain(
  projectId: string | undefined,
  request?: OverviewRequest,
  reload = 0
) {
  const [brain, setBrain] = useState<CaseBrain>(() =>
    emptyCaseBrain(projectId ?? '')
  );
  const [status, setStatus] = useState<CaseBrainStatus>();
  const revision = useRef<number>(-1);
  const [snapshot, setSnapshot] = useState<{
    request: OverviewRequest;
    page: OverviewPage;
  }>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [readingWhole, setReadingWhole] = useState(false);
  const liveStatus = status?.projectId === projectId ? status : undefined;
  const page =
    snapshot?.request === request && snapshot?.page.data.projectId === projectId
      ? snapshot?.page
      : undefined;
  const paged = !!(request && window.ordinCaseBrain?.page);
  useEffect(() => {
    const bridge = window.ordinCaseBrain;
    if (!bridge?.page || !request || !projectId) return;
    let active = true;
    setLoadFailed(false);
    void bridge
      .page(projectId, request)
      .then(result => {
        if (!active) return;
        if (result.data.projectId !== projectId) {
          setLoadFailed(true);
          return;
        }
        setSnapshot({ request, page: result });
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, request, liveStatus?.revision]);
  useEffect(() => {
    const bridge = window.ordinCaseBrain;
    setBrain(emptyCaseBrain(projectId ?? ''));
    setStatus(undefined);
    setLoadFailed(false);
    revision.current = -1;
    if (!bridge || !projectId) return;
    let live = true;
    const load = async (expected: number) => {
      setReadingWhole(true);
      try {
        const next = await bridge.get(projectId);
        if (!live || revision.current !== expected) return;
        if (next?.projectId !== projectId) {
          setLoadFailed(true);
          return;
        }
        setLoadFailed(false);
        setBrain(next);
      } finally {
        if (live && revision.current === expected) setReadingWhole(false);
      }
    };
    const refreshOverview = (expected: number) => {
      load(expected).catch(() => {
        if (live && revision.current === expected) setLoadFailed(true);
      });
    };
    const apply = (next: CaseBrainStatus) => {
      if (
        !live ||
        next?.projectId !== projectId ||
        next.revision < revision.current
      )
        return;
      setStatus(next);
      if (next.revision !== revision.current) {
        revision.current = next.revision;
        if (!paged) refreshOverview(next.revision);
      }
    };
    const unsubscribe = bridge.onProgress(apply);
    bridge
      .status(projectId)
      .then(apply)
      .catch(() => {
        if (live && !paged && revision.current < 0) refreshOverview(-1);
      });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [projectId, paged, reload]);
  const current =
    brain.projectId === projectId ? brain : emptyCaseBrain(projectId ?? '');
  return {
    brain: page?.data ?? current,
    status: liveStatus,
    page,
    loadFailed,
    loading: !loadFailed && (paged ? !page : readingWhole && !brain.updatedAt),
  };
}

const roleOrder: Record<string, number> = {
  defendant: 0,
  victim: 1,
  officer: 2,
  witness: 3,
  expert: 4,
  attorney: 5,
  other: 6,
};
/** People a lawyer looks for first: the accused, the person harmed, then
 * officers and witnesses; within a role, the most cited first. */
export function orderedPeople(people: CaseBrain['people']) {
  return people
    .map((person, index) => ({ person, index }))
    .sort(
      (a, b) =>
        (roleOrder[a.person.role] ?? 6) - (roleOrder[b.person.role] ?? 6) ||
        b.person.citations.length - a.person.citations.length ||
        a.index - b.index
    )
    .map(item => item.person);
}
const titleWords = new Set(
  'officer ofc off sa special agent det detective sgt sergeant lt lieutenant deputy dep cpl corporal mr mrs ms miss dr judge hon capt captain chief sheriff trooper tpr inspector investigator patrolman the'.split(
    ' '
  )
);
function words(name: string) {
  return name
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(word => word && !titleWords.has(word));
}
/**
 * Other names worth showing: not the person's own name again with a title,
 * an initial or a different case or order ("Ofc. C. Grubb" for "Connor
 * Grubb"), but distinct ones such as "Badge 292" or "unidentified female".
 */
export function distinctAliases(name: string, aliases: string[]) {
  const own = new Set(words(name));
  const initials = new Set([...own].map(word => word[0]));
  const isOwn = (word: string) =>
    own.has(word) || (word.length === 1 && initials.has(word));
  const seen = new Set<string>();
  return aliases.filter(alias => {
    const parts = words(alias);
    const extra = parts.filter(word => !isOwn(word));
    if (!extra.length) return false;
    const key = extra.sort().join(' ');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function Citations({
  citations,
  files,
  label = 'Sources',
}: {
  citations: CaseBrainCitation[];
  files: Map<string, LibraryFile>;
  label?: string;
}) {
  const dock = useDocumentDock();
  const open = (citation: CaseBrainCitation, trigger: HTMLElement) => {
    const file = files.get(citation.sourceId);
    if (
      !file ||
      !dock ||
      file.projectId !== citation.projectId ||
      (citation.originalHash && citation.originalHash !== file.sha256)
    )
      return;
    dock.openDocument(
      file,
      citation.locator,
      {
        excerpt: citation.quote,
        label: 'Case overview',
        pinpointQuotes: citation.quote ? [citation.quote] : [],
      },
      trigger
    );
  };
  if (!citations.length) return null;
  return (
    <ul className="ordin-cites" aria-label={label}>
      {citations.map(citation => {
        const source = files.get(citation.sourceId);
        const file =
          source?.projectId === citation.projectId ? source : undefined;
        const stale =
          !!file &&
          !!citation.originalHash &&
          file.sha256 !== citation.originalHash;
        const name = file?.name ?? citation.sourceName;
        const where = shortLocator(citation.locator);
        const openable = !!file && !!dock && !stale;
        return (
          <li key={citation.sourceId + citation.locator + citation.quote}>
            <CiteChip
              name={name}
              locator={citation.locator}
              onOpen={openable ? trigger => open(citation, trigger) : undefined}
              problem={
                stale
                  ? 'File changed'
                  : !file
                    ? 'File not available'
                    : undefined
              }
              label={
                'Open ' +
                shortFileName(name) +
                ' · ' +
                where +
                (citation.quote ? '. Quote: ' + citation.quote : '')
              }
              title={
                stale
                  ? 'This file has changed since Ordin read it. Check the current file in Files.'
                  : (citation.quote
                      ? '“' + citation.quote + '”'
                      : 'Check against the original') +
                    ' — ' +
                    plainLocator(citation.locator)
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

export function filterOverview(data: CaseBrain, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return data;
  const matches = (entry: CaseBrain[SectionKey][number]) => {
    const fields =
      'name' in entry
        ? [
            entry.name,
            ...entry.aliases,
            entry.note,
            caseBrainRoleLabel[entry.role],
          ]
        : [entry.text, 'when' in entry ? entry.when : ''];
    const text = [
      ...fields,
      ...entry.citations.flatMap(c => [
        c.sourceName,
        plainLocator(c.locator),
        c.quote,
      ]),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every(term => text.includes(term));
  };
  return {
    ...data,
    people: data.people.filter(matches),
    timeline: data.timeline.filter(matches),
    facts: data.facts.filter(matches),
    questions: data.questions.filter(matches),
    contradictions: data.contradictions.filter(matches),
  };
}

/* ---------- Words for the codes Ordin stores ---------- */

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});
const clockWords: Record<string, string> = {
  report: 'Time of the report',
  receipt: 'Time received',
  publication: 'Time published',
  recording: 'Clock in the recording',
  spoken: 'Time as spoken',
};
const conflictWords: Record<string, string> = {
  direct: 'The files disagree',
  'changed statement': 'A statement changed',
  timing: 'The times do not match',
  omission: 'Something is left out',
  'reading difference': 'May be a reading difference',
};
const basisWords: Record<string, string> = {
  observation: 'Seen or heard first-hand',
  reported: 'Reported by someone',
  inference: 'Worked out from the files',
};
const leadWords: Record<string, string> = {
  favorable: 'May help the defense',
  adverse: 'May hurt the defense',
  credibility: 'Credibility',
  procedure: 'Procedure',
  gap: 'Something is missing',
  'follow-up': 'Follow up',
};
const reviewWords: Record<ReviewItem['category'], string> = {
  'Failed read': 'Ordin could not read this',
  'Uncertain read': 'Ordin may have misread this',
  Identity: 'Same person?',
  Conflict: 'Possible conflict',
  'Missing item': 'Something may be missing',
  'Unverified quote': 'A quote did not match',
  Lead: 'Worth a look',
};
const reviewFilters = [
  { value: 'pending', label: 'To do' },
  { value: 'deferred', label: 'Later' },
  { value: 'resolved', label: 'Checked' },
  { value: 'joined', label: 'Joined' },
  { value: 'all', label: 'All' },
] as const satisfies readonly SegOption<ReviewState | 'all'>[];
const reviewStateWords: Record<ReviewState, string> = {
  pending: 'Needs your decision',
  deferred: 'Saved for later',
  resolved: 'Checked',
  joined: 'Joined as one person',
};

/** A review item's text without the code word the reader already sees as a tag. */
function reviewText(text: string) {
  return text
    .replace(
      /^(?:direct|changed statement|timing|omission|reading difference|favorable|adverse|credibility|procedure|gap|follow-up)\s*[—·-]\s*/i,
      ''
    )
    .replace(
      'The file has incomplete coverage.',
      'Ordin could only read part of this file.'
    )
    .replace(
      'did not match this reading',
      'did not match the text of the file'
    );
}

const monthNames =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|am|pm|a\.m\.|p\.m\.|at|on|utc|gmt)\b/gi;
/**
 * The date and time as the file writes them say more than a sortable key
 * when they hedge ("about 10 pm", "evening of March 14"). Then the reader
 * sees the file's own words under the time.
 */
function saysMoreThanClock(when: string) {
  return /[a-z]{3,}/i.test(when.replace(monthNames, ''));
}

type TimelineDay = {
  key: string;
  label: string;
  events: CaseBrain['timeline'];
};
/** Events grouped by calendar day, in the order Ordin already sorted them. */
export function timelineDays(events: CaseBrain['timeline']) {
  const days = new Map<string, TimelineDay>();
  for (const event of events) {
    const date = event.sortKey?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const key = date
      ? date[0]
      : event.clock === 'recording'
        ? 'recording'
        : 'undated';
    let day = days.get(key);
    if (!day) {
      day = {
        key,
        label: date
          ? dayFormat.format(
              new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]))
            )
          : key === 'recording'
            ? 'Moments in the recordings'
            : 'Date not stated',
        events: [],
      };
      days.set(key, day);
    }
    day.events.push(event);
  }
  return [...days.values()];
}
function eventTime(event: CaseBrain['timeline'][number], dated: boolean) {
  const clock = event.sortKey?.match(/T(\d{2}:\d{2})/)?.[1];
  if (clock) return clock + (event.until ? ' – ' + event.until : '');
  if (dated) return 'No time given';
  if (event.clock === 'recording') {
    const [from, to] = event.when.split(/\s*[–-]\s*/);
    return shortLocator(from) + (to ? ' – ' + shortLocator(to) : '');
  }
  return event.when + (event.until ? ' – ' + event.until : '');
}

function initials(name: string) {
  const parts = words(name);
  return (
    ((parts[0]?.[0] ?? '') + (parts.at(-1)?.[0] ?? '')).toUpperCase() || '?'
  );
}

function Timeline({
  events,
  cite,
}: {
  events: CaseBrain['timeline'];
  cite: (citations: CaseBrainCitation[]) => ReactNode;
}) {
  const days = useMemo(() => timelineDays(events), [events]);
  return (
    <div className="ov-timeline">
      {days.map(day => {
        const dated = /^\d/.test(day.key);
        return (
          <section key={day.key} className="ov-day" aria-label={day.label}>
            <h3 className="ov-day-head">
              {day.label}
              <span data-tnum>
                {day.events.length}{' '}
                {day.events.length === 1 ? 'event' : 'events'}
              </span>
            </h3>
            <ol className="ov-events">
              {day.events.map(event => {
                const extra = [
                  event.clock ? clockWords[event.clock] : '',
                  event.zone,
                  event.offset,
                ].filter(Boolean);
                return (
                  <li
                    key={event.id}
                    className="ov-event"
                    data-disputed={event.disputed || undefined}
                  >
                    <div className="ov-event-time" data-tnum title={event.when}>
                      {eventTime(event, dated)}
                    </div>
                    <div className="ov-event-body">
                      {event.disputed && (
                        <Status tone="warning">
                          Disputed: the files do not agree on this
                        </Status>
                      )}
                      <p className="ov-text">{event.text}</p>
                      {(extra.length > 0 ||
                        (dated && saysMoreThanClock(event.when))) && (
                        <p className="ov-quiet">
                          {[
                            dated && saysMoreThanClock(event.when)
                              ? 'Written as “' + event.when + '”'
                              : '',
                            ...extra,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                      {cite(event.citations)}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

function Conflict({
  entry,
  cite,
}: {
  entry: CaseBrain['contradictions'][number];
  cite: (citations: CaseBrainCitation[], label?: string) => ReactNode;
}) {
  const [first, second, ...rest] = entry.citations;
  const sameFile = !!second && first.sourceId === second.sourceId;
  return (
    <li className="ov-conflict">
      {entry.kind && (
        <p className="ov-tag">{conflictWords[entry.kind] ?? entry.kind}</p>
      )}
      <p className="ov-text">{entry.text}</p>
      {second ? (
        <div className="ov-sides">
          {[first, second].map((side, index) => (
            <div className="ov-side" key={index}>
              <p className="ov-side-label">
                {index === 0
                  ? sameFile
                    ? 'In one place it says'
                    : 'One file says'
                  : sameFile
                    ? 'In another place it says'
                    : 'Another says'}
              </p>
              {side.quote && <blockquote>“{side.quote}”</blockquote>}
              {cite([side], index ? 'Second source' : 'First source')}
            </div>
          ))}
        </div>
      ) : (
        cite(entry.citations)
      )}
      {rest.length > 0 && (
        <div className="ov-also">
          <p className="ov-side-label">Also see</p>
          {cite(rest, 'More sources')}
        </div>
      )}
    </li>
  );
}

const kindWords = (kind: string) => (kind === 'Source' ? 'File' : kind);

function Connections({
  brain,
  files,
  query,
  search,
}: {
  brain: CaseBrain;
  files: Map<string, LibraryFile>;
  query: string;
  search: (value: string) => void;
}) {
  const nodes = useMemo(
    () => evidenceConnections(brain, files),
    [brain, files]
  );
  const [path, setPath] = useState<string[]>([]);
  const [limit, setLimit] = useState(20);
  const focus = nodes.get(path.at(-1) ?? '');
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = useMemo(
    () =>
      focus
        ? [...focus.edges.keys()]
            .map(id => nodes.get(id))
            .filter(node => node !== undefined)
        : [...nodes.values()].sort((a, b) => b.edges.size - a.edges.size),
    [focus, nodes]
  );
  const results = terms.length
    ? all.filter(n => {
        const haystack = [
          n.kind,
          n.label,
          ...(n.aliases ?? []),
          ...[...n.citations, ...(n.counter ?? [])].flatMap(c => [
            c.sourceName,
            c.locator,
            c.quote,
          ]),
        ]
          .join(' ')
          .toLowerCase();
        return terms.every(term => haystack.includes(term));
      })
    : all;
  const panel = useRef<HTMLDivElement>(null);
  const go = (next: string[]) => {
    panel.current?.focus();
    setPath(next);
    setLimit(20);
    search('');
  };
  return (
    <div
      className="ov-graph"
      tabIndex={-1}
      ref={panel}
      role="group"
      aria-label={focus?.label ?? 'Connections'}
    >
      {focus && (
        <div className="ov-focus">
          <div className="ov-actions">
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={() => go([])}
            >
              All connections
            </button>
            {path.length > 1 && (
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                onClick={() => go(path.slice(0, -1))}
              >
                Back one step
              </button>
            )}
          </div>
          <p className="ov-tag">
            {kindWords(focus.kind)} · {focus.edges.size} linked
          </p>
          <strong className="ov-focus-name" aria-live="polite">
            {focus.label}
          </strong>
          {!!focus.citations.length && (
            <Citations citations={focus.citations} files={files} />
          )}
          {!!focus.counter?.length && (
            <>
              <p className="ov-side-label">
                Evidence that points the other way
              </p>
              <Citations
                citations={focus.counter}
                files={files}
                label="Sources that point the other way"
              />
            </>
          )}
        </div>
      )}
      {results.length ? (
        <ul aria-label="Evidence connections" className="ok-list">
          {results.slice(0, limit).map(item => (
            <li key={item.id}>
              <button
                type="button"
                className="ok-row ov-node"
                onClick={() => go([...path, item.id])}
              >
                <span className="ov-node-kind">
                  {focus ? focus.edges.get(item.id) + ' · ' : ''}
                  {kindWords(item.kind)}
                </span>
                <span className="ov-node-label">{item.label}</span>
                <span className="ov-node-count" data-tnum>
                  {item.edges.size} linked ›
                </span>
              </button>
              {focus?.kind === 'Source' && (
                <div className="ov-node-cites">
                  <Citations
                    citations={[
                      ...item.citations,
                      ...(item.counter ?? []),
                    ].filter(c => focus.id === 'file/' + c.sourceId)}
                    files={files}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="os-brain-empty">
          {query
            ? 'Nothing here matches your search.'
            : 'Nothing is linked yet. Links appear as Ordin reads the files.'}
        </p>
      )}
      {limit < results.length && (
        <button
          type="button"
          className="o-btn"
          data-size="sm"
          onClick={() => setLimit(limit + 20)}
        >
          Show more · {results.length - limit} remaining
        </button>
      )}
    </div>
  );
}

const emptyWords: Record<SectionKey, { title: string; body: string }> = {
  timeline: {
    title: 'No events yet',
    body: 'Dates and times from the files will appear here in order.',
  },
  people: {
    title: 'No people yet',
    body: 'Everyone named in the files will appear here with what the files say about them.',
  },
  contradictions: {
    title: 'No conflicts found so far',
    body: 'When two accounts do not agree, both sides will appear here next to each other.',
  },
  facts: {
    title: 'No key facts yet',
    body: 'The facts that matter most will appear here, each with its page.',
  },
  questions: {
    title: 'No open questions yet',
    body: 'Things the files leave unanswered will appear here.',
  },
};
const emptyIcons: Record<SectionKey, ReactNode> = {
  timeline: <TimelineIcon />,
  people: <UserIcon />,
  contradictions: <RsIcon.Compare />,
  facts: <StarIcon />,
  questions: <HelpIcon />,
};

export function CaseOverview({
  initialWitness,
  projectId,
  files,
  update,
  view,
  onView,
  onOpenFiles,
}: {
  projectId: string;
  files: LibraryFile[];
  update?: (fn: (state: WorkspaceState) => WorkspaceState) => void;
  /**
   * The panel to show when a page with its own tabs (Review) hosts the
   * overview. Without it the overview shows its own small tab strip.
   */
  view?: OverviewView;
  initialWitness?: string;
  onView?: (view: OverviewView) => void;
  /** Lets an empty panel offer the way to add files. */
  onOpenFiles?: () => void;
}) {
  const hosted = view !== undefined;
  const [witness, setWitness] = useState<string>();
  const [query, setQuery] = useState('');
  const [own, setOwn] = useState<OverviewView>('timeline');
  const section = view ?? own;
  // The page offset belongs to one panel; another panel starts at the top.
  const [paging, setPaging] = useState({ section, offset: 0 });
  const offset = paging.section === section ? paging.offset : 0;
  const setOffset = (next: number) => setPaging({ section, offset: next });
  const [state, setState] = useState<ReviewState | 'all'>('pending');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useMemo(
    () =>
      section === 'connections' ||
      section === 'accounts' ||
      section === 'locations'
        ? undefined
        : { section, query, offset, state, refresh },
    [section, query, offset, state, refresh]
  );
  const {
    brain: original,
    status,
    page,
    loading,
    loadFailed,
  } = useCaseBrain(
    section === 'locations' ? undefined : projectId,
    request,
    refresh
  );
  const paged = !!window.ordinCaseBrain?.page;
  const available: OverviewView[] = [
    ...sections.map(([key]) => key),
    'accounts',
    'locations',
    'connections',
    ...(paged ? (['review'] as const) : []),
  ];
  const select = (key: OverviewView) => {
    if (onView) onView(key);
    else setOwn(key);
  };
  // Leaving a panel clears what belonged only to it: the person picked for
  // a comparison, and the name search Review names put in the filter.
  const previous = useRef(section);
  useEffect(() => {
    const from = previous.current;
    previous.current = section;
    if (from === section) return;
    if (from === 'review') setQuery(q => (q.startsWith('Identity ') ? '' : q));
    if (section !== 'accounts') setWitness(undefined);
  }, [section]);
  const decision = useRef(0);
  const decide = async (
    id: string,
    choice: ReviewState | 'rename',
    label = ''
  ) => {
    const operation = ++decision.current;
    setSaving(true);
    setError('');
    try {
      const saved =
        choice === 'rename'
          ? await window.ordinCaseBrain?.renamePerson?.(projectId, id, label)
          : await window.ordinCaseBrain?.review?.(projectId, id, choice);
      if (operation !== decision.current) return;
      if (!saved)
        setError(
          'This item changed while you were looking at it. Check the source and try again.'
        );
      setRefresh(n => n + 1);
    } catch {
      if (operation === decision.current)
        setError('Your decision could not be saved. Try again.');
    } finally {
      if (operation === decision.current) setSaving(false);
    }
  };
  useEffect(() => {
    decision.current++;
    setSaving(false);
    setQuery('');
    setWitness(undefined);
    setState('pending');
    setPaging({ section: 'timeline', offset: 0 });
    setError('');
  }, [projectId]);
  const brain = useMemo(
    () =>
      page ||
      section === 'connections' ||
      section === 'accounts' ||
      section === 'locations'
        ? original
        : filterOverview(original, query),
    [page, original, query, section]
  );
  const spend = matterSpendLine(useUsageSummary(projectId));
  const byId = useMemo(
    () =>
      new Map(files.filter(f => f.projectId === projectId).map(f => [f.id, f])),
    [files, projectId]
  );
  const [conflicts, misreads] = useMemo(() => {
    const real: CaseBrain['contradictions'] = [];
    const frames: CaseBrain['contradictions'] = [];
    for (const entry of brain.contradictions) {
      if (
        entry.verification === 'pending' ||
        entry.verification === 'dismissed'
      )
        continue;
      (isReadingMismatch(entry) ? frames : real).push(entry);
    }
    // Conflicts between different sources first: one account against
    // another, or a report against a recording.
    const sources = (entry: (typeof real)[number]) =>
      new Set(entry.citations.map(c => c.sourceId)).size;
    real.sort((a, b) => Math.min(sources(b), 2) - Math.min(sources(a), 2));
    return [real, frames];
  }, [brain.contradictions]);
  const counts: Record<OverviewSection, number> = page?.totals ?? {
    review: 0,
    people: brain.people.length,
    timeline: brain.timeline.length,
    facts: brain.facts.length,
    contradictions: conflicts.length,
    questions: brain.questions.length,
  };
  const empty =
    page?.empty ?? sections.every(([key]) => original[key].length === 0);
  const line = caseOverviewStatusLine(status, empty);
  const updating =
    (status?.state === 'running' || status?.state === 'queued') &&
    status.pendingFiles > 0;
  const cite = (citations: CaseBrainCitation[], label?: string) => (
    <Citations citations={citations} files={byId} label={label} />
  );
  const copy = overviewViews[section];
  const filterable =
    section !== 'accounts' &&
    (!empty || !!query || loading || section === 'locations');
  const filter = filterable && (
    <label className="ov-filter">
      <SearchIcon aria-hidden="true" />
      <input
        type="search"
        aria-label="Filter case overview"
        placeholder="Find a name, date, file or quote"
        value={query}
        onChange={event => {
          setQuery(event.target.value);
          setOffset(0);
        }}
      />
    </label>
  );
  const emptyPanel = (key: SectionKey) =>
    query.trim() ? (
      <p className="os-brain-empty">No matches in this section.</p>
    ) : (
      <EmptyState icon={emptyIcons[key]} title={emptyWords[key].title}>
        <p>
          {emptyWords[key].body} {empty ? line : ''}
        </p>
        {empty && onOpenFiles && (
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            onClick={onOpenFiles}
          >
            Go to Files
          </button>
        )}
      </EmptyState>
    );
  const tabOptions: SegOption<OverviewView>[] = available.map(key => ({
    value: key,
    label: overviewViews[key].label,
    count:
      key === 'connections' || key === 'accounts' || key === 'locations'
        ? undefined
        : counts[key],
  }));
  return (
    <section
      className="ov"
      data-hosted={hosted || undefined}
      aria-labelledby={hosted ? undefined : 'os-brain-title'}
      aria-label={hosted ? copy.title : undefined}
    >
      {hosted ? (
        <header className="ov-head">
          <div className="ov-head-text">
            <h2 className="ok-h2">{copy.title}</h2>
            <p className="ov-lede">{copy.lede}</p>
          </div>
          {filter}
        </header>
      ) : (
        <>
          <header className="ov-head" data-compact>
            <div className="ov-head-text">
              <h2 id="os-brain-title" className="ok-h2">
                Case overview
              </h2>
              <p
                className="ov-lede"
                data-updating={updating || undefined}
                aria-live="polite"
              >
                {updating && <span className="o-spinner" aria-hidden="true" />}
                {section === 'locations' ? 'Places from the case files.' : line}
              </p>
              {status?.comparison && (
                <p className="ov-quiet">
                  {status.comparison.checked}{' '}
                  {status.comparison.checked === 1
                    ? 'comparison'
                    : 'comparisons'}{' '}
                  checked · {status.comparison.pending} pending
                </p>
              )}
              {spend && (
                <details className="ov-spend" key={projectId}>
                  <summary>Usage for this case</summary>
                  {spend}
                </details>
              )}
            </div>
            {filter}
          </header>
          <SegTabs
            label="Case overview sections"
            options={tabOptions}
            value={section}
            onChange={select}
            size="sm"
            idPrefix="os-brain"
            className="ov-tabs"
          />
        </>
      )}
      <div
        className="ov-panel"
        role={hosted ? undefined : 'tabpanel'}
        id={hosted ? undefined : 'os-brain-panel'}
        aria-labelledby={hosted ? undefined : 'os-brain-tab-' + section}
      >
        {hosted && section === 'contradictions' && status?.comparison && (
          <p className="ov-quiet">
            {status.comparison.checked}{' '}
            {status.comparison.checked === 1 ? 'comparison' : 'comparisons'}{' '}
            checked · {status.comparison.pending} pending
          </p>
        )}
        {error && (
          <p role="alert" className="ok-note" data-tone="warning">
            {error}
          </p>
        )}
        {section === 'review' && (
          <SegTabs
            label="Show"
            options={reviewFilters}
            value={state}
            onChange={value => {
              setState(value);
              setOffset(0);
            }}
            size="sm"
            idPrefix="ov-review"
            className="ov-subtabs"
          />
        )}
        {section === 'locations' ? (
          <LocationView
            key={projectId}
            projectId={projectId}
            files={files}
            query={query}
          />
        ) : loadFailed ? (
          <p role="alert" className="ok-note" data-tone="warning">
            <span>
              <strong>What Ordin found could not be opened.</strong>
              Your files are safe. Try again.
            </span>
            <button
              className="o-btn"
              type="button"
              onClick={() => setRefresh(n => n + 1)}
            >
              Try again
            </button>
          </p>
        ) : loading ? (
          <p className="os-brain-empty" role="status">
            <span className="o-spinner" aria-hidden="true" /> Opening what Ordin
            found…
          </p>
        ) : section === 'accounts' ? (
          <WitnessComparison
            key={projectId}
            brain={original}
            files={files}
            query={query}
            cite={cite}
            update={update}
            initialId={witness ?? initialWitness}
            reviewNames={
              paged
                ? name => {
                    setQuery('Identity ' + name);
                    setState('all');
                    select('review');
                  }
                : undefined
            }
          />
        ) : section === 'connections' ? (
          <Connections
            key={projectId}
            brain={original}
            files={byId}
            query={query}
            search={setQuery}
          />
        ) : section === 'review' ? (
          page?.review.length ? (
            <ul className="ov-list">
              {page.review.map(item => (
                <li key={item.id} className="ov-item" data-state={item.state}>
                  <div className="ov-item-top">
                    <p className="ov-tag">
                      {reviewWords[item.category] ?? item.category}
                    </p>
                    {item.state === 'pending' ? (
                      <Status tone="warning">
                        {reviewStateWords[item.state]}
                      </Status>
                    ) : (
                      <Status
                        tone={item.state === 'deferred' ? 'info' : 'success'}
                      >
                        {reviewStateWords[item.state]}
                      </Status>
                    )}
                  </div>
                  <p className="ov-text">{reviewText(item.text)}</p>
                  {cite(item.citations)}
                  <div className="ov-actions">
                    {item.state === 'pending' ? (
                      <>
                        {item.identities && (
                          <button
                            className="o-btn"
                            type="button"
                            disabled={saving}
                            onClick={() => void decide(item.id, 'joined')}
                          >
                            Same person: join them
                          </button>
                        )}
                        <button
                          className="o-btn"
                          type="button"
                          disabled={saving}
                          onClick={() => void decide(item.id, 'resolved')}
                        >
                          {item.identities
                            ? 'Keep them separate'
                            : 'I checked this'}
                        </button>
                        <button
                          className="o-btn"
                          data-variant="ghost"
                          type="button"
                          disabled={saving}
                          onClick={() => void decide(item.id, 'deferred')}
                        >
                          Decide later
                        </button>
                      </>
                    ) : (
                      <button
                        className="o-btn"
                        type="button"
                        disabled={saving}
                        onClick={() => void decide(item.id, 'pending')}
                      >
                        Undo
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : state === 'pending' && !query.trim() ? (
            <EmptyState icon={<RsIcon.Check />} title="Nothing to double-check">
              <p>
                When Ordin is unsure about a page, a name or a quote, it lists
                it here for you to look at.
              </p>
            </EmptyState>
          ) : (
            <p className="os-brain-empty">Nothing in this list.</p>
          )
        ) : query.trim() && !brain[section].length ? (
          <p className="os-brain-empty">No matches in this section.</p>
        ) : section === 'contradictions' ? (
          <>
            {conflicts.length === 0 ? (
              emptyPanel('contradictions')
            ) : (
              <>
                {!hosted && (
                  <p className="ov-quiet">
                    These are possible conflicts. Check both accounts and their
                    timing.
                  </p>
                )}
                <ul className="ov-conflicts">
                  {conflicts.map(entry => (
                    <Conflict key={entry.id} entry={entry} cite={cite} />
                  ))}
                </ul>
              </>
            )}
            {misreads.length > 0 && (
              <details className="ok-more ov-misreads">
                <summary>
                  <span>Differences to verify</span>
                  <small data-tnum>{misreads.length}</small>
                </summary>
                <div className="ok-more-body">
                  <p className="ov-quiet">
                    These may not be real conflicts. They can come from two
                    different moments, two camera angles, the same material
                    repeated, or a reading mistake. Open both sources and check
                    before you draw a conclusion.
                  </p>
                  <ul className="ov-conflicts">
                    {misreads.map(entry => (
                      <Conflict key={entry.id} entry={entry} cite={cite} />
                    ))}
                  </ul>
                </div>
              </details>
            )}
          </>
        ) : counts[section] === 0 ? (
          emptyPanel(section)
        ) : section === 'people' ? (
          <ul className="ov-people">
            {orderedPeople(brain.people).map(person => {
              const aliases = distinctAliases(
                person.name,
                person.aliases
              ).filter(
                alias =>
                  !/\b(?:pro\s*se|defendant|inmate|indigent|witness)\b|#|\d{5}/i.test(
                    alias
                  ) &&
                  (alias === person.originalName ||
                    person.citations.some(c =>
                      c.quote.toLowerCase().includes(alias.toLowerCase())
                    ))
              );
              return (
                <li key={person.id} className="ov-person">
                  <div className="ov-person-head">
                    <span className="ov-person-mark" aria-hidden="true">
                      {initials(person.name)}
                    </span>
                    <div>
                      <strong>{person.name}</strong>
                      <span className="ov-role">
                        {caseBrainRoleLabel[person.role] ?? 'Other'}
                      </span>
                    </div>
                  </div>
                  <div className="ov-person-evidence">
                    {person.note && <p className="ov-text">{person.note}</p>}
                    {aliases.length > 0 && (
                      <p className="ov-quiet">
                        Also called {aliases.join(', ')}
                      </p>
                    )}
                    {cite(person.citations.slice(0, 3))}
                    {person.citations.length > 3 && (
                      <details>
                        <summary>
                          {person.citations.length - 3} more citations
                        </summary>
                        {cite(person.citations.slice(3), 'More citations')}
                      </details>
                    )}
                    {!!person.possibleMentions?.length && (
                      <details>
                        <summary>
                          Possible transcript mentions (
                          {person.possibleMentions.length})
                        </summary>
                        {cite(person.possibleMentions)}
                      </details>
                    )}
                  </div>
                  <div className="ov-person-actions">
                    {window.ordinCaseBrain?.renamePerson && (
                      <details>
                        <summary>Edit profile</summary>
                        <form
                          key={person.name}
                          onSubmit={event => {
                            event.preventDefault();
                            decide(
                              person.id,
                              'rename',
                              String(
                                new FormData(event.currentTarget).get(
                                  'label'
                                ) ?? ''
                              )
                            ).catch(() =>
                              setError('The name could not be saved.')
                            );
                          }}
                        >
                          <label>
                            Display name{' '}
                            <input
                              name="label"
                              maxLength={150}
                              defaultValue={person.name}
                            />
                          </label>
                          <button
                            className="o-btn"
                            disabled={saving}
                            type="submit"
                          >
                            Save name
                          </button>
                          {person.originalName && (
                            <button
                              className="o-btn"
                              type="button"
                              disabled={saving}
                              onClick={() => void decide(person.id, 'rename')}
                            >
                              Restore name
                            </button>
                          )}
                        </form>
                        {person.joinedSources?.map(link => (
                          <button
                            key={link.id}
                            className="o-btn"
                            type="button"
                            disabled={saving}
                            onClick={() => void decide(link.id, 'resolved')}
                          >
                            Separate {link.source}
                          </button>
                        ))}
                      </details>
                    )}
                    <button
                      className="o-btn ov-person-action"
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setWitness(person.id);
                        select('accounts');
                      }}
                    >
                      <RsIcon.Compare />
                      Compare what they said
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : section === 'timeline' ? (
          <Timeline events={brain.timeline} cite={cite} />
        ) : (
          <ul className="ov-list">
            {brain[section].map(entry => (
              <li key={entry.id} className="ov-item">
                {'basis' in entry && entry.basis && basisWords[entry.basis] && (
                  <p className="ov-tag">{basisWords[entry.basis]}</p>
                )}
                {'kind' in entry && entry.kind && (
                  <p className="ov-tag">
                    {leadWords[entry.kind] ?? entry.kind}
                  </p>
                )}
                <p className="ov-text">{entry.text}</p>
                {'link' in entry && entry.link && (
                  <p className="ov-quiet">
                    {entry.link.subject} → {entry.link.relation} →{' '}
                    {entry.link.object}
                  </p>
                )}
                {'limitation' in entry && entry.limitation && (
                  <p className="ov-quiet">
                    <strong>Why it is still open:</strong> {entry.limitation}
                  </p>
                )}
                {cite(entry.citations)}
                {'counter' in entry && entry.counter?.length ? (
                  <div className="ov-also">
                    <p className="ov-side-label">
                      Evidence that points the other way
                    </p>
                    {cite(entry.counter, 'Sources that point the other way')}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {page && page.matched > page.size && section !== 'locations' && (
          <div className="ov-pager" role="group" aria-label="Overview pages">
            <button
              type="button"
              className="o-btn"
              disabled={!page.offset}
              onClick={() => setOffset(Math.max(0, page.offset - page.size))}
            >
              Previous
            </button>
            <span aria-live="polite" data-tnum>
              {page.offset + 1}–
              {Math.min(page.offset + page.size, page.matched)} of{' '}
              {page.matched}
            </span>
            <button
              type="button"
              className="o-btn"
              disabled={page.offset + page.size >= page.matched}
              onClick={() => setOffset(page.offset + page.size)}
            >
              Next
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
