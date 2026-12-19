import './work.css';

import {
  isStandaloneWorkId,
  workPreviewUrl,
  type WorkProduct,
} from '@affine/electron/ordin-work';
import {
  ImageIcon,
  PageIcon,
  PresentationIcon,
  TableIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import { type ReactNode, useEffect, useId, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type { LibraryFile, WorkProductRef } from '../workspace-state';
import { workProductRef } from './work-tools';
import { VisualEditor } from './work-visual-editor';

const KIND_NAME: Record<WorkProductRef['kind'], string> = {
  docx: 'Word document',
  pptx: 'Slides',
  xlsx: 'Spreadsheet',
  pdf: 'PDF',
  png: 'Picture',
};
const KIND_ICON: Record<WorkProductRef['kind'], ReactNode> = {
  docx: <PageIcon />,
  pptx: <PresentationIcon />,
  xlsx: <TableIcon />,
  pdf: <PageIcon />,
  png: <ImageIcon />,
};

/** The line under a work product's title: what to check before relying on it. */
function WorkCheck({ work, text }: { work: WorkProductRef; text?: string }) {
  const open =
    work.unconfirmed > 0 ||
    work.quoteMismatches.length > 0 ||
    !!work.issues?.length;
  const summary = text ?? workCheckSummary(work);
  if (!summary) return null;
  return (
    <p className={'ordin-work-card-check' + (open && !text ? ' is-open' : '')}>
      {open && !text && <WarningIcon aria-hidden="true" />}
      {summary}
    </p>
  );
}
const OPEN_IN: Partial<Record<WorkProductRef['kind'], string>> = {
  docx: 'Open in Word',
  pptx: 'Open in PowerPoint',
  xlsx: 'Open in Excel',
};

function plural(count: number, one: string, many = one + 's') {
  return count + ' ' + (count === 1 ? one : many);
}

/** One line on what the delivery check found. */
export function workCheckSummary(work: WorkProductRef) {
  const parts = work.citations ? [plural(work.citations, 'citation')] : [];
  if (work.unconfirmed)
    parts.push(plural(work.unconfirmed, 'statement') + ' without a source');
  if (work.quoteMismatches.length)
    parts.push(plural(work.quoteMismatches.length, 'quote') + ' to check');
  if (work.issues?.length)
    parts.push(plural(work.issues.length, 'thing') + ' to check');
  return parts.join(' · ');
}

function useWorkActions(projectId: string, work: WorkProductRef) {
  const [status, setStatus] = useState<string>();
  const bridge = window.ordinWork;
  const run = (
    task: (
      api: NonNullable<typeof bridge>
    ) => Promise<{ ok: boolean; error?: string; value?: unknown }>,
    done?: string
  ) => {
    if (!bridge) return;
    setStatus(undefined);
    Promise.resolve()
      .then(() => task(bridge))
      .then(result => {
        if (!result.ok) setStatus(result.error || 'That could not be done.');
        else if (done && result.value) setStatus(done);
      })
      .catch(() => setStatus('That could not be done.'));
  };
  return {
    status,
    available: !!bridge,
    save: () => run(api => api.saveAs(projectId, work.id), 'Saved.'),
    saveDeck: () =>
      run(
        api => api.saveAs(projectId, work.id, 'pptx'),
        'Saved as PowerPoint.'
      ),
    savePdf: () =>
      run(api => api.saveAs(projectId, work.id, true), 'Saved as PDF.'),
    open: () => run(api => api.openExternally(projectId, work.id)),
  };
}

function useSavedWork(projectId: string, work: WorkProductRef) {
  const [product, setProduct] = useState<WorkProduct>();
  useEffect(() => {
    const bridge = window.ordinWork;
    if (!bridge?.get) return;
    let current = true;
    const refresh = () => {
      bridge
        .get(projectId, work.id)
        .then(result => {
          if (
            current &&
            result?.ok &&
            result.value.projectId === projectId &&
            result.value.id === work.id
          )
            setProduct(previous =>
              previous &&
              previous.updatedAt > result.value.updatedAt &&
              previous.id === work.id &&
              previous.projectId === projectId
                ? previous
                : result.value
            );
        })
        .catch(() => {
          if (current) setProduct(undefined);
        });
    };
    refresh();
    const update = (event: Event) => {
      if ((event as CustomEvent<string>).detail === projectId + '/' + work.id)
        refresh();
    };
    window.addEventListener('ordin-work-saved', update);
    return () => {
      current = false;
      window.removeEventListener('ordin-work-saved', update);
    };
  }, [projectId, work.id, work.updatedAt]);
  const saved =
    product?.projectId === projectId &&
    product.id === work.id &&
    product.updatedAt >= work.updatedAt
      ? product
      : undefined;
  return {
    work: saved ? workProductRef(saved) : work,
    saved,
    changed: (next: WorkProduct) => {
      setProduct(next);
      window.dispatchEvent(
        new CustomEvent('ordin-work-saved', {
          detail: next.projectId + '/' + next.id,
        })
      );
    },
  };
}

/** In a reply: a picture Ordin drew for counsel (a map, chart, timeline). */
function WorkFigure({
  projectId,
  work: initial,
}: {
  projectId: string;
  work: WorkProductRef;
}) {
  const { work } = useSavedWork(projectId, initial);
  const dock = useDocumentDock();
  const actions = useWorkActions(projectId, work);
  const src = workPreviewUrl(projectId, work.id, 1, work.updatedAt);
  return (
    <figure className="ordin-work-figure" aria-label={work.title}>
      <button
        type="button"
        className="ordin-work-figure-image"
        onClick={event => dock?.openWork?.(work, event.currentTarget)}
        disabled={!dock?.openWork}
        aria-label={'Open ' + work.title + ' larger beside the conversation'}
      >
        <img src={src} alt={work.title} />
      </button>
      <figcaption>
        <span className="ordin-work-figure-title">{work.title}</span>
        {work.unconfirmed > 0 && (
          <span className="ordin-work-card-check is-open">
            <WarningIcon aria-hidden="true" />
            {plural(work.unconfirmed, 'statement')} without a source
          </span>
        )}
        <span className="ordin-work-figure-actions">
          <button
            type="button"
            className="o-btn"
            onClick={event => dock?.openWork?.(work, event.currentTarget)}
            disabled={!dock?.openWork}
            aria-label={'Open ' + work.title + ' larger'}
          >
            Open larger
          </button>
          <button
            type="button"
            className="o-btn"
            onClick={actions.save}
            disabled={!actions.available}
          >
            Save picture
          </button>
        </span>
      </figcaption>
      {actions.status && (
        <p role="status" className="ordin-work-card-status">
          {actions.status}
        </p>
      )}
    </figure>
  );
}

/** Under a reply: the file Ordin made, with its check and actions. */
export function WorkCard({
  projectId,
  work,
}: {
  projectId: string;
  work: WorkProductRef;
}) {
  if (isStandaloneWorkId(projectId))
    return <StandaloneWorkCard projectId={projectId} work={work} />;
  if (work.inline) return <WorkFigure projectId={projectId} work={work} />;
  return <WorkFile projectId={projectId} work={work} />;
}

// Standalone chats have no matter dock. Reuse the ordinary viewer in the
// message itself, without opening the previously selected matter.
function StandaloneWorkCard({
  projectId,
  work: initial,
}: {
  projectId: string;
  work: WorkProductRef;
}) {
  const { work } = useSavedWork(projectId, initial);
  const [expanded, setExpanded] = useState(false);
  const actions = useWorkActions(projectId, work);
  const panel = useId();
  const toggle = () => setExpanded(open => !open);
  const picture = work.inline && work.previews > 0;
  return (
    <section className="ordin-standalone-work" aria-label={work.title}>
      <div className={picture ? 'ordin-work-figure' : 'ordin-work-card'}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panel}
          aria-label={
            (expanded ? 'Close preview of ' : 'Preview ') + work.title
          }
          className={
            picture ? 'ordin-work-figure-image' : 'ordin-work-card-preview'
          }
          onClick={toggle}
        >
          {work.previews ? (
            <img
              src={workPreviewUrl(projectId, work.id, 1, work.updatedAt)}
              alt={work.title}
            />
          ) : (
            work.kind.toUpperCase()
          )}
        </button>
        <div className="ordin-work-card-body">
          <p className="ordin-work-card-kind">{KIND_NAME[work.kind]} · Draft</p>
          <h3 className="ordin-work-card-title">{work.title}</h3>
          <p className="ordin-work-card-check">
            Based on this chat · No linked case sources
          </p>
          <div className="ordin-work-card-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              aria-expanded={expanded}
              aria-controls={panel}
              onClick={toggle}
            >
              {expanded ? 'Close preview' : 'Preview'}
            </button>
            <button
              type="button"
              className="o-btn"
              onClick={actions.save}
              disabled={!actions.available}
            >
              {picture ? 'Save picture' : 'Save as…'}
            </button>
          </div>
          {actions.status && (
            <p role="status" className="ordin-work-card-status">
              {actions.status}
            </p>
          )}
        </div>
      </div>
      <div id={panel} hidden={!expanded}>
        {expanded && <WorkViewer projectId={projectId} work={work} />}
      </div>
    </section>
  );
}

function WorkFile({
  projectId,
  work,
}: {
  projectId: string;
  work: WorkProductRef;
}) {
  const dock = useDocumentDock();
  const actions = useWorkActions(projectId, work);
  const preview =
    work.previews > 0
      ? workPreviewUrl(projectId, work.id, 1, work.updatedAt)
      : undefined;
  return (
    <section className="ordin-work-card" aria-label={work.title}>
      <button
        type="button"
        className="ordin-work-card-preview"
        onClick={event => dock?.openWork?.(work, event.currentTarget)}
        disabled={!dock?.openWork}
        aria-label={'Open ' + work.title + ' beside the conversation'}
      >
        {preview ? (
          <img src={preview} alt="" />
        ) : (
          <span aria-hidden="true">{KIND_ICON[work.kind]}</span>
        )}
      </button>
      <div className="ordin-work-card-body">
        <p className="ordin-work-card-kind">
          <span aria-hidden="true">{KIND_ICON[work.kind]}</span>
          {KIND_NAME[work.kind]} Ordin made
        </p>
        <h3 className="ordin-work-card-title">{work.title}</h3>
        <WorkCheck work={work} />
        <div className="ordin-work-card-actions">
          {dock?.openWork && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={event =>
                dock.openWork?.(work, event.currentTarget as HTMLElement)
              }
            >
              Open
            </button>
          )}
          <button
            type="button"
            className="o-btn"
            onClick={actions.save}
            disabled={!actions.available}
          >
            Save as…
          </button>
          {work.kind !== 'pdf' && work.kind !== 'png' && (
            <button
              type="button"
              className="o-btn"
              onClick={actions.savePdf}
              disabled={!actions.available}
            >
              Save as PDF
            </button>
          )}
          {OPEN_IN[work.kind] && (
            <button
              type="button"
              className="o-btn"
              onClick={actions.open}
              disabled={!actions.available}
            >
              {OPEN_IN[work.kind]}
            </button>
          )}
        </div>
        {actions.status && (
          <p role="status" className="ordin-work-card-status">
            {actions.status}
          </p>
        )}
      </div>
    </section>
  );
}

/** In the side pane: every page or slide of a work product. */
const emptyFiles: readonly LibraryFile[] = [];
export function WorkViewer({
  projectId,
  work: initial,
  files = emptyFiles,
}: {
  projectId: string;
  work: WorkProductRef;
  files?: readonly LibraryFile[];
}) {
  const { work, saved, changed } = useSavedWork(projectId, initial);
  const dock = useDocumentDock();
  const actions = useWorkActions(projectId, work);
  const standalone = isStandaloneWorkId(projectId);
  const [currentPage, setCurrentPage] = useState(1);
  const [sourcePage, setSourcePage] = useState(0);
  const perPage = 50;
  const indexed = work.indexed && work.previews > 1;
  const current = Math.min(currentPage, work.previews);
  useEffect(() => {
    setCurrentPage(1);
    setSourcePage(0);
  }, [projectId, work.id]);
  const pages = indexed
    ? [current]
    : Array.from(
        { length: Math.max(0, work.previews) },
        (_, index) => index + 1
      );
  // Only what matters before relying on the work: a statement no passage
  // supports, or a quotation that differs from its source.
  const open =
    work.unconfirmed > 0 ||
    work.quoteMismatches.length > 0 ||
    !!work.issues?.length;
  return (
    <div className="ordin-work-viewer">
      <header className="ordin-work-viewer-head">
        <div>
          <p className="ordin-work-card-kind">
            <span aria-hidden="true">{KIND_ICON[work.kind]}</span>
            {KIND_NAME[work.kind]} · {work.fileName}
          </p>
          <h2>{work.title}</h2>
          <WorkCheck
            work={work}
            text={
              standalone
                ? 'Draft for review · No linked case sources'
                : undefined
            }
          />
        </div>
        <div className="ordin-work-card-actions">
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            onClick={actions.save}
            disabled={!actions.available}
          >
            Save as…
          </button>
          {work.kind !== 'pdf' && (
            <button
              type="button"
              className="o-btn"
              onClick={actions.savePdf}
              disabled={!actions.available}
            >
              Save as PDF
            </button>
          )}
          {work.kind === 'png' && (
            <button
              type="button"
              className="o-btn"
              onClick={actions.saveDeck}
              disabled={!actions.available}
            >
              Save as PowerPoint
            </button>
          )}
          {OPEN_IN[work.kind] && (
            <button
              type="button"
              className="o-btn"
              onClick={actions.open}
              disabled={!actions.available}
            >
              {OPEN_IN[work.kind]}
            </button>
          )}
        </div>
        {actions.status && (
          <p role="status" className="ordin-work-card-status">
            {actions.status}
          </p>
        )}
      </header>
      {saved?.visualEdit && (
        <VisualEditor
          work={{ ...saved, visualEdit: saved.visualEdit }}
          saved={changed}
        />
      )}
      {!standalone && !!saved?.citations?.length && (
        <details className="ordin-work-editor">
          <summary>
            Sources used in this {work.kind === 'png' ? 'picture' : 'file'} (
            {saved.citations.length})
          </summary>
          {saved.citations.length > perPage && (
            <div className="ordin-work-card-actions">
              <button
                type="button"
                className="o-btn"
                disabled={!sourcePage}
                onClick={() => setSourcePage(sourcePage - 1)}
              >
                Previous sources
              </button>
              <span className="ordin-work-count">
                {sourcePage * perPage + 1}–
                {Math.min(saved.citations.length, (sourcePage + 1) * perPage)}
              </span>
              <button
                type="button"
                className="o-btn"
                disabled={(sourcePage + 1) * perPage >= saved.citations.length}
                onClick={() => setSourcePage(sourcePage + 1)}
              >
                Next sources
              </button>
            </div>
          )}
          <ul>
            {saved.citations
              .slice(sourcePage * perPage, (sourcePage + 1) * perPage)
              .map(c => {
                const file = files.find(
                  f => f.id === c.fileId && f.projectId === projectId
                );
                const label = [c.file, c.locator].filter(Boolean).join(' · ');
                return (
                  <li key={c.ref}>
                    {file && dock ? (
                      <button
                        type="button"
                        className="ok-link"
                        onClick={event =>
                          dock.openDocument(
                            file,
                            c.locator,
                            { excerpt: c.text },
                            event.currentTarget as HTMLElement
                          )
                        }
                      >
                        {label}
                      </button>
                    ) : (
                      label
                    )}
                  </li>
                );
              })}
          </ul>
        </details>
      )}
      {open && (
        <details className="ordin-work-review" open={work.unconfirmed > 0}>
          <summary>Check before you rely on it</summary>
          <ul>
            {work.unconfirmed > 0 && (
              <li>
                {plural(work.unconfirmed, 'statement')} read “[citation
                needed]”: Ordin found nothing in the case files to support{' '}
                {work.unconfirmed === 1 ? 'it' : 'them'}.
              </li>
            )}
            {work.issues?.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
            {work.quoteMismatches.map(item => (
              <li key={item}>This quote differs from the file: {item}</li>
            ))}
          </ul>
        </details>
      )}
      {indexed && (
        <div className="ordin-work-card-actions">
          <button
            className="o-btn"
            type="button"
            disabled={current <= 1}
            onClick={() => setCurrentPage(current - 1)}
          >
            Previous page
          </button>
          <label className="ordin-work-count">
            Page{' '}
            <input
              key={work.id + '-' + current}
              type="number"
              min={1}
              max={work.previews}
              aria-label="Preview page"
              defaultValue={current}
              onBlur={e => {
                const value = e.currentTarget.valueAsNumber;
                if (
                  Number.isSafeInteger(value) &&
                  value >= 1 &&
                  value <= work.previews
                )
                  setCurrentPage(value);
                else e.currentTarget.value = String(current);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />{' '}
            of {work.previews}
          </label>
          <button
            className="o-btn"
            type="button"
            disabled={current >= work.previews}
            onClick={() => setCurrentPage(current + 1)}
          >
            Next page
          </button>
        </div>
      )}
      {pages.length > 1 && (
        <p className="ordin-work-count" data-tnum>
          {pages.length} {work.kind === 'pptx' ? 'slides' : 'pages'}. Scroll to
          read them all.
        </p>
      )}
      <ol className="ordin-work-pages" aria-label="Pages">
        {pages.map(page => (
          <li key={page}>
            <img
              src={workPreviewUrl(projectId, work.id, page, work.updatedAt)}
              alt={
                (work.kind === 'pptx' ? 'Slide ' : 'Page ') +
                page +
                ' of ' +
                work.title
              }
              loading="lazy"
            />
          </li>
        ))}
        {!pages.length && (
          <li className="ordin-work-empty">
            Ordin cannot show this file here. Choose “Save as…” and open the
            saved copy.
          </li>
        )}
      </ol>
    </div>
  );
}
