import {
  ArrowRightSmallIcon,
  EditIcon,
  PlusIcon,
  TableIcon,
} from '@blocksuite/icons/rc';
import { useState } from 'react';

import { EmptyState } from '../ui/kit';
import type { SectionPageProps } from '../workspace-state';
import { dateLabel, NameField, PageHeader, SearchField } from './common';
import { FilePager, usePagedItems } from './file-browser';
import { plural } from './matter-format';
import { TabularGrid } from './tabular-grid';

/**
 * Compare documents: tables where each row is a file and each column is a
 * question asked of every file. This page lists a case's tables and opens one.
 */
export function Reviews({ state, update, navigate, route }: SectionPageProps) {
  const [editing, setEditing] = useState(false);
  const [search, setSearch] = useState('');
  const projectId = route.projectId;
  const project = state.projects.find(p => p.id === projectId);
  const reviews = state.reviews.filter(item => item.projectId === projectId);
  const review = reviews.find(item => item.id === route.id);
  const matching = reviews
    .filter(r =>
      r.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const paging = usePagedItems(matching);
  // Inside a case this page is reached from Review, so that is the way back.
  const home = project
    ? [
        {
          label: 'Review',
          onClick: () =>
            navigate({
              section: 'projects',
              id: 'review',
              projectId: project.id,
              tab: 'more',
            }),
        },
      ]
    : [];
  if (route.id)
    return (
      <>
        <PageHeader
          crumbs={[
            {
              label: 'All tables',
              onClick: () => navigate({ section: 'tabular', projectId }),
            },
          ]}
          title={review?.name ?? 'This table is not available'}
          action={
            review && (
              <button
                type="button"
                className="o-btn"
                onClick={() => setEditing(true)}
              >
                <EditIcon aria-hidden="true" />
                Rename
              </button>
            )
          }
        />
        {review && (
          <>
            {editing && (
              <NameField
                label="Table name"
                initial={review.name}
                confirm="Save name"
                onCancel={() => setEditing(false)}
                onSave={name => {
                  update(s => ({
                    ...s,
                    reviews: s.reviews.map(r =>
                      r.id === review.id
                        ? { ...r, name, updatedAt: Date.now() }
                        : r
                    ),
                  }));
                  setEditing(false);
                }}
              />
            )}
            <TabularGrid
              key={review.id + '/' + review.projectId}
              review={review}
              state={state}
              update={update}
              navigate={navigate}
            />
          </>
        )}
      </>
    );
  return (
    <>
      <PageHeader
        crumbs={home}
        title="Compare documents"
        description="A table puts several files side by side. Each row is a file and each column is a question you ask of every file, such as “Who wrote this?” or “What time does it give?”. Ordin fills in the answers and shows the page each one comes from."
        action={
          reviews.length > 0 &&
          !editing && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={() => setEditing(true)}
            >
              <PlusIcon aria-hidden="true" />
              New table
            </button>
          )
        }
      />
      {editing && (
        <NameField
          label="Table name"
          confirm="Create table"
          onCancel={() => setEditing(false)}
          onSave={name => {
            const item = {
              id: crypto.randomUUID(),
              name,
              projectId,
              updatedAt: Date.now(),
            };
            update(s => ({ ...s, reviews: [item, ...s.reviews] }));
            setEditing(false);
            navigate({ section: 'tabular', projectId, id: item.id });
          }}
        />
      )}
      {(reviews.length > 0 || (!projectId && state.projects.length > 0)) && (
        <div className="ordin-review-tools">
          {reviews.length > 0 && (
            <SearchField
              label="Find a table"
              value={search}
              onChange={s => {
                setSearch(s);
                paging.setPage(0);
              }}
            />
          )}
          {!projectId && !!state.projects.length && (
            <label className="ordin-source-destination">
              Show tables for
              <select
                className="ordin-field"
                value=""
                onChange={e =>
                  navigate({
                    section: 'tabular',
                    projectId: e.currentTarget.value || undefined,
                  })
                }
              >
                <option value="">Tables not in a case</option>
                {state.projects.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {reviews.length ? (
        <>
          <ul className="ok-list ordin-tables">
            {paging.visible.map(item => (
              <li key={item.id}>
                <button
                  type="button"
                  className="ok-row"
                  onClick={() =>
                    navigate({
                      section: 'tabular',
                      id: item.id,
                      projectId: item.projectId,
                    })
                  }
                >
                  <span className="ok-row-icon" aria-hidden="true">
                    <TableIcon />
                  </span>
                  <span className="ok-row-text">
                    <span className="ok-row-name">{item.name}</span>
                    <span className="ok-row-detail">
                      {plural(item.rows?.length ?? 0, 'file')} ·{' '}
                      {plural(item.columns?.length ?? 0, 'question')} · changed{' '}
                      {dateLabel(item.updatedAt)}
                    </span>
                  </span>
                  <span className="ok-row-end">
                    Open
                    <ArrowRightSmallIcon aria-hidden="true" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {!matching.length && (
            <p className="ordin-list-notice" role="status">
              No table has that name.
            </p>
          )}
          <FilePager
            total={matching.length}
            page={paging.page}
            setPage={paging.setPage}
            label="Review list"
          />
        </>
      ) : (
        !editing && (
          <EmptyState icon={<TableIcon />} title="No tables yet">
            <p>
              Start a table, add the files you want to compare, then type a
              question. You get one answer per file, side by side.
            </p>
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={() => setEditing(true)}
            >
              <PlusIcon aria-hidden="true" />
              New table
            </button>
          </EmptyState>
        )
      )}
    </>
  );
}
