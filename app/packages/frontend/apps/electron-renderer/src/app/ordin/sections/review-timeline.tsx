import './review-timeline.css';

import type { ReviewFocus, ReviewRow } from '@affine/electron/ordin-case-brain';
import { ArrowRightSmallIcon, SearchIcon } from '@blocksuite/icons/rc';
import { useEffect, useId, useState } from 'react';

import { SegTabs, Status } from '../ui/kit';
import type {
  LibraryFile,
  Project,
  SectionPageProps,
} from '../workspace-state';
import { ReviewSources, useReviewData } from './review-data';
import { SaveReview } from './save-review';

type Context = {
  project: Project;
  files: LibraryFile[];
  update: SectionPageProps['update'];
};
type Props = Context & {
  go: (tab: string) => void;
  onCompare: (id: string) => void;
};
const levels = [
  { value: 'overview', label: 'Overview' },
  { value: 'detailed', label: 'Detailed' },
  { value: 'complete', label: 'Complete' },
] as const;
const clocks = {
  report: 'Report time',
  publication: 'Publication time',
  receipt: 'Time received',
  recording: 'Recording position',
  spoken: 'Time as spoken',
  unknown: '',
  event: '',
};

// Don't initialize a source viewer and a file lookup for every closed row.
function TimelineSources({
  files,
  citations,
  comparison,
}: {
  files: LibraryFile[];
  citations: ReviewRow['citations'];
  comparison?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        {comparison
          ? 'Compare accounts citing this passage'
          : citations.length === 1
            ? 'View source'
            : 'View sources (' + citations.length + ')'}
      </summary>
      {open && (
        <>
          {comparison && <p>{comparison}</p>}
          <ReviewSources files={files} citations={citations} />
        </>
      )}
    </details>
  );
}

function Observation({
  row,
  project,
  files,
  update,
}: Context & { row: ReviewRow }) {
  const event = row.event;
  if (!event) return null;
  const time = [
    event.when,
    event.until && '– ' + event.until,
    event.zone,
    event.offset,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="ort-event">
      <div className="ort-meta" data-tnum>
        {[
          time,
          event.clock && clocks[event.clock],
          event.disputed && 'Time disputed',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <p>{event.text}</p>
      {row.conflicts?.map(conflict => (
        <TimelineSources
          key={conflict.id}
          comparison={conflict.text}
          files={files}
          citations={conflict.citations}
        />
      ))}
      <div className="ort-tools">
        <TimelineSources files={files} citations={event.citations} />
        <SaveReview
          project={project}
          update={update}
          citations={event.citations}
          text={time + ' — ' + event.text}
        />
      </div>
    </div>
  );
}

function TimelinePage({
  context,
  focus,
}: {
  context: Context;
  focus: ReviewFocus;
}) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string>();
  const individual = !!focus.id || focus.mode === 'complete';
  const size = individual ? 8 : 16;
  const { loading, error, result } = useReviewData(context.project.id, {
    ...focus,
    offset,
    size,
  });
  const total = result?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total) {
      setOffset(0);
      setOpen(undefined);
    }
  }, [offset, total]);
  if (error) return <p role="alert">{error}</p>;
  if (loading || !result) return <Status busy>Opening timeline…</Status>;
  if (!result.total)
    return (
      <p className="ort-meta">
        {focus.query || focus.filter !== 'all'
          ? 'No matching events. Try another date, source or filter.'
          : 'No timeline events to show yet.'}
      </p>
    );
  const move = (delta: number) => {
    setOpen(undefined);
    setOffset(offset + delta);
  };
  return (
    <>
      {result.total > size && (
        <div className="ort-paging">
          <span aria-live="polite" data-tnum>
            {offset + 1}–{offset + result.rows.length} of {result.total}{' '}
            {individual ? 'observations' : 'groups'}
          </span>
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            data-variant="ghost"
            disabled={!offset}
            onClick={() => move(-size)}
          >
            Previous
          </button>
          <form
            key={offset}
            onSubmit={event => {
              event.preventDefault();
              const target = Number(
                new FormData(event.currentTarget).get('page')
              );
              if (
                Number.isInteger(target) &&
                target > 0 &&
                target <= Math.ceil(result.total / size)
              )
                move((target - 1) * size - offset);
            }}
          >
            <label>
              Page{' '}
              <input
                type="number"
                name="page"
                aria-label={individual ? 'Observation page' : 'Timeline page'}
                min={1}
                max={Math.ceil(result.total / size)}
                defaultValue={1 + offset / size}
                required
              />
            </label>
            <button
              type="submit"
              className="o-btn"
              data-size="sm"
              data-variant="ghost"
            >
              Go
            </button>
          </form>
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            data-variant="ghost"
            disabled={offset + size >= result.total}
            onClick={() => move(size)}
          >
            Next
          </button>
        </div>
      )}
      <ol className={individual ? 'ort-observations' : 'ort-groups'}>
        {result.rows.map(row => (
          <li key={row.id}>
            {individual ? (
              <Observation {...context} row={row} />
            ) : (
              <>
                <button
                  type="button"
                  className="ort-row"
                  aria-expanded={row.id === open}
                  onClick={() => setOpen(open === row.id ? undefined : row.id)}
                >
                  <span className="ort-date" data-tnum>
                    {row.label}
                  </span>
                  <span className="ort-title">
                    <strong>{row.title}</strong>
                    {row.detail && row.detail !== row.title && (
                      <span className="ort-meta"> · {row.detail}</span>
                    )}
                    <span className="ort-excerpt">{row.text}</span>
                  </span>
                  <span className="ort-meta">
                    {row.tags?.length ? row.tags.join(' · ') + ' · ' : ''}
                    {row.count}{' '}
                    {row.count === 1 ? 'observation' : 'observations'}
                  </span>
                  <ArrowRightSmallIcon aria-hidden="true" />
                </button>
                {row.id === open && (
                  <div className="ort-expand">
                    <TimelinePage
                      context={context}
                      focus={{ ...focus, id: row.id }}
                    />
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

export function ReviewTimeline({ project, files, update }: Props) {
  const [mode, setMode] = useState<string>('overview');
  const [filter, setFilter] = useState('all');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const id = useId();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 180);
    return () => clearTimeout(timer);
  }, [input]);
  const focus: ReviewFocus = { view: 'timeline', mode, filter, query };
  return (
    <section className="ort" aria-label="Timeline">
      <div className="ort-bar">
        <SegTabs
          label="Timeline detail"
          size="sm"
          options={levels}
          value={mode}
          onChange={setMode}
          idPrefix={id}
        />
        <select
          className="o-btn"
          value={filter}
          onChange={e => setFilter(e.target.value)}
          aria-label="Timeline category"
        >
          <option value="all">All events</option>
          <option value="incident">Incident and other events</option>
          <option value="recording">Recordings</option>
          <option value="procedure">Reports and procedure</option>
        </select>
        <label className="ov-filter">
          <SearchIcon aria-hidden="true" />
          <input
            type="search"
            value={input}
            aria-label="Search timeline"
            placeholder="Find a date, file or quote"
            onChange={e => setInput(e.target.value)}
          />
        </label>
      </div>
      <div
        id={id + '-panel'}
        role="tabpanel"
        aria-labelledby={id + '-tab-' + mode}
      >
        <p className="ort-meta">
          {mode === 'overview'
            ? 'Events by day and topic, recordings by file and reports or court activity by month. Expand a group to see its sources.'
            : mode === 'detailed'
              ? 'Individual events, with recording positions grouped by minute. Expand to read the observations.'
              : 'Every matching observation. Recording positions are relative to the file.'}
        </p>
        <TimelinePage
          key={JSON.stringify([project.id, focus])}
          context={{ project, files, update }}
          focus={focus}
        />
      </div>
    </section>
  );
}
