import './case-coverage.css';

import { IconButton } from '@affine/component/ui/button';
import {
  delimitedDelimiter,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import {
  failedChecks,
  isRecordingName,
  type RecordingCheck,
  recordingFrameSamplingText,
  type RecordingState,
  sourceNotes,
  unfinishedChecks,
} from '@affine/electron/ordin-recordings';
import { DoneIcon, InformationIcon, WarningIcon } from '@blocksuite/icons/rc';
import { useEffect, useRef, useState } from 'react';

import { omittedPdfPages } from '../assistant/case-retrieval';
import type { LibraryFile } from '../workspace-state';
import { playbackClock } from './media-transport';
import { sourceLabel } from './source-label';

type RecordingRow = {
  file: LibraryFile;
  state?: RecordingState;
  error?: string;
};
type TextCategory = 'document' | 'scan' | 'spreadsheet';
type TextCounts = Record<TextCategory, { total: number; searchable: number }>;

function searchable(file: LibraryFile) {
  return (
    file.sourceStatus === 'ready' ||
    file.sourceStatus === 'partial' ||
    !!file.textIndexed ||
    !!file.passageCount
  );
}
function category(file: LibraryFile): TextCategory {
  if (file.sourceFormat === 'image') return 'scan';
  if (file.sourceFormat === 'spreadsheet' || delimitedDelimiter(file.name))
    return 'spreadsheet';
  return 'document';
}
function pageRanges(ranges: [number, number][]) {
  return ranges
    .map(([first, last]) =>
      first === last ? String(first) : first + '–' + last
    )
    .join(', ');
}
function recordingPending(state: RecordingState) {
  return (
    unfinishedChecks(state) ||
    state.audioDone < state.audioTotal ||
    state.visualDone < state.visualTotal
  );
}

function issueLocator(state?: RecordingState) {
  const issue = state?.firstIssue;
  if (!issue) return;
  const millis = Math.round(issue.start * 1000);
  const at =
    playbackClock(millis / 1000) +
    (millis % 1000 ? '.' + String(millis % 1000).padStart(3, '0') : '');
  return (
    (issue.mode === 'audio' ? 'Audio ' : 'Frame at ') +
    at +
    ' · Track ' +
    issue.stream
  );
}

function coverageLine(file: LibraryFile, row?: RecordingRow) {
  const state = row?.state;
  if (state) {
    return (
      [
        state.audioTotal &&
          state.audioDone +
            ' of ' +
            state.audioTotal +
            ' audio intervals checked',
        state.visualTotal &&
          state.visualDone +
            ' of ' +
            state.visualTotal +
            ' frame samples checked',
        state.audioDone &&
          state.speech +
            ' with speech, ' +
            state.silence +
            ' silent, ' +
            state.noSpeech +
            ' without a speech result',
        state.pending && state.pending + ' pending',
        failedChecks(state) && failedChecks(state) + ' unsuccessful',
        state.uncertain &&
          state.uncertain + ' paused to avoid duplicate processing',
        sourceNotes(state) && sourceNotes(state) + ' source notes',
        state.visualTotal && recordingFrameSamplingText(state.plan),
        state.firstIssue &&
          issueLocator(state) + ' · ' + state.firstIssue.reason,
      ]
        .filter(Boolean)
        .join(' · ') || 'No checks recorded'
    );
  }
  if (isRecordingName(file.name))
    return row?.error
      ? 'Coverage unavailable. Open Files to check the original.'
      : 'No saved checks yet';
  return [
    sourceLabel(file),
    file.pdfCoverage?.failedPages?.length &&
      'Unreadable pages ' + file.pdfCoverage.failedPages.join(', '),
    file.pdfCoverage?.blank?.length &&
      'Blank pages ' + pageRanges(file.pdfCoverage.blank),
    file.pdfCoverage?.redacted?.length &&
      'Redacted pages ' + pageRanges(file.pdfCoverage.redacted),
  ]
    .filter(Boolean)
    .join(' · ');
}

function RecordingChecks({
  file,
  open,
}: {
  file: LibraryFile;
  open?: (file: LibraryFile, locator?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<RecordingCheck[]>();
  const [gaps, setGaps] = useState(false);
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (!expanded || !file.projectId) return;
    let live = true;
    setItems(undefined);
    setPage(0);
    window.ordinRecordings
      ?.state(file.projectId, file.id, 'checks')
      .then(r => {
        if (live) setItems(r.ok ? (r.value?.checks ?? []) : []);
      })
      .catch(() => {
        if (live) setItems([]);
      });
    return () => {
      live = false;
    };
  }, [
    expanded,
    file.id,
    file.projectId,
    file.updatedAt,
    file.recordingProgress?.done,
  ]);
  const shown = gaps
    ? items?.filter(
        i =>
          i.reason ||
          i.result === 'failed' ||
          i.result === 'pending' ||
          i.result === 'uncertain'
      )
    : items;
  const clock = (at: number) =>
    playbackClock(at) +
    (Math.round(at * 1000) % 1000
      ? '.' + String(Math.round(at * 1000) % 1000).padStart(3, '0')
      : '');
  return (
    <details
      className="ordin-checks"
      onToggle={e => setExpanded(e.currentTarget.open)}
    >
      <summary>Audio intervals and frame samples</summary>
      {expanded &&
        (!shown ? (
          <p role="status">Reading saved checks…</p>
        ) : !items?.length ? (
          <p>Check details unavailable.</p>
        ) : (
          <>
            <label>
              <input
                type="checkbox"
                checked={gaps}
                onChange={e => {
                  setGaps(e.target.checked);
                  setPage(0);
                }}
              />{' '}
              Only gaps and source notes
            </label>
            {!shown.length && <p>No gaps in the planned checks.</p>}
            {shown.slice(page * 20, page * 20 + 20).map(i => {
              const start = clock(i.start);
              const label =
                (i.mode === 'audio' ? 'Audio ' : 'Frame at ') + start;
              return (
                <button
                  className="ordin-coverage-gap"
                  type="button"
                  key={i.stream + '/' + i.start}
                  disabled={!open}
                  onClick={() => open?.(file, label + ' · Track ' + i.stream)}
                >
                  {label}
                  {i.mode === 'audio' ? '–' + clock(i.start + i.seconds) : ''} ·
                  Track {i.stream} ·{' '}
                  {i.result === 'frame'
                    ? 'sampled'
                    : i.result === 'no-speech'
                      ? 'no speech result'
                      : i.result}
                  {i.reason ? ' · ' + i.reason : ''}
                </button>
              );
            })}
            {shown.length > 20 && (
              <div>
                <button
                  type="button"
                  className="o-btn"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </button>
                {page + 1} of {Math.ceil(shown.length / 20)}
                <button
                  type="button"
                  className="o-btn"
                  disabled={20 * (page + 1) >= shown.length}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        ))}
    </details>
  );
}

export function CaseCoverage({
  projectId,
  files: inputs,
  onOpen,
}: {
  projectId: string;
  files: LibraryFile[];
  /** Opens a file named in the gap list. */
  onOpen?: (file: LibraryFile, locator?: string) => void;
}) {
  const files = inputs.filter(file => file.projectId === projectId);
  const [details, setDetails] = useState(false);
  const [limit, setLimit] = useState(25);
  const recordingKey =
    projectId +
    '/' +
    files
      .filter(file => isRecordingName(file.name))
      .map(file =>
        [
          file.id,
          file.updatedAt,
          file.sha256 ?? '',
          file.recordingProgress?.done,
          file.recordingProgress?.total,
        ].join(':')
      )
      .join('|');
  const recordingCache = useRef<
    { key: string; value: LibraryFile[] } | undefined
  >(undefined);
  if (!recordingCache.current || recordingCache.current.key !== recordingKey)
    recordingCache.current = {
      key: recordingKey,
      value: files.filter(file => isRecordingName(file.name)),
    };
  const recordings = recordingCache.current.value;
  const [saved, setRows] = useState<Record<string, RecordingRow>>({});
  const rows: Record<string, RecordingRow> = {};
  for (const file of recordings)
    if (saved[file.id]?.file === file) rows[file.id] = saved[file.id];
  const [inspecting, setInspecting] = useState(false);
  useEffect(() => {
    setLimit(25);
    setDetails(false);
  }, [projectId]);
  useEffect(() => {
    setRows({});
    const api = window.ordinRecordings;
    if (!api || !recordings.length) {
      setInspecting(false);
      return;
    }
    let current = true;
    setInspecting(true);
    const inspectAll = async () => {
      for (const file of recordings) {
        try {
          // Viewing coverage must not start a new full-length video scan.
          const result = await (api.state?.(projectId, file.id) ??
            api.inspect(projectId, file.id));
          if (!current) return;
          setRows(previous => ({
            ...previous,
            [file.id]: result.ok
              ? { file, state: result.value ?? undefined }
              : { file, error: result.error },
          }));
        } catch {
          if (current)
            setRows(previous => ({
              ...previous,
              [file.id]: { file, error: 'Could not inspect this recording.' },
            }));
        }
      }
      if (current) setInspecting(false);
    };
    inspectAll().catch(() => {});
    return () => {
      current = false;
    };
  }, [projectId, recordings]);

  const textCounts: TextCounts = {
    document: { total: 0, searchable: 0 },
    scan: { total: 0, searchable: 0 },
    spreadsheet: { total: 0, searchable: 0 },
  };
  const unreadableFiles: LibraryFile[] = [];
  const unsearchableFiles: LibraryFile[] = [];
  const incompletePdfs: {
    file: LibraryFile;
    pages: string;
    locator: string;
  }[] = [];
  const pendingReview: LibraryFile[] = [];
  const indexRebuilds: string[] = [];
  for (const file of files) {
    if (isRecordingName(file.name)) continue;
    const row = textCounts[category(file)];
    row.total += 1;
    // A PDF counts as searchable only once every page is.
    let pdfUnfinished = false;
    let hasGaps = false;
    if (file.pdfCoverage) {
      const omitted = omittedPdfPages(file.pdfCoverage);
      hasGaps = omitted.length > 0;
      if (hasGaps && file.sourceStatus !== 'failed')
        incompletePdfs.push({
          file,
          pages: pageRanges(omitted),
          locator: 'Page ' + omitted[0][0],
        });
      if (file.pdfCoverage.state === 'indexing') indexRebuilds.push(file.name);
      pdfUnfinished = !!omitted.length || file.pdfCoverage.state !== 'complete';
    }
    if (usesTextIndex(file) && !file.textIndexed) indexRebuilds.push(file.name);
    if (file.sourceStatus === 'failed') {
      if (file.pdfCoverage?.state !== 'indexing') unreadableFiles.push(file);
      continue;
    }
    if (pdfUnfinished) {
      if (!hasGaps && file.pdfCoverage?.state !== 'indexing')
        unsearchableFiles.push(file);
      // Listed above with its missing pages, or still being read.
    } else if (searchable(file)) {
      row.searchable += 1;
      if (file.pdfCoverage?.reviewPages?.length) pendingReview.push(file);
    } else unsearchableFiles.push(file);
  }

  const prepared: LibraryFile[] = [];
  const partial: LibraryFile[] = [];
  const unprepared: LibraryFile[] = [];
  const damaged: LibraryFile[] = [];
  const unknown: LibraryFile[] = [];
  for (const file of recordings) {
    const row = rows[file.id];
    if (row?.error) damaged.push(file);
    else if (!row) unknown.push(file);
    else if (!row.state || row.state.done === 0) unprepared.push(file);
    else if (recordingPending(row.state)) partial.push(file);
    else prepared.push(file);
  }
  const gap = (
    list: LibraryFile[],
    reason: string,
    label: string,
    tone: Gap['tone']
  ) =>
    list.map(file => ({
      file,
      text: `${file.name} — ${reason}`,
      label,
      tone,
    }));
  const missing: Gap[] = [
    ...gap(damaged, 'cannot be read', 'Damaged', 'warning'),
    ...gap(unknown, 'coverage unavailable', 'Unchecked', 'neutral'),
    ...gap(unreadableFiles, 'cannot be read', 'Unreadable', 'warning'),
    ...gap(unprepared, 'not read yet', 'Waiting', 'neutral'),
    ...gap(partial, 'still being read', 'Reading', 'neutral'),
    ...gap(unsearchableFiles, 'not read yet', 'Pending', 'neutral'),
    ...incompletePdfs.map(({ file, pages, locator }) => ({
      file,
      locator,
      text: `${file.name} — some pages are not read yet (${pages})`,
      label: 'Not read',
      tone: 'neutral' as const,
    })),
  ];
  const uniqueIndexRebuilds = [...new Set(indexRebuilds)];
  const loading = inspecting && unknown.length > 0;
  const unreadable = damaged.length + unreadableFiles.length;
  const recordingTotal = recordings.length;
  const tiles = [
    textTile('Documents', textCounts.document),
    textTile('Scans', textCounts.scan),
    textTile('Spreadsheets', textCounts.spreadsheet),
    recordingTotal
      ? {
          label: 'Recordings',
          value: prepared.length,
          total: recordingTotal,
          caption: 'read',
          tone: damaged.length
            ? ('warning' as const)
            : prepared.length < recordingTotal
              ? ('warning' as const)
              : ('success' as const),
        }
      : undefined,
    unreadable
      ? {
          label: 'Unreadable',
          value: unreadable,
          caption: unreadable === 1 ? 'file' : 'files',
          tone: 'warning' as const,
        }
      : undefined,
  ].filter(tile => !!tile);
  return (
    <section
      className="ordin-coverage"
      aria-label="Case coverage and missing evidence"
      aria-busy={loading || undefined}
    >
      <header className="ordin-coverage-head">
        <h3>What Ordin has read</h3>
        <IconButton
          size="16"
          variant="plain"
          icon={<InformationIcon />}
          tooltip={explainer}
          aria-label={explainer}
          className="ordin-coverage-about"
        />
        {!loading &&
          (unreadable ? (
            <span className="o-pill" data-tone="warning">
              {unreadable}{' '}
              {unreadable === 1 ? 'unreadable file' : 'unreadable files'}
            </span>
          ) : missing.length || uniqueIndexRebuilds.length ? (
            <span className="o-pill">Partly read</span>
          ) : files.length ? (
            <span className="ordin-coverage-clear">
              <DoneIcon aria-hidden="true" />
              Everything read
            </span>
          ) : null)}
      </header>
      {loading ? (
        <>
          <p className="ordin-coverage-loading" role="status">
            <span className="o-spinner" aria-hidden="true" />
            Checking what has been read…
          </p>
          <div className="ordin-coverage-tiles" aria-hidden="true">
            {[0, 1, 2].map(key => (
              <div key={key} className="ordin-coverage-tile">
                <span className="o-skeleton" style={{ width: '50%' }} />
                <span
                  className="o-skeleton"
                  style={{ width: '35%', height: 18 }}
                />
                <span className="o-skeleton" style={{ height: 3 }} />
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="o-visually-hidden">
            Searchable text: documents {textCounts.document.searchable} of{' '}
            {textCounts.document.total}; scans {textCounts.scan.searchable} of{' '}
            {textCounts.scan.total}; spreadsheets{' '}
            {textCounts.spreadsheet.searchable} of{' '}
            {textCounts.spreadsheet.total}.
            {incompletePdfs.length
              ? ' Incomplete PDF page coverage: ' +
                incompletePdfs.length +
                (incompletePdfs.length === 1 ? ' PDF.' : ' PDFs.')
              : ''}
          </p>
          <p className="o-visually-hidden">
            Recordings: {prepared.length} read, {partial.length} partly read,{' '}
            {unprepared.length} not read.
          </p>
          <p className="o-visually-hidden">
            Unreadable or damaged files: {unreadable}.
          </p>
          {tiles.length ? (
            <div className="ordin-coverage-tiles" aria-hidden="true">
              {tiles.map(tile => (
                <div
                  key={tile.label}
                  className="ordin-coverage-tile"
                  data-tone={tile.tone}
                >
                  <span className="ordin-coverage-label">{tile.label}</span>
                  <span className="ordin-coverage-figure">
                    <strong>{tile.value}</strong>
                    {tile.total !== undefined && <span>/{tile.total}</span>}
                    <span>{tile.caption}</span>
                  </span>
                  {tile.total !== undefined && (
                    <span className="ordin-coverage-bar">
                      <span
                        style={{
                          width: `${(tile.value / tile.total) * 100}%`,
                        }}
                      />
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="ordin-coverage-empty">
              No files yet. This fills in once you add the discovery.
            </p>
          )}
          {!!uniqueIndexRebuilds.length && (
            <p
              className="o-callout ordin-coverage-rebuild"
              data-tone="info"
              role="status"
              title="Search index rebuild: saved citations and linked originals open immediately; whole-case search indexes may still be rebuilding in the background."
            >
              <span className="o-spinner" aria-hidden="true" />
              Search index rebuilding for {uniqueIndexRebuilds.length} file
              {uniqueIndexRebuilds.length === 1 ? '' : 's'}. Saved citations and
              originals still open.
            </p>
          )}
          {missing.length > 0 && (
            <div className="ordin-coverage-gaps">
              <h4 className="o-visually-hidden">
                Files Ordin could not read fully
              </h4>
              <ul>
                {missing.map(item => (
                  <li key={item.file.id}>
                    <button
                      type="button"
                      className="ordin-coverage-gap"
                      disabled={!onOpen}
                      onClick={() =>
                        onOpen?.(
                          item.file,
                          item.locator ??
                            issueLocator(rows[item.file.id]?.state)
                        )
                      }
                    >
                      {item.tone === 'warning' ? (
                        <WarningIcon aria-hidden="true" data-tone={item.tone} />
                      ) : (
                        <InformationIcon
                          aria-hidden="true"
                          data-tone="neutral"
                        />
                      )}
                      <span
                        className="ordin-coverage-gap-text"
                        title={item.text}
                      >
                        {item.text}
                      </span>
                      <span className="o-pill" data-tone={item.tone}>
                        {item.label}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {files.length > 0 && (
            <details
              className="ordin-coverage-gaps ordin-coverage-notes"
              key={projectId}
              onToggle={event => setDetails(event.currentTarget.open)}
            >
              <summary>
                File by file · {files.length}{' '}
                {files.length === 1 ? 'file' : 'files'}
              </summary>
              {details && (
                <>
                  <ul>
                    {files.slice(0, limit).map(file => {
                      const row = rows[file.id];
                      const failed = file.pdfCoverage?.failedPages?.[0];
                      const locator = failed
                        ? 'Page ' + failed
                        : issueLocator(row?.state);
                      return (
                        <li key={file.id}>
                          <button
                            type="button"
                            className="ordin-coverage-gap"
                            disabled={!onOpen}
                            onClick={() => onOpen?.(file, locator)}
                          >
                            <InformationIcon
                              aria-hidden="true"
                              data-tone="neutral"
                            />
                            <span className="ordin-coverage-gap-text">
                              {file.name}
                              <span className="ordin-coverage-detail">
                                {coverageLine(file, row)}
                              </span>
                            </span>
                          </button>
                          {row?.state && window.ordinRecordings?.state && (
                            <RecordingChecks file={file} open={onOpen} />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {limit < files.length && (
                    <button
                      type="button"
                      className="o-btn"
                      onClick={() => setLimit(limit + 25)}
                    >
                      Show more · {files.length - limit} remaining
                    </button>
                  )}
                </>
              )}
            </details>
          )}
          {pendingReview.length > 0 && (
            <details className="ordin-coverage-gaps ordin-coverage-notes">
              <summary>
                Source notes · {pendingReview.length}{' '}
                {pendingReview.length === 1 ? 'PDF' : 'PDFs'}
              </summary>
              <p>
                These pages were read. Some words or numbers were unclear, or
                two readings differed. Check the original before quoting. Select
                a file to open the first listed page.
              </p>
              <ul>
                {pendingReview.map(file => {
                  const pages = file.pdfCoverage?.reviewPages;
                  if (!pages?.length) return null;
                  const text =
                    file.name +
                    ' — ' +
                    (pages.length === 1 ? 'page ' : 'pages ') +
                    pages.join(', ');
                  return (
                    <li key={file.id}>
                      <button
                        type="button"
                        className="ordin-coverage-gap"
                        disabled={!onOpen}
                        onClick={() => onOpen?.(file, 'Page ' + pages[0])}
                      >
                        <InformationIcon
                          aria-hidden="true"
                          data-tone="neutral"
                        />
                        <span className="ordin-coverage-gap-text" title={text}>
                          {text}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

const explainer =
  'This shows what Ordin has read and can search. Notes flag words it was unsure about. For video, Ordin looks at a picture every few seconds, not every moment.';

type Gap = {
  file: LibraryFile;
  locator?: string;
  text: string;
  label: string;
  tone: 'warning' | 'neutral';
};

function textTile(
  label: string,
  counts: { total: number; searchable: number }
) {
  if (!counts.total) return undefined;
  return {
    label,
    value: counts.searchable,
    total: counts.total,
    caption: 'read',
    tone:
      counts.searchable === counts.total
        ? ('success' as const)
        : ('warning' as const),
  };
}
