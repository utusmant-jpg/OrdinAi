import './tabular-grid.css';
import '../sync-conflict.css';

import { Button } from '@affine/component/ui/button';
import { Modal } from '@affine/component/ui/modal';
import {
  type ModelMessage,
  outgoingModelMessages,
} from '@affine/electron/ordin-models';
import { useEffect, useMemo, useRef, useState } from 'react';

import { compactCitedSources } from '../assistant/case-agent';
import {
  casePassagePacket,
  CaseSourceUnavailable,
  indexedCaseFiles,
  NoMatchingPassages,
  originalIsCurrent,
  RetrievalError,
  retrieveCaseSources,
} from '../assistant/case-retrieval';
import { CitationView } from '../assistant/citation-view';
import { providerName } from '../assistant/conversation';
import { checkEvidenceAnswer } from '../assistant/evidence-check';
import { citationGroup } from '../assistant/quote-verification';
import { ReplyContent } from '../assistant/reply-content';
import { useDefaultModel } from '../assistant/use-default-model';
import { useDocumentDock } from '../document-dock';
import { keepBothText, useExternalText } from '../sync-external-text';
import type {
  CaseCitation,
  Review,
  ReviewCell,
  ReviewColumn,
  ReviewRow,
  SectionPageProps,
} from '../workspace-state';
import { SearchField } from './common';
import {
  FileBrowserControls,
  FilePager,
  useFileBrowser,
  usePagedItems,
} from './file-browser';
import { FileGlyph, RsIcon } from './review-suite-ui';
import { sourceLabel } from './source-label';

type Job = { row: ReviewRow; column: ReviewColumn };
type PreparedCell = Job & {
  sources: CaseCitation[];
  initialCell?: ReviewCell;
};
type ShareDecision = 'cancel' | 'local' | 'share';
type Sharing = { destination: string; cells: PreparedCell[] };
type ReviewCellConflict = {
  rowId: string;
  columnId: string;
  rowName: string;
  question: string;
  desktop: ReviewCell;
  phone: ReviewCell;
};
const cellOptions = { grounded: true } as const;

function sameReviewCell(a: ReviewCell | undefined, b: ReviewCell | undefined) {
  if (!a || !b) return a === b;
  return (
    a.fileId === b.fileId &&
    a.columnId === b.columnId &&
    a.question === b.question &&
    a.text === b.text &&
    a.model === b.model &&
    JSON.stringify(a.sources) === JSON.stringify(b.sources)
  );
}

function sameCaseCitation(a: CaseCitation, b: CaseCitation) {
  return (
    a.sourceId === b.sourceId && a.locator === b.locator && a.text === b.text
  );
}

function replaceOutsideCode(text: string, replace: (chunk: string) => string) {
  let result = '';
  let chunk = '';
  let index = 0;
  const flush = () => {
    result += replace(chunk);
    chunk = '';
  };
  while (index < text.length) {
    if (text[index] === '`') {
      let endOfRun = index + 1;
      while (text[endOfRun] === '`') endOfRun++;
      const delimiter = '`'.repeat(endOfRun - index);
      const close = text.indexOf(delimiter, endOfRun);
      if (close !== -1) {
        flush();
        result += text.slice(index, close + delimiter.length);
        index = close + delimiter.length;
        continue;
      }
    }
    chunk += text[index];
    index++;
  }
  flush();
  return result;
}

function mergeCitedAnswer(
  desktopSources: CaseCitation[],
  phoneSources: CaseCitation[],
  phoneText: string
) {
  const sources = [...desktopSources];
  const positions = new Map<number, number>();
  phoneSources.forEach((source, index) => {
    let position = sources.findIndex(item => sameCaseCitation(item, source));
    if (position === -1) {
      sources.push(source);
      position = sources.length - 1;
    }
    positions.set(index + 1, position + 1);
  });
  const text = replaceOutsideCode(phoneText, chunk =>
    chunk.replace(citationGroup, group =>
      group.replace(/\bS([1-9]\d{0,2})\b/g, (reference, digits: string) => {
        const position = positions.get(Number(digits));
        return position ? 'S' + position : reference;
      })
    )
  );
  return { sources, text };
}

function cellMessages({ column, sources }: PreparedCell): ModelMessage[] {
  return [
    {
      role: 'user',
      content:
        column.question +
        '\n\nSource packet for this cell:\n' +
        JSON.stringify(casePassagePacket(sources)),
    },
  ];
}

function ReviewSharing({
  sharing,
  decide,
}: {
  sharing: Sharing;
  decide: (decision: ShareDecision) => void;
}) {
  const { page, setPage, visible } = usePagedItems(sharing.cells);
  return (
    <Modal
      open
      title="Share matching review passages?"
      onOpenChange={open => {
        if (!open) decide('cancel');
      }}
    >
      <div className="ordin-grid-sharing">
        <p>
          Ordin found matching passages for {sharing.cells.length}{' '}
          {sharing.cells.length === 1 ? 'cell' : 'cells'}. Share the questions
          and excerpts, with their file names and locations, with{' '}
          {sharing.destination}. Open a cell below to see its messages,
          including the system instructions from Ordin.
        </p>
        {visible.map(({ row, column, sources }) => (
          <details key={JSON.stringify([row.id, column.id])}>
            <summary>
              {sources[0].sourceName} · {column.question}
            </summary>
            <ol>
              {casePassagePacket(sources).map(passage => (
                <li key={passage.ref}>
                  <strong>
                    {passage.ref} · {passage.file} · {passage.location}
                  </strong>
                  <p>{passage.excerpt}</p>
                </li>
              ))}
            </ol>
            <details>
              <summary>Exact outgoing messages</summary>
              <pre className="ordin-grid-request-preview">
                {JSON.stringify(
                  outgoingModelMessages(
                    cellMessages({ row, column, sources }),
                    cellOptions
                  ),
                  null,
                  2
                )}
              </pre>
            </details>
          </details>
        ))}
        <FilePager
          total={sharing.cells.length}
          page={page}
          setPage={setPage}
          label="Cells to share"
        />
        <div className="ordin-grid-sharing-actions">
          <Button variant="plain" onClick={() => decide('cancel')}>
            Cancel
          </Button>
          <Button variant="secondary" onClick={() => decide('local')}>
            Keep results local
          </Button>
          <Button variant="primary" onClick={() => decide('share')}>
            Share and answer
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ReviewQuestionEditor({
  column,
  index,
  disabled,
  write,
}: {
  column: ReviewColumn;
  index: number;
  disabled: boolean;
  write: (question: string) => void;
}) {
  const synced = useExternalText(column.question, { clearDirtyOnEcho: false });
  return (
    <>
      <textarea
        className="ordin-field ordin-grid-question"
        aria-label={'Question ' + (index + 1)}
        value={synced.text}
        disabled={disabled || !!synced.conflict}
        maxLength={1200}
        onBlur={synced.finishEditing}
        onChange={event => {
          const value = event.currentTarget.value;
          synced.setLocal(value);
          write(value);
        }}
      />
      {synced.conflict && (
        <div className="ordin-sync-conflict" role="alert">
          <strong>Phone edit needs review</strong>
          <p>
            The phone changed this question while you were editing it. Further
            typing is paused so neither version is overwritten.
          </p>
          <details>
            <summary>Show phone version</summary>
            <pre>{synced.conflict.remote}</pre>
          </details>
          <div className="ordin-sync-conflict-actions">
            <Button
              variant="primary"
              aria-label={'Use phone edit for question ' + (index + 1)}
              onClick={() => synced.useRemote()}
            >
              Use phone edit
            </Button>
            <Button
              variant="secondary"
              aria-label={'Keep both edits for question ' + (index + 1)}
              onClick={() => write(synced.keepBoth())}
            >
              Keep both
            </Button>
            <Button
              variant="plain"
              aria-label={'Keep desktop edit for question ' + (index + 1)}
              onClick={() => write(synced.keepLocal())}
            >
              Keep desktop edit
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export function TabularGrid({
  review,
  state,
  update,
  navigate,
}: Pick<SectionPageProps, 'state' | 'update' | 'navigate'> & {
  review: Review;
}) {
  const model = useDefaultModel();
  const dock = useDocumentDock();
  const [rowQuery, setRowQuery] = useState('');
  const [question, setQuestion] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<Sharing>();
  const resolveSharing = useRef<(decision: ShareDecision) => void>(undefined);
  const active = useRef<string>(undefined);
  useEffect(
    () => () => {
      const id = active.current;
      active.current = undefined;
      resolveSharing.current?.('cancel');
      resolveSharing.current = undefined;
      if (id) window.ordinModels?.cancel(id).catch(() => {});
    },
    []
  );
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const [cellConflicts, setCellConflicts] = useState<ReviewCellConflict[]>([]);
  useEffect(() => setCellConflicts([]), [review.id]);
  const project = state.projects.find(p => p.id === review.projectId);
  const originals = useMemo(
    () =>
      state.files.filter(
        f => !!project && f.projectId === project.id && f.sourceStatus
      ),
    [state.files, project]
  );
  const filesById = useMemo(
    () => new Map(originals.map(f => [f.id, f])),
    [originals]
  );
  const readable = useMemo(
    () =>
      new Set(
        indexedCaseFiles(originals, project?.id)
          .filter(f => f.passageCount !== 0)
          .map(f => f.id)
      ),
    [originals, project?.id]
  );
  const browser = useFileBrowser(originals, project);
  const foreign = new Set(
    state.files
      .filter(f => f.projectId !== project?.id && !filesById.has(f.id))
      .map(f => f.id)
  );
  const rows = (review.rows ?? []).filter(
      row => !!project && !foreign.has(row.id)
    ),
    columns = review.columns ?? [];
  const openCellConflicts = cellConflicts.filter(
    conflict =>
      rows.some(row => row.id === conflict.rowId) &&
      columns.some(column => column.id === conflict.columnId)
  );
  const conflictedCellKeys = new Set(
    openCellConflicts.map(conflict => conflict.rowId + ':' + conflict.columnId)
  );
  const hasCellConflict = (rowId: string, columnId: string) =>
    conflictedCellKeys.has(rowId + ':' + columnId);
  const selected = new Set(rows.map(r => r.id));
  const matchingRows = rows.filter(row =>
    row.name.toLocaleLowerCase().includes(rowQuery.trim().toLocaleLowerCase())
  );
  const gridPage = usePagedItems(matchingRows);
  const answers = useMemo(
    () =>
      new Map(
        (review.cells ?? [])
          .filter(cell =>
            cell.sources.every(
              s => s.projectId === project?.id && s.sourceId === cell.fileId
            )
          )
          .map(cell => [JSON.stringify([cell.fileId, cell.columnId]), cell])
      ),
    [review.cells, project?.id]
  );
  function answer(row: ReviewRow, column: ReviewColumn) {
    return answers.get(JSON.stringify([row.id, column.id]));
  }
  function openOriginal(id: string, citation?: CaseCitation) {
    const file = filesById.get(id);
    if (!file || !project) return;
    if (dock && citation)
      dock.openDocument(file, citation.locator, {
        excerpt: citation.text,
        label: citation.locator,
      });
    else if (dock) dock.openDocument(file);
    else
      navigate({
        section: 'library',
        projectId: project.id,
        id,
        locator: citation?.locator,
      });
  }
  function change(apply: (current: Review) => Review) {
    update(previous => ({
      ...previous,
      reviews: previous.reviews.map(item =>
        item.id === review.id ? { ...apply(item), updatedAt: Date.now() } : item
      ),
    }));
  }
  function addFiles(ids: string[]) {
    const additions = ids.flatMap(id => {
      const f = filesById.get(id);
      return f ? [{ id: f.id, name: f.name }] : [];
    });
    change(current => {
      const existing = new Set(current.rows?.map(row => row.id));
      return {
        ...current,
        rows: [
          ...(current.rows ?? []),
          ...additions.filter(file => !existing.has(file.id)),
        ],
      };
    });
  }
  function decide(decision: ShareDecision) {
    const resolve = resolveSharing.current;
    resolveSharing.current = undefined;
    setSharing(undefined);
    resolve?.(decision);
  }
  async function run(jobs: Job[]) {
    const bridge = window.ordinModels,
      discovery = window.ordinDiscovery,
      selection = model.selection;
    if (
      active.current ||
      !discovery ||
      !project ||
      !jobs.length ||
      model.loading
    )
      return;
    const id = crypto.randomUUID();
    active.current = id;
    const isActive = () => active.current === id;
    setBusy(true);
    setError('');
    try {
      let incomplete = 0;
      let unavailable = 0;
      const prepared: PreparedCell[] = [];
      for (const [index, { row, column }] of jobs.entries()) {
        if (!isActive()) return;
        const sources = await retrieveCaseSources({
          scope: { projectId: project.id, fileIds: [row.id] },
          question: column.question,
          read: (projectId, fileId) => discovery.read(projectId, fileId),
          readForQuery: discovery.readForQuery,
          deferIncomplete: true,
          isActive,
          activity: () => {
            if (isActive())
              setStatus(
                'Searching · ' +
                  (index + 1) +
                  ' of ' +
                  jobs.length +
                  ' · ' +
                  row.name
              );
          },
        }).catch((error: unknown) => {
          if (error instanceof NoMatchingPassages)
            return error.incomplete ? undefined : [];
          if (error instanceof CaseSourceUnavailable) {
            unavailable++;
            return null;
          }
          throw error;
        });
        if (sources === null) continue;
        if (!sources) {
          incomplete++;
          continue;
        }
        prepared.push({
          row,
          column,
          sources,
          initialCell: answer(row, column),
        });
      }
      if (!isActive()) return;
      const matches = prepared.filter(cell => cell.sources.length);
      let share = false;
      if (bridge && selection && matches.length) {
        setStatus('');
        const decision = await new Promise<ShareDecision>(resolve => {
          resolveSharing.current = resolve;
          setSharing({
            destination:
              providerName(selection.provider) + ' (' + selection.model + ')',
            cells: matches,
          });
        });
        if (!isActive()) return;
        if (decision === 'cancel') {
          setStatus('Review canceled.');
          return;
        }
        share = decision === 'share';
      }

      let saved = 0;
      for (const { row, column, sources, initialCell } of prepared) {
        if (!isActive()) break;
        const currentOriginal = () =>
          originalIsCurrent(discovery.verifyOriginal, project.id, row.id);
        if (!(await currentOriginal())) {
          unavailable++;
          continue;
        }
        if (!isActive()) break;
        let text = sources.length
          ? 'Matching passages found.'
          : 'No matching passages in this file.';
        let answeredBy = 'Local search';
        let cellSources = sources;
        if (share && bridge && selection && sources.length) {
          setStatus('Writing cell answer · ' + row.name + '…');
          const result = await bridge.send(
            selection,
            cellMessages({ row, column, sources }),
            id,
            { ...cellOptions, projectId: project.id }
          );
          if (!isActive()) break;
          if (!result.ok || !result.value.text.trim())
            throw new RetrievalError(
              result.ok ? 'The model returned an empty answer.' : result.error
            );
          if (!(await currentOriginal())) {
            unavailable++;
            continue;
          }
          if (!isActive()) break;
          // Validate against the original numbering before removing unused
          // excerpts so the cell's first source opens a cited page.
          const checked = checkEvidenceAnswer(
            column.question,
            result.value.text,
            sources
          );
          const cited = compactCitedSources(checked.text, sources, 40, true);
          text = cited.text;
          cellSources = cited.sources;
          answeredBy =
            providerName(selection.provider) + ' · ' + selection.model;
        }
        const cell: ReviewCell = {
          fileId: row.id,
          columnId: column.id,
          question: column.question,
          text,
          model: answeredBy,
          sources: cellSources,
        };
        const currentReview = reviewRef.current;
        const currentCell = currentReview.cells?.find(
          c => c.fileId === row.id && c.columnId === column.id
        );
        const stillCurrent =
          currentReview.projectId === project.id &&
          currentReview.rows?.some(r => r.id === row.id) &&
          currentReview.columns?.some(
            c => c.id === column.id && c.question === column.question
          ) &&
          sameReviewCell(currentCell, initialCell);
        if (!stillCurrent) {
          if (currentCell && !sameReviewCell(currentCell, cell)) {
            const conflict: ReviewCellConflict = {
              rowId: row.id,
              columnId: column.id,
              rowName: row.name,
              question: column.question,
              desktop: cell,
              phone: currentCell,
            };
            setCellConflicts(current => [
              ...current.filter(
                item =>
                  item.rowId !== conflict.rowId ||
                  item.columnId !== conflict.columnId
              ),
              conflict,
            ]);
          }
          continue;
        }
        change(current => {
          const existing = current.cells?.find(
            c => c.fileId === row.id && c.columnId === column.id
          );
          if (
            current.projectId !== project.id ||
            !current.rows?.some(r => r.id === row.id) ||
            !current.columns?.some(
              c => c.id === column.id && c.question === column.question
            ) ||
            !sameReviewCell(existing, initialCell)
          )
            return current;
          return {
            ...current,
            cells: [
              ...(current.cells ?? []).filter(
                c => c.fileId !== row.id || c.columnId !== column.id
              ),
              cell,
            ],
          };
        });
        saved++;
      }
      if (active.current === id)
        setStatus(
          (saved === 1 ? 'Cell saved.' : saved + ' cells saved.') +
            (incomplete
              ? ' Left ' +
                incomplete +
                (incomplete === 1 ? ' cell' : ' cells') +
                ' unanswered because some material was not searchable. Check indexing in Files and run unanswered cells again.'
              : '') +
            (unavailable
              ? ' Could not verify the original for ' +
                unavailable +
                (unavailable === 1 ? ' cell.' : ' cells.') +
                ' Restore the originals and run those cells again.'
              : '')
        );
    } catch (cause) {
      if (active.current === id) {
        setStatus('');
        setError(
          cause instanceof RetrievalError
            ? cause.message
            : 'The review could not complete. Previously saved cells are available.'
        );
      }
    } finally {
      if (active.current === id) {
        active.current = undefined;
        setBusy(false);
      }
    }
  }
  function start(jobs: Job[]) {
    const runnable = jobs.filter(
      job => !hasCellConflict(job.row.id, job.column.id)
    );
    if (!runnable.length) {
      if (jobs.length)
        setError('Resolve the phone edit conflict before rerunning that cell.');
      return;
    }
    run(runnable).catch(() => setError('Unable to start this review.'));
  }
  function stop() {
    const id = active.current;
    active.current = undefined;
    decide('cancel');
    setBusy(false);
    setStatus('Review stopped. Completed cells are saved.');
    if (id) window.ordinModels?.cancel(id).catch(() => {});
  }
  function saveColumn() {
    const value = question.trim();
    if (!value) return;
    const added = { id: crypto.randomUUID(), question: value };
    change(current => ({
      ...current,
      columns: [...(current.columns ?? []), added],
    }));
    setQuestion('');
  }
  function resolveCellConflict(
    conflict: ReviewCellConflict,
    resolution: 'desktop' | 'both' | 'phone'
  ) {
    if (resolution !== 'phone') {
      const existing = reviewRef.current.cells?.find(
        cell =>
          cell.fileId === conflict.rowId && cell.columnId === conflict.columnId
      );
      if (!sameReviewCell(existing, conflict.phone)) {
        if (existing) {
          setCellConflicts(current =>
            current.map(item =>
              item.rowId === conflict.rowId &&
              item.columnId === conflict.columnId
                ? { ...item, phone: existing }
                : item
            )
          );
        }
        return;
      }
      const merged = mergeCitedAnswer(
        conflict.desktop.sources,
        conflict.phone.sources,
        conflict.phone.text
      );
      const chosen: ReviewCell = {
        ...conflict.desktop,
        text:
          resolution === 'both'
            ? keepBothText(conflict.desktop.text, merged.text)
            : conflict.desktop.text,
        model:
          resolution === 'both'
            ? conflict.desktop.model + ' + phone edit'
            : conflict.desktop.model,
        sources:
          resolution === 'both' ? merged.sources : conflict.desktop.sources,
      };
      change(current => {
        const currentCell = current.cells?.find(
          cell =>
            cell.fileId === conflict.rowId &&
            cell.columnId === conflict.columnId
        );
        if (!sameReviewCell(currentCell, conflict.phone)) return current;
        return {
          ...current,
          cells: [
            ...(current.cells ?? []).filter(
              cell =>
                cell.fileId !== conflict.rowId ||
                cell.columnId !== conflict.columnId
            ),
            chosen,
          ],
        };
      });
    }
    setCellConflicts(current =>
      current.filter(
        item =>
          item.rowId !== conflict.rowId || item.columnId !== conflict.columnId
      )
    );
  }

  const answeredIn = (column: ReviewColumn) =>
    rows.filter(row => answer(row, column)).length;
  const visibleCellConflicts = openCellConflicts;
  return (
    <section className="ordin-tabular-grid ordin-rs" aria-label="Review grid">
      {!project ? (
        <label className="ordin-grid-project">
          Project{' '}
          <select
            className="ordin-field"
            aria-label="Review project"
            value=""
            onChange={event => {
              const projectId = event.currentTarget.value;
              if (!state.projects.some(p => p.id === projectId)) return;
              change(current => ({
                ...current,
                projectId,
                rows: [],
                cells: [],
              }));
              navigate({ section: 'tabular', projectId, id: review.id });
            }}
          >
            <option value="">Choose a project</option>
            {state.projects.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <section className="ordin-grid-setup" aria-label="Review setup">
          <h2 className="o-visually-hidden">Review setup</h2>
          <details className="ordin-grid-documents">
            <summary>Add documents ({readable.size} indexed)</summary>
            <div className="ordin-grid-documents-body">
              <FileBrowserControls
                browser={browser}
                label="Find documents for review"
              />
              <div className="ordin-grid-documents-bar">
                <p data-tnum>
                  {browser.matches.length} matching originals · {rows.length} in
                  this review
                </p>
                <Button
                  variant="secondary"
                  disabled={
                    busy || browser.matches.every(file => selected.has(file.id))
                  }
                  onClick={() => addFiles(browser.matches.map(file => file.id))}
                >
                  {readable.size === originals.length &&
                  browser.matches.length === originals.length
                    ? 'Add all indexed files'
                    : 'Add matching documents'}
                </Button>
              </div>
              {!!browser.visible.length && (
                <div
                  className="ordin-grid-document-list"
                  role="group"
                  aria-label="Matching documents"
                >
                  {browser.visible.map(file => (
                    <label key={file.id}>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={selected.has(file.id)}
                        onChange={event => {
                          if (event.currentTarget.checked) addFiles([file.id]);
                          else
                            change(current => ({
                              ...current,
                              rows: current.rows?.filter(
                                row => row.id !== file.id
                              ),
                            }));
                        }}
                      />
                      <FileGlyph name={file.name} />
                      <span className="ordin-grid-doc-name">
                        {file.name}
                      </span>{' '}
                      <small>{sourceLabel(file)}</small>
                    </label>
                  ))}
                </div>
              )}
              <FilePager
                total={browser.matches.length}
                page={browser.page}
                setPage={browser.setPage}
                label="Document selection"
              />
              {!originals.length && (
                <p className="ordin-rs-quiet">
                  Add an original to the project’s Files to start a review.
                </p>
              )}
            </div>
          </details>
          <form
            className="ordin-grid-question-form"
            onSubmit={event => {
              event.preventDefault();
              saveColumn();
            }}
          >
            <label>
              <span className="o-visually-hidden">New review question</span>
              <span className="ordin-grid-q" aria-hidden="true">
                Q{columns.length + 1}
              </span>
              <input
                className="ordin-field"
                aria-label="New review question"
                maxLength={1200}
                value={question}
                onChange={event => setQuestion(event.currentTarget.value)}
                placeholder="Ask a question of every document, e.g. What does this exhibit establish?"
              />
            </label>
            <Button
              type="submit"
              variant="secondary"
              disabled={busy || !question.trim()}
            >
              Add question
            </Button>
          </form>
          {!columns.length && !question && !busy && (
            <div className="ordin-grid-examples">
              <span>Try a question</span>
              {[
                [
                  'Dates',
                  'Which dates and times are mentioned, and what happened at each?',
                ],
                [
                  'Witnesses',
                  'Who gave an account, and what did each person directly observe?',
                ],
                [
                  'Missing records',
                  'Which other records or attachments does this document refer to?',
                ],
              ].map(([label, example]) => (
                <button
                  type="button"
                  key={label}
                  className="o-btn"
                  data-size="sm"
                  data-variant="plain"
                  onClick={() => setQuestion(example)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {model.selection ? (
            <p className="ordin-grid-consent">
              <RsIcon.Lock />
              Run a cell, a column or the whole table. Review matching excerpts
              before sharing them with {providerName(model.selection.provider)}.
            </p>
          ) : (
            !model.loading && (
              <p className="ordin-grid-consent">
                <RsIcon.Lock />
                <Button
                  variant="plain"
                  className="ordin-grid-connect"
                  onClick={() =>
                    navigate({ section: 'settings', id: 'models' })
                  }
                >
                  Connect a model for generated answers
                </Button>
              </p>
            )
          )}
        </section>
      )}
      {(busy || status || error) && (
        <div
          className="ordin-grid-progress"
          data-error={error ? '' : undefined}
        >
          {busy && <span className="o-spinner" aria-hidden="true" />}
          {status && <p role="status">{status}</p>}
          {error && <p role="alert">{error}</p>}
          {busy && (
            <Button variant="secondary" onClick={stop}>
              Stop review
            </Button>
          )}
        </div>
      )}
      {!rows.length ? (
        <div className="ordin-grid-empty">
          <span className="ordin-rs-empty-icon">
            <RsIcon.Grid />
          </span>
          <strong>Pick documents and questions</strong>
          <p>
            {project
              ? 'Each document gets a row. Each question gets a column.'
              : 'Choose a project to add documents to this review.'}
          </p>
          {project && (
            <ol className="ordin-grid-steps">
              <li data-done={rows.length ? '' : undefined}>
                <span aria-hidden="true">1</span>
                Add documents from this matter
              </li>
              <li data-done={columns.length ? '' : undefined}>
                <span aria-hidden="true">
                  {columns.length ? <RsIcon.Check /> : '2'}
                </span>
                {columns.length
                  ? columns.length +
                    (columns.length === 1
                      ? ' question added'
                      : ' questions added')
                  : 'Ask one question per column'}
              </li>
              <li>
                <span aria-hidden="true">3</span>
                Run the review and open a citation to check the original.
              </li>
            </ol>
          )}
        </div>
      ) : (
        <>
          <div className="ordin-grid-tools">
            <SearchField
              label="Find review row"
              value={rowQuery}
              onChange={value => {
                setRowQuery(value);
                gridPage.setPage(0);
              }}
            />
            <span className="ordin-grid-count" data-tnum>
              {matchingRows.length} of {rows.length} documents
            </span>
            <Button
              variant="primary"
              disabled={
                busy ||
                model.loading ||
                !matchingRows.some(
                  row =>
                    readable.has(row.id) &&
                    columns.some(
                      column => column.question.trim() && !answer(row, column)
                    )
                )
              }
              onClick={() =>
                start(
                  matchingRows
                    .filter(row => readable.has(row.id))
                    .flatMap(row =>
                      columns
                        .filter(
                          column =>
                            column.question.trim() && !answer(row, column)
                        )
                        .map(column => ({ row, column }))
                    )
                )
              }
            >
              {busy && <span className="o-spinner" aria-hidden="true" />}
              Run unanswered cells
            </Button>
          </div>
          {visibleCellConflicts.map(conflict => (
            <div
              className="ordin-sync-conflict"
              role="alert"
              key={conflict.rowId + ':' + conflict.columnId}
            >
              <strong>Phone edit needs review</strong>
              <p>
                The phone changed the answer for {conflict.rowName} while the
                desktop was generating one. Neither version was overwritten.
              </p>
              <details>
                <summary>Show desktop answer</summary>
                <pre>{conflict.desktop.text}</pre>
              </details>
              <details>
                <summary>Show phone edit</summary>
                <pre>{conflict.phone.text}</pre>
              </details>
              <div className="ordin-sync-conflict-actions">
                <Button
                  variant="primary"
                  onClick={() => resolveCellConflict(conflict, 'desktop')}
                >
                  Use desktop answer
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => resolveCellConflict(conflict, 'both')}
                >
                  Keep both answers
                </Button>
                <Button
                  variant="plain"
                  onClick={() => resolveCellConflict(conflict, 'phone')}
                >
                  Keep phone edit
                </Button>
              </div>
            </div>
          ))}
          <div className="ordin-grid-scroll">
            <table>
              <caption>Document review</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="ordin-grid-doc-head">
                      Document
                      <span
                        className="ordin-rs-count"
                        data-tnum
                        aria-hidden="true"
                      >
                        {rows.length}
                      </span>
                    </span>
                  </th>
                  {columns.map((column, index) => (
                    <th scope="col" key={column.id}>
                      <div className="ordin-grid-col-head">
                        <span className="ordin-grid-q" aria-hidden="true">
                          Q{index + 1}
                        </span>
                        <ReviewQuestionEditor
                          column={column}
                          index={index}
                          disabled={busy}
                          write={value =>
                            change(current => ({
                              ...current,
                              columns: current.columns?.map(c =>
                                c.id === column.id
                                  ? { ...c, question: value }
                                  : c
                              ),
                            }))
                          }
                        />
                      </div>
                      <div className="ordin-grid-col-tools">
                        <span
                          className="ordin-grid-col-progress"
                          data-tnum
                          style={{
                            ['--value' as string]: String(
                              rows.length ? answeredIn(column) / rows.length : 0
                            ),
                          }}
                        >
                          {answeredIn(column)}/{rows.length}
                        </span>
                        <Button
                          variant="plain"
                          className="ordin-grid-run"
                          prefix={<RsIcon.Play />}
                          disabled={
                            busy ||
                            model.loading ||
                            !column.question.trim() ||
                            !matchingRows.some(
                              row =>
                                readable.has(row.id) &&
                                !hasCellConflict(row.id, column.id)
                            )
                          }
                          onClick={() =>
                            start(
                              matchingRows
                                .filter(
                                  row =>
                                    readable.has(row.id) &&
                                    !hasCellConflict(row.id, column.id)
                                )
                                .map(row => ({ row, column }))
                            )
                          }
                        >
                          Run column
                        </Button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {gridPage.visible.map(row => (
                  <tr key={row.id}>
                    <th scope="row">
                      <span className="ordin-grid-row-head">
                        <FileGlyph name={row.name} />
                        {filesById.has(row.id) ? (
                          <button
                            className="ordin-grid-source"
                            type="button"
                            title={row.name}
                            onClick={() => openOriginal(row.id)}
                          >
                            {row.name}
                          </button>
                        ) : (
                          <span className="ordin-grid-source">{row.name}</span>
                        )}
                      </span>
                      {!readable.has(row.id) && (
                        <small className="ordin-grid-row-flag">
                          {filesById.has(row.id)
                            ? 'No indexed passages'
                            : 'Source unavailable'}
                        </small>
                      )}
                    </th>
                    {columns.map(column => {
                      const cell = answer(row, column);
                      const local = cell?.model === 'Local search';
                      return (
                        <td
                          key={column.id}
                          data-state={
                            cell
                              ? cell.sources.length
                                ? 'answered'
                                : 'not-found'
                              : readable.has(row.id)
                                ? 'empty'
                                : 'unsearchable'
                          }
                        >
                          {cell ? (
                            <>
                              <div className="ordin-grid-cell-meta">
                                {!cell.sources.length && (
                                  <span className="ordin-grid-notfound">
                                    <RsIcon.Alert />
                                    Not found
                                  </span>
                                )}
                                <small
                                  className="ordin-grid-model"
                                  data-local={local ? '' : undefined}
                                  title={
                                    local
                                      ? 'Found by search'
                                      : 'AI draft. Check each citation against the original.'
                                  }
                                >
                                  {cell.model}
                                </small>
                              </div>
                              {column.question !== cell.question && (
                                <p className="ordin-grid-stale">
                                  Previous question: {cell.question}
                                </p>
                              )}
                              <CitationView
                                replyText={cell.text}
                                sources={cell.sources}
                                checkCaseCitations={
                                  cell.model !== 'Local search'
                                }
                                worksheet={
                                  project
                                    ? { project, files: state.files, update }
                                    : undefined
                                }
                              >
                                <ReplyContent text={cell.text} />
                              </CitationView>
                              <div className="ordin-grid-cell-actions">
                                {filesById.has(row.id) && (
                                  <Button
                                    variant="plain"
                                    className="ordin-grid-open"
                                    onClick={() =>
                                      openOriginal(
                                        row.id,
                                        cell.sources.find(
                                          source =>
                                            source.sourceId === row.id &&
                                            source.projectId === project?.id
                                        )
                                      )
                                    }
                                  >
                                    Open cell source
                                  </Button>
                                )}
                                <Button
                                  variant="plain"
                                  className="ordin-grid-run"
                                  disabled={
                                    busy ||
                                    model.loading ||
                                    !column.question.trim() ||
                                    !readable.has(row.id) ||
                                    hasCellConflict(row.id, column.id)
                                  }
                                  onClick={() => start([{ row, column }])}
                                >
                                  Run again
                                </Button>
                              </div>
                            </>
                          ) : (
                            <div className="ordin-grid-pending">
                              <span>
                                {readable.has(row.id)
                                  ? 'Not run yet'
                                  : 'Not searchable'}
                              </span>
                              <Button
                                variant="plain"
                                className="ordin-grid-run"
                                prefix={<RsIcon.Play />}
                                disabled={
                                  busy ||
                                  model.loading ||
                                  !column.question.trim() ||
                                  !readable.has(row.id) ||
                                  hasCellConflict(row.id, column.id)
                                }
                                onClick={() => start([{ row, column }])}
                              >
                                Run cell
                              </Button>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <FilePager
            total={matchingRows.length}
            page={gridPage.page}
            setPage={gridPage.setPage}
            label="Review rows"
          />
        </>
      )}
      {sharing && <ReviewSharing sharing={sharing} decide={decide} />}
    </section>
  );
}
