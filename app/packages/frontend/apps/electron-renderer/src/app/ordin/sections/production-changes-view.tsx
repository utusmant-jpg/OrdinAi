import type { DiscoveryContent } from '@affine/electron/ordin-discovery';
import { useEffect, useMemo, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type {
  LibraryFile,
  Project,
  SectionPageProps,
  WorkspaceState,
} from '../workspace-state';
import { dateLabel } from './common';
import {
  changedPassages,
  deliveryHistory,
  type DeliveryRow,
  readVersion,
  receiptCounts,
  wording,
} from './production-changes';

type OpenOriginal = (file: LibraryFile, locator?: string) => void;
const kinds = {
  replacement: 'Revised',
  new: 'New',
  duplicate: 'Exact copies',
  ambiguous: 'Unmatched',
  missing: 'Missing at delivery',
} as const;

function CompareVersions({
  earlier,
  later,
  open,
}: {
  earlier: LibraryFile;
  later: LibraryFile;
  open: OpenOriginal;
}) {
  const [content, setContent] = useState<
    [DiscoveryContent, DiscoveryContent] | null
  >();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.all([readVersion(earlier), readVersion(later)]).then(
      ([first, second]) => {
        if (live) setContent(first && second ? [first, second] : null);
      },
      () => {
        if (live) setContent(null);
      }
    );
    return () => {
      live = false;
    };
  }, [earlier, later]);
  const changes = useMemo(
    () =>
      content ? changedPassages(content[0].passages, content[1].passages) : [],
    [content]
  );
  const change = changes[index];
  const words = change ? wording(change) : [];
  const status =
    content === undefined
      ? 'Comparing saved text…'
      : !content
        ? 'A version could not be opened. Check the original links in Files.'
        : content.some(c => !c.passages.length)
          ? 'One or both versions have no saved text to compare.'
          : !changes.length
            ? 'The files differ, but the available text matches.'
            : '';
  return (
    <>
      {status ? (
        <p role="status">{status}</p>
      ) : (
        <div className="ordin-delivery-bar">
          <span>
            Saved text · {index + 1} of {changes.length} differing passages
          </span>
          {changes.length > 1 && (
            <span>
              <button
                className="o-btn"
                data-size="sm"
                data-variant="ghost"
                disabled={!index}
                onClick={() => setIndex(index - 1)}
              >
                Previous
              </button>
              <button
                className="o-btn"
                data-size="sm"
                data-variant="ghost"
                disabled={index >= changes.length - 1}
                onClick={() => setIndex(index + 1)}
              >
                Next
              </button>
            </span>
          )}
        </div>
      )}
      <div className="ordin-delivery-pair">
        {[earlier, later].map((file, i) => {
          const passage = i ? change?.later : change?.earlier;
          const word = words[i];
          return (
            <button
              key={i}
              type="button"
              onClick={() => open(file, passage?.locator)}
            >
              <span>
                {i ? 'Current delivery' : 'Earlier version'}
                {!status && passage ? ' · ' + passage.locator : ''}
              </span>
              <strong>{file.name}</strong>
              {!status && (
                <div>
                  {passage && word ? (
                    <>
                      {word.prefix} <mark>{word.changed}</mark> {word.suffix}
                    </>
                  ) : (
                    'No saved passage at this location'
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </>
  );
}

function DeliveryDetail({
  row,
  open,
  navigate,
}: {
  row: DeliveryRow;
  open: OpenOriginal;
  navigate: SectionPageProps['navigate'];
}) {
  const { file, previous, links, item } = row;
  return (
    <div className="ordin-delivery-detail">
      {file && previous ? (
        <CompareVersions
          key={[previous.id, previous.updatedAt, file.id, file.updatedAt].join(
            ':'
          )}
          earlier={previous}
          later={file}
          open={open}
        />
      ) : (
        <>
          <p>Both originals must be available to compare their text.</p>
          {previous && (
            <button className="o-btn" onClick={() => open(previous)}>
              Open earlier version
            </button>
          )}
          {file && (
            <button className="o-btn" onClick={() => open(file)}>
              Open {item.name}
            </button>
          )}
        </>
      )}
      {!!links.length && (
        <>
          <h3>Still linked to the earlier version</h3>
          <div className="ordin-delivery-links">
            {links.map(({ label, route, locator }, i) => (
              <button
                key={i}
                type="button"
                disabled={!route && !previous}
                onClick={() =>
                  route ? navigate(route) : previous && open(previous, locator)
                }
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function DeliveryGroup({
  rows,
  kind,
  open,
  navigate,
}: {
  rows: DeliveryRow[];
  kind: DeliveryRow['kind'];
  open: OpenOriginal;
  navigate: SectionPageProps['navigate'];
}) {
  const [active, setActive] = useState<number | undefined>(0);
  const [limit, setLimit] = useState(20);
  const matching = rows.filter(r => r.kind === kind);
  if (!matching.length) return null;
  const revised = kind === 'replacement';
  return (
    <div className="ordin-delivery-section">
      <h3>
        {kinds[kind]} · {matching.length}
      </h3>
      <div className="ordin-delivery-list">
        {matching.slice(0, limit).map((row, i) => {
          const { file, item, previous, links } = row;
          const changedName = previous && previous.name !== item.name;
          const expanded = revised && active === i;
          return (
            <div className="ordin-delivery-entry" key={i}>
              <button
                className="ordin-delivery-line"
                type="button"
                aria-expanded={revised ? expanded : undefined}
                disabled={!file && !revised}
                onClick={() => {
                  if (revised) setActive(expanded ? undefined : i);
                  else if (file) open(file);
                }}
              >
                <strong>{item.name}</strong>
                {item.bates && <span>Bates {item.bates}</span>}
                {changedName && previous && (
                  <span>
                    {revised ? 'Previously' : 'Same as'} {previous.name}
                  </span>
                )}
                {!!links.length && (
                  <span>
                    {links.length} linked{' '}
                    {links.length === 1 ? 'item' : 'items'}
                  </span>
                )}
                <span>
                  {revised
                    ? expanded
                      ? 'Hide comparison'
                      : 'Compare versions'
                    : file
                      ? 'Open original'
                      : ''}
                </span>
              </button>
              {expanded && (
                <DeliveryDetail row={row} open={open} navigate={navigate} />
              )}
            </div>
          );
        })}
      </div>
      {matching.length > limit && (
        <button
          className="o-btn"
          data-variant="ghost"
          data-size="sm"
          onClick={() => setLimit(limit + 20)}
        >
          Show more ({matching.length - limit} remaining)
        </button>
      )}
    </div>
  );
}

export function ProductionChanges({
  project,
  state,
  navigate,
}: {
  project: Project;
  state: WorkspaceState;
  navigate: SectionPageProps['navigate'];
}) {
  const dock = useDocumentDock();
  const [selected, setSelected] = useState('');
  const history = useMemo(
    () => deliveryHistory(state, project),
    [state, project]
  );
  const delivery = history.find(d => d.batch.id === selected) ?? history[0];
  if (!delivery) return null;
  const { batch, rows } = delivery;
  const counts = receiptCounts(rows);
  const open: OpenOriginal = (file, locator) => {
    if (dock && file.sourceStatus) dock.openDocument(file, locator);
    else
      navigate({
        section: 'library',
        projectId: project.id,
        id: file.id,
        locator,
      });
  };
  return (
    <div className="ordin-delivery">
      <div className="ordin-delivery-bar">
        <strong>
          {counts.new} new · {counts.replacement} revised · {counts.duplicate}{' '}
          exact {counts.duplicate === 1 ? 'copy' : 'copies'}
        </strong>
        <select
          aria-label="Delivery to compare"
          value={batch.id}
          onChange={e => setSelected(e.currentTarget.value)}
        >
          {history.map(({ batch }, index) => (
            <option key={batch.id} value={batch.id}>
              {index === 0 ? 'Latest · ' : ''}
              {batch.name} · {dateLabel(batch.receivedAt)}
            </option>
          ))}
        </select>
      </div>
      {(Object.keys(kinds) as DeliveryRow['kind'][]).map(kind => (
        <DeliveryGroup
          key={batch.id + kind}
          {...{ kind, rows, open, navigate }}
        />
      ))}
    </div>
  );
}
