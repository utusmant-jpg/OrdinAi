import type { ReviewRow } from '@affine/electron/ordin-case-brain';
import { ArrowRightSmallIcon } from '@blocksuite/icons/rc';
import { useEffect, useRef, useState } from 'react';

import { Status } from '../ui/kit';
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
  query?: string;
  all?: boolean;
};
const filters = [
  ['', 'Everything'],
  ['timeline', 'Timeline'],
  ['facts', 'Facts'],
  ['people', 'People'],
  ['contradictions', 'Comparisons'],
  ['questions', 'Questions'],
  ['review', 'Source notes'],
];
function Detail({ row, project, files, update }: Context & { row: ReviewRow }) {
  return (
    <>
      <span className="ob-label">{row.label}</span>
      <h2>{row.title}</h2>
      <p>{row.text}</p>
      {row.detail && <p className="ob-detail">{row.detail}</p>}
      {row.tags?.length ? (
        <p className="ob-detail">{row.tags.join(' · ')}</p>
      ) : null}
      <SaveReview
        project={project}
        update={update}
        text={row.text}
        citations={row.citations}
      />
      {row.citations.length > 0 && (
        <>
          <h3>Source passages</h3>
          <ReviewSources citations={row.citations} files={files} />
        </>
      )}
      {!!row.related?.length && (
        <details className="ob-fold">
          <summary>Related passages ({row.related.length})</summary>
          <ReviewSources files={files} citations={row.related} />
        </details>
      )}
    </>
  );
}

export function ReviewBrief({
  go,
  query = '',
  all = false,
  ...context
}: Props) {
  const [selected, select] = useState('');
  const [filter, setFilter] = useState('');
  const [changes, setChanges] = useState(false);
  const size = 20;
  const [page, setPage] = useState({ query, offset: 0 });
  const offset = query === page.query ? page.offset : 0;
  const { loading, result, error } = useReviewData(context.project.id, {
    view: all ? 'all' : 'brief',
    mode: changes ? 'changes' : undefined,
    id: all && filter === 'questions' && selected ? selected : undefined,
    query,
    filter,
    offset,
    size,
  });
  const [revealed, setRevealed] = useState(false);
  const detail = useRef<HTMLElement>(null);
  const showChanges = changes && !!result?.changeCount;
  const rows = showChanges ? result?.changes : result?.rows;
  const total = (showChanges ? result?.changeCount : result?.total) ?? 0;
  const row = rows?.find(r => r.id === selected) ?? rows?.[0];
  useEffect(() => {
    if (result && offset >= total && offset) setPage({ query, offset: 0 });
  }, [result, total, offset, query]);
  function turn(offset: number) {
    setPage({ query, offset });
    select('');
    setRevealed(false);
  }
  return (
    <div className="ob-review">
      {all && (
        <div className="ob-actions">
          <select
            className="o-input"
            aria-label="Filter entries"
            value={filter}
            onChange={e => {
              setFilter(e.target.value);
              turn(0);
            }}
          >
            {filters.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <span role="status">
            {loading
              ? 'Searching…'
              : total.toLocaleString() + (total === 1 ? ' entry' : ' entries')}
          </span>
          {!query && (
            <button
              type="button"
              className="ok-link"
              onClick={() => go('more')}
            >
              Review tools
            </button>
          )}
        </div>
      )}
      {error ? (
        <Status tone="info">{error}</Status>
      ) : loading ? (
        <Status busy>Opening {all ? 'entries' : 'brief'}…</Status>
      ) : (
        <>
          {!all && result?.summary && (
            <div className="ob-summary">
              <p>{result.summary}</p>
              {!!result.citations?.length && (
                <details className="ob-fold">
                  <summary>Sources for this summary</summary>
                  <ReviewSources
                    files={context.files}
                    citations={result.citations}
                  />
                </details>
              )}
            </div>
          )}
          <div className="ob-columns" data-revealed={revealed || undefined}>
            <section className="ob-topics">
              <div className="ob-actions">
                <h2>
                  {all
                    ? query
                      ? 'Search results'
                      : 'All entries'
                    : showChanges
                      ? 'What changed'
                      : 'What stands out'}
                </h2>
                {!!result?.changeCount && (
                  <button
                    type="button"
                    className="ok-link"
                    onClick={() => {
                      setChanges(!showChanges);
                      turn(0);
                    }}
                  >
                    {showChanges ? 'Back to brief' : 'What changed'}
                  </button>
                )}
              </div>
              {showChanges && (
                <p>
                  Compared with the reading before the latest files arrived.
                </p>
              )}
              {!rows?.length && (
                <p>
                  {all
                    ? 'No matching entries.'
                    : 'No topics with supporting passages yet.'}
                </p>
              )}
              {rows?.map(r => (
                <button
                  key={r.id}
                  type="button"
                  className="ob-topic"
                  aria-current={r === row}
                  onClick={() => {
                    select(r.id);
                    setRevealed(true);
                    requestAnimationFrame(() => {
                      if (
                        detail.current?.parentElement &&
                        detail.current.offsetWidth >
                          detail.current.parentElement.clientWidth * 0.85
                      )
                        detail.current.focus();
                    });
                  }}
                >
                  <span>
                    <strong>{r.title}</strong>
                    <span>{r.text}</span>
                  </span>
                  <small>
                    {new Set(r.citations.map(c => c.sourceId)).size || ''}{' '}
                    {r.citations.length
                      ? new Set(r.citations.map(c => c.sourceId)).size === 1
                        ? 'file'
                        : 'files'
                      : ''}
                    <ArrowRightSmallIcon aria-hidden="true" />
                  </small>
                </button>
              ))}
              {(all || showChanges) && total > size && (
                <div className="ob-actions ob-pager">
                  <button
                    type="button"
                    className="o-btn"
                    disabled={!offset}
                    onClick={() => turn(Math.max(0, offset - size))}
                  >
                    Previous
                  </button>
                  <span>
                    {offset + 1}–{Math.min(total, offset + size)} of {total}
                  </span>
                  <button
                    type="button"
                    className="o-btn"
                    disabled={offset + size >= total}
                    onClick={() => turn(offset + size)}
                  >
                    Next
                  </button>
                </div>
              )}
              {!all && (
                <div className="ob-actions ob-links">
                  {[
                    ['conflicts', 'Conflicts'],
                    ['facts', 'Key facts'],
                    ['questions', 'Open questions'],
                    ['all', 'All entries'],
                  ].map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className="ok-link"
                      onClick={() => go(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </section>
            {row && (
              <article
                ref={detail}
                tabIndex={-1}
                className="ob-source"
                aria-label="Selected entry"
              >
                <button
                  className="ok-link ob-return"
                  type="button"
                  onClick={() => {
                    setRevealed(false);
                    requestAnimationFrame(() =>
                      detail.current?.parentElement
                        ?.querySelector<HTMLButtonElement>(
                          '[aria-current=true]'
                        )
                        ?.focus()
                    );
                  }}
                >
                  Back to list
                </button>
                <Detail key={row.id} row={row} {...context} />
              </article>
            )}
          </div>
        </>
      )}
    </div>
  );
}
