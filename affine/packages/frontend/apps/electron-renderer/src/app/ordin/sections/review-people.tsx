import './review-people.css';

import {
  caseBrainRoleLabel,
  caseBrainRoles,
  type ReviewRow,
} from '@affine/electron/ordin-case-brain';
import { useRef, useState } from 'react';

import { Citations } from '../case-overview';
import { Status } from '../ui/kit';
import type {
  LibraryFile,
  Project,
  SectionPageProps,
} from '../workspace-state';
import { ReviewSources, useReviewData } from './review-data';
import { RsIcon } from './review-suite-ui';
import { SaveReview } from './save-review';

type Props = {
  project: Project;
  files: LibraryFile[];
  update: SectionPageProps['update'];
  go: (tab: string) => void;
  onCompare: (id: string) => void;
};

function Pages({
  total,
  size,
  offset,
  change,
  topic,
}: {
  total: number;
  size: number;
  offset: number;
  change: (next: number) => void;
  topic: string;
}) {
  if (total <= size && !offset) return null;
  return (
    <nav className="orp-pages" aria-label={topic}>
      <button
        type="button"
        className="o-btn"
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - size))}
      >
        Previous
      </button>
      <span>
        {offset >= total
          ? 'End'
          : offset + 1 + '–' + Math.min(offset + size, total)}{' '}
        of {total}
      </span>
      <button
        type="button"
        className="o-btn"
        disabled={offset + size >= total}
        onClick={() => change(offset + size)}
      >
        Next
      </button>
    </nav>
  );
}

function Profile({
  entry,
  project,
  files,
  update,
  onCompare,
  refresh,
}: Props & {
  entry: ReviewRow;
  refresh: () => void;
}) {
  const [mode, setMode] = useState('');
  const [offset, setOffset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const person = entry.person;
  const active = mode && entry.tags?.includes(mode) ? mode : entry.tags?.[0];
  const size = 5;
  const { result, error, loading } = useReviewData(project.id, {
    view: 'people',
    id: entry.id,
    mode: active,
    size,
    offset,
  });
  if (!person) return null;
  const save = async (id: string, name?: string) => {
    setSaving(true);
    setFailure('');
    try {
      const bridge = window.ordinCaseBrain;
      const success =
        name === undefined
          ? await bridge?.review?.(project.id, id, 'resolved')
          : await bridge?.renamePerson?.(project.id, id, name);
      if (!success) setFailure('The profile changed. Reopen it and try again.');
      else refresh();
    } catch {
      setFailure('The change could not be saved. Please try again.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className="orp-header">
        <div>
          <span className="orp-role">{entry.label}</span>
          <h2 className="ok-h2">{entry.title}</h2>
        </div>
        <button
          className="o-btn"
          type="button"
          onClick={() => onCompare(entry.id)}
        >
          <RsIcon.Compare /> Compare what they said
        </button>
      </div>
      {entry.text && <p className="orp-note">{entry.text}</p>}
      <div className="orp-profile-actions">
        <Citations
          citations={entry.citations}
          files={
            new Map(
              files.filter(f => f.projectId === project.id).map(f => [f.id, f])
            )
          }
          label="Profile source"
        />
        {!!person.aliases.length && (
          <details>
            <summary>Other names</summary>
            <p>{person.aliases.join(' · ')}</p>
          </details>
        )}
        {window.ordinCaseBrain?.renamePerson && (
          <details>
            <summary>Edit profile</summary>
            <form
              key={entry.title}
              onSubmit={event => {
                event.preventDefault();
                save(
                  entry.id,
                  String(new FormData(event.currentTarget).get('label') ?? '')
                ).catch(() =>
                  setFailure('The change could not be saved. Please try again.')
                );
              }}
            >
              <label>
                Display name{' '}
                <input
                  className="ordin-field"
                  name="label"
                  defaultValue={entry.title}
                  maxLength={150}
                  required
                />
              </label>
              <button type="submit" className="o-btn" disabled={saving}>
                Save name
              </button>
              {person.originalName && (
                <button
                  type="button"
                  className="o-btn"
                  disabled={saving}
                  onClick={() => void save(entry.id, '')}
                >
                  Restore name
                </button>
              )}
            </form>
            {person.joinedSources?.map(link => (
              <button
                type="button"
                key={link.id}
                className="o-btn"
                disabled={saving}
                onClick={() => void save(link.id)}
              >
                Separate {link.source}
              </button>
            ))}
          </details>
        )}
      </div>
      {failure && <p role="alert">{failure}</p>}
      <div className="orp-kinds" role="group" aria-label="Profile sections">
        {entry.tags?.map(kind => (
          <button
            key={kind}
            type="button"
            aria-pressed={kind === active}
            onClick={() => {
              setMode(kind);
              setOffset(0);
            }}
          >
            {kind}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && <Status busy>Opening passages…</Status>}
      {result && (
        <>
          {active === 'Accounts' && (
            <p>
              Summaries linked to this person. Excerpts may include another
              speaker’s words.
            </p>
          )}
          {active === 'Possible matches' && (
            <p>These passages may refer to someone with a similar name.</p>
          )}
          {active === 'Differences' && (
            <p>
              These accounts mention {entry.title}. The differences may involve
              several people.
            </p>
          )}
          <Pages
            topic="Profile pages"
            size={size}
            offset={offset}
            total={result.total}
            change={setOffset}
          />
          {result.rows.map(row => (
            <div className="orp-passage" key={row.id}>
              <div className="orp-header">
                <span className="orp-role">{row.title || row.label}</span>
                <SaveReview
                  project={project}
                  update={update}
                  text={row.text}
                  citations={row.citations}
                />
              </div>
              {row.text !== row.citations[0]?.quote && <p>{row.text}</p>}
              <ReviewSources citations={row.citations} files={files} />
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function ReviewPeople(props: Props) {
  return <Directory key={props.project.id} {...props} />;
}

function Namesakes({
  entry,
  refresh,
  ...props
}: Props & { entry: ReviewRow; refresh: () => void }) {
  const [offset, setOffset] = useState(0);
  const { result, error, loading } = useReviewData(props.project.id, {
    view: 'people',
    id: entry.id,
    mode: 'Profiles',
    offset,
    size: 1,
  });
  const active = result?.rows[0];
  return (
    <>
      <div className="orp-namesakes">
        <span>Same name, separate profiles</span>
        {result && (
          <Pages
            total={result.total}
            size={1}
            offset={offset}
            change={setOffset}
            topic="Same-name profiles"
          />
        )}
      </div>
      {loading && <Status busy>Opening profile…</Status>}
      {error && <p role="alert">{error}</p>}
      {active && (
        <Profile key={active.id} {...props} entry={active} refresh={refresh} />
      )}
    </>
  );
}

function Directory(props: Props) {
  const [selection, setSelection] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const size = 20;
  const list = useRef<HTMLUListElement>(null);
  const { result, error, loading } = useReviewData(
    props.project.id,
    { view: 'people', mode: 'Directory', filter, query, offset, size },
    revision
  );
  const active =
    result?.rows.find(row => row.id === selection) ?? result?.rows[0];
  const Selected = active?.count === undefined ? Namesakes : Profile;
  const move = (next: number) => {
    setSelection('');
    setOffset(next);
    if (list.current) list.current.scrollTop = 0;
  };
  return (
    <div className="orp-people" data-open={!!selection && !!active}>
      <section className="orp-directory" aria-label="People in this case">
        <div className="orp-header">
          <h2 className="ok-h2">People</h2>
          <select
            className="ordin-field"
            aria-label="Filter by role"
            value={filter}
            onChange={e => {
              move(0);
              setFilter(e.target.value);
            }}
          >
            <option value="">All roles</option>
            {caseBrainRoles.map(role => (
              <option key={role} value={role}>
                {caseBrainRoleLabel[role]}
              </option>
            ))}
          </select>
        </div>
        <input
          className="ordin-field"
          aria-label="Find people"
          type="search"
          value={query}
          placeholder="Find a name, alias or role"
          onChange={e => {
            move(0);
            setQuery(e.target.value);
          }}
        />
        {error && <p role="alert">{error}</p>}
        {loading && <Status busy>Opening people…</Status>}
        {result && (
          <>
            <Pages
              total={result.total}
              size={size}
              offset={offset}
              change={move}
              topic="People pages"
            />
            {!active && (
              <p>
                {query || filter
                  ? 'No matches in this view.'
                  : offset
                    ? 'Return to an earlier page.'
                    : 'No people yet.'}
              </p>
            )}
            <ul className="ok-list" ref={list}>
              {result.rows.map(entry => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className="ok-row"
                    aria-current={active?.id === entry.id}
                    onClick={() => setSelection(entry.id)}
                  >
                    <span className="ok-row-text">
                      <span className="ok-row-name">{entry.title}</span>
                      <span className="ok-row-detail">
                        {entry.label}
                        {entry.detail ? ' · ' + entry.detail : ''}
                      </span>
                    </span>
                    <span className="ok-row-end">
                      {entry.count !== undefined &&
                        entry.count +
                          ' ' +
                          (entry.count === 1 ? 'passage' : 'passages')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {active && (
        <section className="orp-profile" aria-label="Person profile">
          <button
            type="button"
            className="ok-link orp-return"
            onClick={() => setSelection('')}
          >
            Back to people
          </button>
          <Selected
            key={active.id}
            {...props}
            entry={active}
            refresh={() => setRevision(v => v + 1)}
          />
        </section>
      )}
    </div>
  );
}
