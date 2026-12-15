import './document-inspector.css';

import { IconButton } from '@affine/component/ui/button';
import {
  delimitedDelimiter,
  type DiscoveryContent,
  type DiscoveryFile,
  type DocumentHistoryEntry,
  type DocumentReading,
  isPlainTextExhibit,
  isTextLineLocator,
  isTextRowLocator,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  CloseIcon,
  CommentIcon,
  DownloadIcon,
  EditIcon,
  InformationIcon,
  InvisibleIcon,
  MoreHorizontalIcon,
  OpenInNewIcon,
  SearchIcon,
} from '@blocksuite/icons/rc';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import { FileViewContext } from '../file-view';
import { isUnconfirmedSpeech, unconfirmedSpeechNotice } from '../speech-lead';
import { fileReadiness } from '../ui/file-readiness';
import { FileKindIcon, plainKindLabel, SegTabs, Status } from '../ui/kit';
import type { EvidenceMark, LibraryFile } from '../workspace-state';
import { fileSize } from './common';
import { csvRows } from './delimited-text';
import { DocumentFind, type DocumentMatch } from './document-find';
import { IndexedTextReader } from './indexed-text-reader';
import {
  OriginalViewer,
  sourceLocation,
  viewedSeconds,
  type ViewerChrome,
  ViewerChromeContext,
  viewerKind,
} from './original-viewer';
import { PhoneConversation } from './phone-conversation';
import { useMatterStatus } from './processing-detail';
import { RedactedPdfExport } from './redacted-pdf-export';
import { RelinkOriginal } from './relink-original';
import { plainLocator, sourceLabel } from './source-label';

/** One plainly named entry in the file's "More" menu. */
export type PaneAction = {
  id: string;
  label: string;
  /** One short line that says what will happen. */
  hint?: string;
  icon: ReactNode;
  disabled?: boolean;
  /** Receives the More button, so focus can return to it afterwards. */
  onSelect: (trigger: HTMLButtonElement | null) => void;
};

type Props = {
  file: LibraryFile;
  locator?: string;
  locationRevision?: number;
  mediaActive?: boolean;
  /** Start playing a recording at the location. */
  autoplay?: boolean;
  pinpoint?: string;
  pinpointQuotes?: string[];
  onViewedLocator?: (fileId: string, locator: string) => void;
  evidenceMarks?: EvidenceMark[];
  onSaveMark?: (mark: EvidenceMark) => void;
  onProcessed: (file: DiscoveryFile) => void;
  /** Shows a close button in the header; the dock closes from its own bar. */
  onClose?: () => void;
  /** Starts a chat that answers from this file only. */
  onChatAboutFile?: () => void;
  /** The chat about this file, shown under it while it is open. */
  sourceChat?: ReactNode;
  /** Shown just above the document, such as the text a citation relied on. */
  banner?: ReactNode;
  /** Entries the surrounding pane adds to this file's More menu. */
  moreActions?: PaneAction[];
};
/** What kind of file this is, in the words a lawyer would use. */
function plainType(file: LibraryFile) {
  if (file.sourceFormat === 'docx') return 'Word document';
  if (file.sourceFormat === 'spreadsheet') return 'Spreadsheet';
  if (file.sourceFormat === 'text') return 'Text file';
  return plainKindLabel(file.name);
}
function useSourceText(file: LibraryFile, enabled: boolean) {
  const [data, setData] = useState<DiscoveryContent>(),
    [issue, setIssue] = useState(''),
    [originalState, setOriginalState] = useState<
      'changed' | 'unavailable' | undefined
    >(),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const api = window.ordinDiscovery;
    if (!api || !file.projectId) {
      setIssue('The text of this file is not available here.');
      return;
    }
    let live = true;
    setIssue('');
    setOriginalState(undefined);
    setData(undefined);
    void api
      .read(file.projectId, file.id)
      .then(result => {
        if (!live) return;
        if (
          result.ok &&
          result.value.projectId === file.projectId &&
          result.value.id === file.id
        )
          setData(result.value);
        else {
          setOriginalState(!result.ok ? result.originalState : undefined);
          setIssue(
            !result.ok && result.originalState
              ? result.error
              : 'Ordin could not open the text of this file.'
          );
        }
      })
      .catch(() => {
        if (live) setIssue('Ordin could not open the text of this file.');
      });
    return () => {
      live = false;
    };
  }, [file.id, file.projectId, file.updatedAt, retry, enabled]);
  return { data, issue, originalState, retry: () => setRetry(n => n + 1) };
}
// Exact pinpoint within a passage, honestly derived: the character offsets
// recorded by retrieval when the locator has them, else the saved excerpt when
// it matches the passage exactly once. An absent or ambiguous match yields no
// pinpoint rather than a fabricated one.
export function pinpointRange(
  text: string,
  locator: string | undefined,
  excerpt: string | undefined,
  passageLocator?: string,
  quotes?: string[]
): { start: number; end: number } | undefined {
  // The pinpoint belongs to the passage the citation refers to. After the
  // reader switches sections the same offsets or excerpt must not mark
  // unrelated words as cited evidence.
  if (locator && passageLocator) {
    const base = locator.replace(/, characters \d+–\d+$/, '');
    if (base !== passageLocator) return;
  }
  const offsets = locator && /, characters (\d+)–(\d+)$/.exec(locator);
  if (offsets) {
    const start = Number(offsets[1]) - 1;
    const end = Number(offsets[2]);
    if (start >= 0 && end > start && end <= text.length) return { start, end };
  }
  // Exact-once matches only, most specific first: the reply's quoted wording
  // for this citation pinpoints a line inside a broad passage; the saved
  // excerpt is the fallback. Anything absent or repeated stays unmarked.
  const exactOnce = (candidate: string | undefined) => {
    if (!candidate) return;
    const wanted = candidate.trim();
    if (wanted.length < 8) return;
    // A candidate spanning nearly the whole passage is not a pinpoint.
    if (wanted.length >= text.trim().length * 0.9) return;
    const first = text.indexOf(wanted);
    if (first < 0 || first !== text.lastIndexOf(wanted)) return;
    return { start: first, end: first + wanted.length };
  };
  for (const quote of quotes ?? []) {
    const range = exactOnce(quote);
    if (range) return range;
  }
  return exactOnce(excerpt);
}

function ReadingDetails({
  onProcessed,
  file,
  reading,
  page,
}: {
  file: LibraryFile;
  onProcessed: Props['onProcessed'];
  reading: DocumentReading;
  page?: number;
}) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<DocumentHistoryEntry[]>();
  const [error, setError] = useState('');
  const api = window.ordinDiscovery?.readDocumentHistory;
  const review = window.ordinDiscovery?.reviewDocumentReading;
  const [reviewing, setReviewing] = useState(false);
  const [confirmed, setConfirmed] = useState(
    reading.review?.decision === 'confirmed'
  );
  useEffect(
    () => setConfirmed(reading.review?.decision === 'confirmed'),
    [reading.review?.decision]
  );
  async function recordReview() {
    if (!file.projectId || !review || reviewing) return;
    setReviewing(true);
    setError('');
    try {
      const result = await review(
        file.projectId,
        file.id,
        page,
        reading.readingId,
        confirmed ? 'pending' : 'confirmed'
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (
        result.value.id !== file.id ||
        result.value.projectId !== file.projectId
      ) {
        setError(
          'This text changed while you were looking at it. Open the file again and check it once more.'
        );
        return;
      }
      onProcessed(result.value);
      setConfirmed(!confirmed);
      setEntries(undefined);
    } catch {
      setError('Ordin could not save that. Open this page again and retry.');
    } finally {
      setReviewing(false);
    }
  }
  useEffect(() => {
    if (!open || !api || !file.projectId || entries) return;
    let current = true;
    setError('');
    void api(file.projectId, file.id, page)
      .then(result => {
        if (!current) return;
        if (result.ok) setEntries(result.value);
        else setError(result.error);
      })
      .catch(() => {
        if (current)
          setError(
            'Ordin could not load the earlier readings. Close this and open it again to retry.'
          );
      });
    return () => {
      current = false;
    };
  }, [open, api, file.projectId, file.id, page, entries]);
  return (
    <>
      {reading.state !== 'machine' && (
        <p className="odi-pinpoint-note" role="note" data-tone="warning">
          {reading.state === 'conflict'
            ? 'Ordin read this twice and the two readings disagree.'
            : 'Ordin is not sure it read this correctly.'}{' '}
          {confirmed
            ? 'You marked it as checked against the original.'
            : 'Check the original before you quote it.'}{' '}
          {reading.reasons?.join(' ')}
        </p>
      )}
      <details
        className="odi-fold odi-reading"
        onToggle={event => setOpen(event.currentTarget.open)}
      >
        <summary>How Ordin read this</summary>
        <div className="odi-fold-body">
          <p>
            Read {new Date(reading.processedAt).toLocaleString()} with{' '}
            {reading.model} · {reading.provider} · {reading.promptVersion}
          </p>
          {reading.originalSha256 && (
            <p>
              Fingerprint of the original (SHA-256) · {reading.originalSha256}
            </p>
          )}
          {review && (
            <button
              type="button"
              className="o-btn"
              disabled={reviewing}
              onClick={() => void recordReview()}
            >
              {confirmed
                ? 'Undo confirmation'
                : 'Confirm checked against original'}
            </button>
          )}
          {error && <p role="status">{error}</p>}
          {open && !entries && !error && (
            <p>
              {api
                ? 'Loading earlier readings…'
                : 'Earlier readings cannot be shown in this window.'}
            </p>
          )}
          {entries?.map(item => (
            <details key={item.reading.readingId}>
              <summary>
                {item.reading.model} ·{' '}
                {new Date(item.reading.processedAt).toLocaleString()} ·{' '}
                {item.reading.state}
              </summary>
              {item.passages.map((part, index) => (
                <p key={index}>{part.text}</p>
              ))}
              {item.comparison && <p>Other reading · {item.comparison}</p>}
            </details>
          ))}
          {entries?.length === 0 && <p>There are no earlier readings.</p>}
        </div>
      </details>
    </>
  );
}

/** A warning card with a plain title, what happened and what to do next. */
function TextIssue({
  issue,
  originalState,
  retry,
  file,
}: {
  issue: string;
  originalState?: 'changed' | 'unavailable';
  retry: () => void;
  file: LibraryFile;
}) {
  return (
    <div className="odi-empty odi-empty-card">
      <span className="odi-empty-icon" aria-hidden="true">
        !
      </span>
      <h3>
        {originalState === 'changed'
          ? 'This file has changed since it was added'
          : originalState === 'unavailable'
            ? 'Ordin cannot find this file'
            : 'The text could not be opened'}
      </h3>
      <p role="status">{issue}</p>
      <div className="odi-empty-actions">
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          onClick={retry}
        >
          Try again
        </button>
        {!!originalState && <RelinkOriginal file={file} onRelinked={retry} />}
      </div>
    </div>
  );
}

function DocumentText({
  onProcessed,
  data,
  issue,
  originalState,
  retry,
  file,
  locator,
  revision,
  csv,
  pinpoint,
  pinpointQuotes,
  onSelectLocator,
  match,
}: {
  match?: DocumentMatch;
  onProcessed: Props['onProcessed'];
  onSelectLocator?: (locator: string) => void;
  data?: DiscoveryContent;
  issue: string;
  originalState?: 'changed' | 'unavailable';
  retry: () => void;
  file: LibraryFile;
  locator?: string;
  revision?: number;
  csv: boolean;
  pinpoint?: string;
  pinpointQuotes?: string[];
}) {
  const [index, setIndex] = useState(0);
  const [raw, setRaw] = useState(false);
  const scroll = useRef<HTMLElement>(null);
  const passage = data?.passages[index];
  const rows = useMemo(() => {
    if (!csv || !passage) return;
    const current = csvRows(passage.text);
    if (!current || index === 0) return current;
    const first = csvRows(data?.passages[0]?.text ?? '');
    if (first?.[0].length === current[0].length) return current;
    return undefined;
  }, [csv, data, index, passage]);
  useEffect(() => {
    if (!data) return;
    const hitIndex = match?.source?.index;
    let next =
      hitIndex !== undefined &&
      match?.locator === locator &&
      data.passages[hitIndex]?.locator === locator
        ? hitIndex
        : data.passages.findIndex(p => p.locator === locator);
    if (next < 0 && locator)
      next = data.passages.findIndex(p =>
        locator.startsWith(p.locator + ', characters ')
      );
    if (next < 0 && locator && /\bpage\s+\d+/i.test(locator))
      next = data.passages.findIndex(
        p =>
          /\bpage\s+\d+/i.test(p.locator) &&
          sourceLocation(p.locator).page === sourceLocation(locator).page
      );
    setIndex(next < 0 && !/\bpage\s+\d+/i.test(locator ?? '') ? 0 : next);
  }, [data, locator, revision, match]);
  const range = useMemo(() => {
    if (!passage || rows) return;
    if (
      match?.source &&
      match.source.index === index &&
      match.locator === passage.locator &&
      match.locator === locator
    ) {
      const start = match.source.start;
      const end = start + match.text.length;
      if (passage.text.slice(start, end) === match.text) return { start, end };
    }
    return pinpointRange(
      passage.text,
      locator,
      pinpoint,
      passage.locator,
      pinpointQuotes
    );
  }, [passage, rows, locator, pinpoint, pinpointQuotes, index, match]);
  const marked = useRef<HTMLElement>(null);
  useEffect(() => {
    if (marked.current) marked.current.scrollIntoView({ block: 'center' });
    else if (scroll.current) scroll.current.scrollTop = 0;
  }, [index, data, revision, range]);
  if (issue)
    return (
      <TextIssue
        issue={issue}
        originalState={originalState}
        retry={retry}
        file={file}
      />
    );
  if (!data)
    return (
      <p className="odi-loading" role="status">
        <span className="o-spinner" aria-hidden="true" />
        Opening the text…
      </p>
    );
  if (!passage && !data.passages.length)
    return (
      <div className="odi-empty">
        <h3>No text to show</h3>
        <p>Ordin found no words it could read in this file.</p>
        {file.originalStorage === 'linked' &&
          file.sourceStatus === 'failed' && (
            <RelinkOriginal file={file} onRelinked={retry} />
          )}
      </div>
    );
  const parts = data.passages;
  const show = (next: number) => {
    setIndex(next);
    onSelectLocator?.(parts[next].locator);
  };
  return (
    <section className="odi-view odi-doctext" aria-label="Text of this file">
      {(parts.length > 1 || !passage || rows) && (
        <div className="odi-readbar">
          {(parts.length > 1 || !passage) && (
            <div
              className="odi-pager"
              role="group"
              aria-label="Parts of this file"
            >
              <IconButton
                aria-label="Previous part"
                tooltip="Previous part"
                icon={<ArrowLeftSmallIcon />}
                disabled={index <= 0}
                onClick={() => show(index - 1)}
              />
              <label className="odi-part">
                <span>Showing</span>
                <select
                  className="odi-location odi-select"
                  value={index}
                  onChange={e => show(Number(e.currentTarget.value))}
                >
                  {!passage && (
                    <option disabled value={-1}>
                      {plainLocator(locator)}
                    </option>
                  )}
                  {parts.map((p, n) => (
                    <option key={p.locator} value={n}>
                      {plainLocator(p.locator)}
                    </option>
                  ))}
                </select>
              </label>
              <IconButton
                aria-label="Next part"
                tooltip="Next part"
                icon={<ArrowRightSmallIcon />}
                disabled={index >= parts.length - 1}
                onClick={() => show(index + 1)}
              />
            </div>
          )}
          {rows && (
            <button
              type="button"
              className="o-btn odi-table-toggle"
              data-size="sm"
              onClick={() => setRaw(previous => !previous)}
            >
              {raw ? 'Show as a table' : 'Show as plain text'}
            </button>
          )}
        </div>
      )}
      {!passage ? (
        <div role="status" className="odi-empty">
          <h3>No text for page {sourceLocation(locator).page}</h3>
          <p>
            Ordin has no text for this page. Choose another page above, or
            switch to Original to read the page itself.
          </p>
        </div>
      ) : (
        <article
          className="odi-text odi-text-doc"
          ref={scroll}
          tabIndex={0}
          aria-label={passage.locator + (rows && !raw ? ' table' : '')}
        >
          {rows && !raw ? (
            <table className="odi-source-table">
              <thead>
                <tr>
                  {rows[0].map((_, i) => (
                    <th key={i} scope="col">
                      Column {i + 1}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((value, j) => (
                      <td key={j}>{value}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <>
              {passage.reading && (
                <ReadingDetails
                  onProcessed={onProcessed}
                  key={passage.reading.readingId}
                  reading={passage.reading}
                  file={file}
                  page={
                    viewerKind(file) === 'pdf'
                      ? sourceLocation(passage.locator).page
                      : undefined
                  }
                />
              )}
              {isUnconfirmedSpeech(passage) && (
                <p className="odi-pinpoint-note" data-tone="warning">
                  {unconfirmedSpeechNotice}
                </p>
              )}
              {pinpointQuotes && !range && (
                <p className="odi-pinpoint-note" role="note">
                  This citation points to this whole section. Ordin could not
                  mark the exact words, so read the section through.
                </p>
              )}
              <p>
                {range ? passage.text.slice(0, range.start) : passage.text}
                {range && (
                  <mark ref={marked}>
                    {passage.text.slice(range.start, range.end)}
                  </mark>
                )}
                {range && passage.text.slice(range.end)}
              </p>
            </>
          )}
        </article>
      )}
    </section>
  );
}

/** Everything that is not needed every day, behind one plainly named button. */
function MoreMenu({ items }: { items: PaneAction[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    menu.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')
      ?.focus();
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  if (!items.length) return null;
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = [
      ...(menu.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled)'
      ) ?? []),
    ];
    const at = entries.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      // Close only the menu; the pane's own Escape would close the file.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    const next =
      event.key === 'ArrowDown'
        ? (at + 1) % entries.length
        : event.key === 'ArrowUp'
          ? (at + entries.length - 1) % entries.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? entries.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    entries[next]?.focus();
  };
  return (
    <div className="odi-more">
      <button
        ref={button}
        type="button"
        className="o-btn"
        data-more-button=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="More things you can do with this file"
        onClick={() => setOpen(current => !current)}
      >
        <MoreHorizontalIcon aria-hidden="true" />
        More
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label="More for this file"
          className="odi-menu"
          onKeyDown={onKey}
        >
          {items.map(item => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                item.onSelect(button.current);
              }}
            >
              <span className="odi-menu-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="odi-menu-text">
                <strong>{item.label}</strong>
                {item.hint && <small>{item.hint}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Inspector({
  file,
  locator,
  locationRevision,
  mediaActive = true,
  autoplay,
  pinpoint,
  pinpointQuotes,
  onViewedLocator,
  evidenceMarks,
  onSaveMark,
  onClose,
  onChatAboutFile,
  sourceChat,
  banner,
  moreActions,
  onProcessed,
}: Props) {
  const kind = viewerKind(file),
    hasCopy = !!file.sourceStatus && !!file.projectId;
  const indexedText =
    hasCopy && usesTextIndex(file) && !!window.ordinDiscovery?.textPage;
  // A restored link can have no passages until the original is reconnected.
  // Open the reader so it can verify the link and offer the correct recovery.
  const needsOriginal =
    kind === 'other' &&
    file.originalStorage === 'linked' &&
    file.sourceStatus === 'failed';
  const retainedText =
    hasCopy &&
    (needsOriginal ||
      !!file.passageCount ||
      (indexedText && !file.textIndexed));
  const availableOriginal = hasCopy && kind !== 'other';
  const [reading, setReading] = useState(false),
    [details, setDetails] = useState(false),
    [redacting, setRedacting] = useState(false),
    [saving, setSaving] = useState(false),
    [notice, setNotice] = useState('');
  const [finding, setFinding] = useState(false),
    [matched, setMatched] = useState<{
      locator: string;
      revision: number;
      hit?: DocumentMatch;
    }>();
  const [originalPage, setOriginalPage] = useState<number>();
  const findInput = useRef<HTMLInputElement>(null),
    findButton = useRef<HTMLButtonElement>(null);
  const readerNavigation = useRef(0);
  const shownLocator = matched?.locator ?? locator,
    shownRevision = matched?.revision ?? locationRevision;
  const pagedText =
    (indexedText && !shownLocator) ||
    (hasCopy &&
      !!window.ordinDiscovery?.textPage &&
      (indexedText || isPlainTextExhibit(file)) &&
      (isTextLineLocator(shownLocator) ||
        (indexedText && isTextRowLocator(shownLocator))));
  const showingIndexedText =
    retainedText && pagedText && (!availableOriginal || reading);
  const textReaderKey = JSON.stringify([shownLocator, shownRevision]);
  const [textLocation, setTextLocation] = useState<{
    reader: string;
    locator: string;
  }>();
  const reportTextLocation = useCallback(
    (location?: string) => {
      setTextLocation(
        location ? { reader: textReaderKey, locator: location } : undefined
      );
      if (mediaActive && location) onViewedLocator?.(file.id, location);
    },
    [textReaderKey, mediaActive, onViewedLocator, file.id]
  );
  const reportOriginalPage = useCallback(
    (page: number) => {
      setOriginalPage(page);
      if (mediaActive) onViewedLocator?.(file.id, 'Page ' + page);
    },
    [mediaActive, onViewedLocator, file.id]
  );
  function originalNavigated() {
    readerNavigation.current++;
  }
  const source = useSourceText(
    file,
    retainedText &&
      ((!indexedText && finding) ||
        (!pagedText && (reading || !availableOriginal)))
  );
  const processed = useRef(onProcessed);
  processed.current = onProcessed;
  useEffect(() => {
    if (!indexedText || file.textIndexed || !file.projectId) return;
    let active = true;
    void window.ordinDiscovery
      ?.indexText?.(file.projectId, file.id)
      .then(result => {
        if (active && result.ok) processed.current(result.value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [file.id, file.projectId, file.textIndexed, indexedText]);
  const subtitleLocator =
    kind === 'pdf' && availableOriginal
      ? !reading && originalPage
        ? 'Original page ' + originalPage
        : undefined
      : showingIndexedText
        ? textLocation?.reader === textReaderKey
          ? textLocation.locator
          : undefined
        : shownLocator;
  function jumpToMatch(hit: DocumentMatch) {
    const visual =
      kind === 'pdf'
        ? /\b(?:pages?\s+|p\.\s*)\d+/i.test(hit.locator)
        : kind === 'image' ||
          ((kind === 'audio' || kind === 'video') &&
            /\d{1,3}:[0-5]\d/.test(hit.locator));
    setReading(current => !visual || (kind === 'pdf' && current));
    setMatched(old => ({
      locator: hit.locator,
      hit,
      revision: (old?.revision ?? locationRevision ?? 0) + 1,
    }));
  }
  function openFind() {
    setFinding(true);
    findInput.current?.focus();
    findInput.current?.select();
  }
  function closeFind() {
    setFinding(false);
    findButton.current?.focus();
  }
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    readerNavigation.current++;
    setReading(false);
    setMatched(undefined);
  }, [locator, locationRevision]);
  async function save() {
    const native = window.ordinDiscovery?.saveOriginal;
    if (!file.projectId || !native || saving) return;
    setSaving(true);
    setNotice('');
    try {
      const result = await native(file.projectId, file.id);
      if (live.current)
        setNotice(
          result.ok ? (result.value ? 'Copy saved.' : '') : result.error
        );
    } catch {
      if (live.current)
        setNotice(
          'Ordin could not save the copy. Choose a folder you are allowed to save in.'
        );
    } finally {
      if (live.current) setSaving(false);
    }
  }
  async function openElsewhere() {
    if (!file.projectId) return;
    setNotice('');
    try {
      const result = await window.ordinDiscovery?.openPdf?.(
        file.projectId,
        file.id
      );
      if (live.current && result && !result.ok) setNotice(result.error);
    } catch {
      if (live.current)
        setNotice('Ordin could not open this PDF in another app.');
    }
  }
  const type = plainType(file);
  const passageLocator =
    kind === 'pdf' &&
    originalPage &&
    (!shownLocator || sourceLocation(shownLocator).page !== originalPage)
      ? 'Page ' + originalPage
      : shownLocator;
  const viewedPassageLocator =
    kind === 'pdf' && availableOriginal && originalPage
      ? 'Page ' + originalPage
      : showingIndexedText && textLocation?.reader === textReaderKey
        ? textLocation.locator
        : undefined;
  const markLocator =
    viewedPassageLocator || shownLocator || subtitleLocator || 'Document';
  const fileView = useCallback(
    () => ({
      projectId: file.projectId ?? '',
      fileId: file.id,
      locator: markLocator,
      page: kind === 'pdf' ? sourceLocation(markLocator).page : undefined,
      seconds:
        kind === 'audio' || kind === 'video'
          ? reading && /\d:\d/.test(markLocator)
            ? sourceLocation(markLocator).seconds
            : (viewedSeconds(file.projectId ?? '', file.id) ??
              sourceLocation(shownLocator).seconds)
          : undefined,
    }),
    [file.projectId, file.id, markLocator, kind, reading, shownLocator]
  );
  const mark = evidenceMarks?.find(
    item => item.fileId === file.id && item.locator === markLocator
  );
  const noteField = useRef<HTMLTextAreaElement>(null);
  const focusNewNote = useRef(false);
  const saveMark = (note = mark?.note ?? '') => {
    if (!onSaveMark) return;
    const now = Date.now();
    onSaveMark({
      id: mark?.id ?? crypto.randomUUID(),
      fileId: file.id,
      locator: markLocator,
      note,
      createdAt: mark?.createdAt ?? now,
      updatedAt: now,
    });
  };
  // A note asked for with the button is ready to type in as soon as it shows.
  useEffect(() => {
    if (!mark || !focusNewNote.current) return;
    focusNewNote.current = false;
    noteField.current?.focus();
  }, [mark]);

  // The chat opens under the file, which may be below the fold of the pane.
  const chatRegion = useRef<HTMLElement>(null);
  const chatOpen = !!sourceChat;
  useEffect(() => {
    if (chatOpen) chatRegion.current?.scrollIntoView?.({ block: 'nearest' });
  }, [chatOpen]);

  const switchId = useId();
  const canSwitch = availableOriginal && retainedText;
  const showsOriginal = availableOriginal && !reading && !redacting;
  // Zoom for a page or photo sits beside the Original / Text switch.
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const viewerChrome = useMemo<ViewerChrome>(
    () => ({
      tools: showsOriginal ? tools : null,
      redactElsewhere: true,
    }),
    [showsOriginal, tools]
  );
  const zoomable = availableOriginal && (kind === 'pdf' || kind === 'image');
  // Where in the file the reader is, for files without their own page bar.
  // A page bar or the photo itself already says it for PDFs and photos.
  const where =
    (kind === 'pdf' || kind === 'image') && availableOriginal
      ? undefined
      : plainLocator(subtitleLocator).replace(/, characters \d+–\d+$/, '');
  const pages = kind === 'pdf' ? file.pdfCoverage?.pages : undefined;
  const matter = useMatterStatus(file.projectId);
  const readiness = fileReadiness(file, matter);
  const noteWhere = plainLocator(markLocator);
  const actions: PaneAction[] = [
    {
      id: 'details',
      label: 'File details',
      hint: details
        ? 'Hide the details shown above the file'
        : 'Its size, where it is kept and how much Ordin has read',
      icon: <InformationIcon />,
      onSelect: () => setDetails(current => !current),
    },
    ...(hasCopy && window.ordinDiscovery?.saveOriginal
      ? [
          {
            id: 'save',
            label: 'Save a copy',
            hint: 'Put a copy of this file in a folder you choose',
            icon: <DownloadIcon />,
            disabled: saving,
            onSelect: () => void save(),
          },
        ]
      : []),
    ...(kind === 'pdf' && availableOriginal && window.ordinDiscovery?.openPdf
      ? [
          {
            id: 'open',
            label: 'Open in another app',
            hint: 'Opens this PDF in the app this computer uses for PDFs',
            icon: <OpenInNewIcon />,
            onSelect: () => void openElsewhere(),
          },
        ]
      : []),
    ...(kind === 'pdf' &&
    availableOriginal &&
    window.ordinDiscovery?.prepareRedactedPdf
      ? [
          {
            id: 'redact',
            label: 'Make a redacted copy',
            hint: 'Black out names or numbers and save a separate PDF',
            icon: <InvisibleIcon />,
            onSelect: () => setRedacting(true),
          },
        ]
      : []),
    ...(moreActions ?? []),
  ];
  return (
    <section
      className="odi-inspector"
      aria-label="Document inspector"
      data-kind={kind}
      onKeyDownCapture={e => {
        if (
          (e.ctrlKey || e.metaKey) &&
          !e.altKey &&
          e.key.toLowerCase() === 'f'
        ) {
          e.preventDefault();
          e.stopPropagation();
          openFind();
        }
      }}
    >
      <header className="odi-head">
        <FileKindIcon name={file.name} />
        <div className="odi-heading">
          <h2 title={file.name}>{file.name}</h2>
          <p className="odi-sub">
            <span>{type}</span>
            {!!pages && (
              <span>{pages === 1 ? '1 page' : pages + ' pages'}</span>
            )}
            {where && <span className="odi-where">{where}</span>}
            {hasCopy ? (
              <Status
                tone={readiness.tone}
                busy={readiness.state === 'reading'}
                title={
                  readiness.state === 'waiting'
                    ? readiness.label
                    : sourceLabel(file)
                }
              >
                {readiness.label}
              </Status>
            ) : (
              <Status>Listed only</Status>
            )}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            className="o-btn odi-close"
            data-size="sm"
            aria-label="Close document inspector"
            onClick={onClose}
          >
            <CloseIcon aria-hidden="true" />
            Close
          </button>
        )}
      </header>
      <div className="odi-actions" role="toolbar" aria-label="File actions">
        <button
          ref={findButton}
          type="button"
          className="o-btn"
          data-document-find=""
          aria-label="Find in this file"
          aria-expanded={finding}
          title="Find a word or phrase in this file (Ctrl+F)"
          onClick={() => (finding ? closeFind() : openFind())}
        >
          <SearchIcon aria-hidden="true" />
          Find
        </button>
        {onChatAboutFile && (
          <button
            type="button"
            className="o-btn odi-file-chat"
            aria-pressed={!!sourceChat}
            title={
              sourceChat
                ? 'Close the chat about this file'
                : 'Ask Ordin a question about ' +
                  file.name +
                  '. The chat opens under the file.'
            }
            onClick={onChatAboutFile}
          >
            <CommentIcon aria-hidden="true" />
            Ask about this file
          </button>
        )}
        {onSaveMark &&
          (mark ? (
            <button
              type="button"
              className="o-btn odi-note-btn"
              aria-pressed="true"
              title={'Go to your note on ' + noteWhere}
              onClick={() => noteField.current?.focus()}
            >
              <EditIcon aria-hidden="true" />
              Your note
            </button>
          ) : (
            <button
              type="button"
              className="o-btn odi-note-btn"
              title={'Write a note about ' + noteWhere}
              onClick={() => {
                focusNewNote.current = true;
                saveMark();
              }}
            >
              <EditIcon aria-hidden="true" />
              Add a note
            </button>
          ))}
        <MoreMenu items={actions} />
      </div>
      {finding && (
        <DocumentFind
          input={findInput}
          data={source.data}
          issue={source.issue}
          indexedFile={
            indexedText && file.projectId
              ? { projectId: file.projectId, fileId: file.id }
              : undefined
          }
          hasText={retainedText}
          readerNavigation={readerNavigation}
          onMatch={jumpToMatch}
          onClose={closeFind}
        />
      )}
      {details && (
        <section className="odi-details" aria-label="File details">
          <header>
            <h3>File details</h3>
            <IconButton
              icon={<CloseIcon />}
              aria-label="Close file details"
              tooltip="Close file details"
              onClick={() => setDetails(false)}
            />
          </header>
          <dl>
            <dt>Kind</dt>
            <dd>{type}</dd>
            <dt>Size</dt>
            <dd>{fileSize(file.size)}</dd>
            <dt>Kept</dt>
            <dd>
              {file.originalStorage === 'linked'
                ? 'On this computer, where it already was. Ordin reads it from there.'
                : hasCopy
                  ? 'A copy is kept inside Ordin.'
                  : 'Listed only. The file itself was not added.'}
            </dd>
            <dt>Reading</dt>
            <dd>{hasCopy ? readiness.label : 'Not read'}</dd>
            <dd>{sourceLabel(file)}</dd>
            {file.coverageNotes?.map(note => (
              <dd key={note}>{note}</dd>
            ))}
          </dl>
        </section>
      )}
      {notice && (
        <p className="odi-notice" role="status">
          {notice}
        </p>
      )}
      {onSaveMark && mark && (
        <section className="odi-mark" aria-label="Your note" data-marked="">
          <strong className="odi-mark-title">
            <span className="odi-mark-flag" aria-hidden="true" />
            Your note
            <span className="odi-mark-where">{plainLocator(mark.locator)}</span>
          </strong>
          <textarea
            ref={noteField}
            aria-label={`Note on ${mark.locator}`}
            value={mark.note}
            rows={2}
            placeholder="Write why this matters…"
            onChange={event => saveMark(event.currentTarget.value)}
          />
          <span className="odi-mark-hint">
            Saved with this case as you type.
          </span>
        </section>
      )}
      {banner}
      {redacting && file.projectId && (
        <section className="odi-task" aria-label="Make a redacted copy">
          <header className="odi-task-head">
            <h3>Make a redacted copy</h3>
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={() => setRedacting(false)}
            >
              <ArrowLeftSmallIcon aria-hidden="true" />
              Back to the file
            </button>
          </header>
          <RedactedPdfExport
            projectId={file.projectId}
            fileId={file.id}
            fileName={file.name}
          />
        </section>
      )}
      {(canSwitch || zoomable) && (
        <div className="odi-viewrow" hidden={redacting}>
          {canSwitch && (
            <SegTabs
              label="Document view"
              size="sm"
              idPrefix={switchId}
              value={reading ? 'text' : 'original'}
              onChange={value => setReading(value === 'text')}
              options={[
                { value: 'original', label: 'Original' },
                { value: 'text', label: 'Text' },
              ]}
            />
          )}
          <div className="odi-view-tools" ref={setTools} />
        </div>
      )}
      <div
        className="odi-content"
        id={switchId + '-panel'}
        role={canSwitch ? 'tabpanel' : undefined}
        aria-labelledby={
          canSwitch
            ? switchId + '-tab-' + (reading ? 'text' : 'original')
            : undefined
        }
        hidden={redacting}
      >
        <ViewerChromeContext.Provider value={viewerChrome}>
          {availableOriginal && (!reading || kind === 'pdf') && (
            <div style={{ display: reading ? 'none' : 'contents' }}>
              <OriginalViewer
                file={file}
                matter={matter}
                locator={shownLocator}
                locationRevision={shownRevision}
                mediaActive={mediaActive}
                autoplay={autoplay}
                onProcessed={onProcessed}
                onPageChange={reportOriginalPage}
                onNavigate={originalNavigated}
              />
            </div>
          )}
        </ViewerChromeContext.Provider>
        {hasCopy ? (
          availableOriginal && !reading ? null : retainedText ? (
            <PhoneConversation
              key={file.id}
              file={file}
              data={source.data}
              locator={shownLocator}
              onSource={location => {
                originalNavigated();
                setMatched(old => ({
                  locator: location,
                  revision: (old?.revision ?? locationRevision ?? 0) + 1,
                }));
                if (mediaActive) onViewedLocator?.(file.id, location);
              }}
            >
              {showingIndexedText && file.projectId ? (
                <IndexedTextReader
                  key={textReaderKey}
                  projectId={file.projectId}
                  file={file}
                  fileId={file.id}
                  locator={shownLocator}
                  rows={!!delimitedDelimiter(file.name)}
                  onLocationChange={reportTextLocation}
                  onNavigate={originalNavigated}
                />
              ) : (
                <DocumentText
                  onProcessed={onProcessed}
                  {...source}
                  file={file}
                  locator={passageLocator}
                  match={finding ? matched?.hit : undefined}
                  onSelectLocator={location => {
                    originalNavigated();
                    setMatched(old => ({
                      locator: location,
                      revision: (old?.revision ?? locationRevision ?? 0) + 1,
                    }));
                    if (kind !== 'pdf' && mediaActive)
                      onViewedLocator?.(file.id, location);
                  }}
                  revision={shownRevision}
                  csv={/\.csv$/i.test(file.name)}
                  pinpoint={pinpoint}
                  pinpointQuotes={pinpointQuotes}
                />
              )}
            </PhoneConversation>
          ) : (
            <div className="odi-empty odi-empty-card">
              <FileKindIcon name={file.name} />
              <h3>Ordin cannot show this kind of file here</h3>
              <p>Save a copy and open it in the app you normally use for it.</p>
              {window.ordinDiscovery?.saveOriginal && (
                <div className="odi-empty-actions">
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="primary"
                    disabled={saving}
                    onClick={() => void save()}
                  >
                    <DownloadIcon aria-hidden="true" />
                    Save a copy
                  </button>
                </div>
              )}
            </div>
          )
        ) : (
          <div className="odi-empty odi-empty-card">
            <FileKindIcon name={file.name} />
            <h3>This file is only listed</h3>
            <p>
              Ordin knows its name but does not have the file itself. Add the
              file to this case to read it here.
            </p>
          </div>
        )}
      </div>
      {sourceChat && (
        <section
          ref={chatRegion}
          className="odi-source-chat"
          aria-label="Questions about this file"
        >
          <header className="odi-chat-head">
            <span className="odi-chat-title">
              <strong>Ask about this file</strong>
              <small>Ordin answers from this file.</small>
            </span>
            {onChatAboutFile && (
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                aria-label="Close chat"
                onClick={onChatAboutFile}
              >
                <CloseIcon aria-hidden="true" />
                Close
              </button>
            )}
          </header>
          <FileViewContext.Provider value={fileView}>
            {sourceChat}
          </FileViewContext.Provider>
        </section>
      )}
    </section>
  );
}
export function DocumentInspector(props: Props) {
  return (
    <Inspector key={props.file.projectId + '/' + props.file.id} {...props} />
  );
}
