import './document-inspector.css';

import { IconButton } from '@affine/component/ui/button';
import {
  type DiscoveryFile,
  type PdfCoverage,
  type PdfPreview,
  pdfProcessedThrough,
} from '@affine/electron/ordin-discovery';
import {
  type MatterPreparationStatus,
  recordingKind,
  type RecordingPlan,
  type RecordingPreviewRequest,
  recordingPreviewSeconds,
  requiresRecordingPreview,
} from '@affine/electron/ordin-recordings';
import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  MinusIcon,
  OpenInNewIcon,
  PlusIcon,
} from '@blocksuite/icons/rc';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { bindPlaybackEnd, recordingRange } from '../recording-range';
import { readingNow } from '../ui/file-readiness';
import { Status } from '../ui/kit';
import type { LibraryFile } from '../workspace-state';
import {
  type CaseMomentFilter,
  momentsShown,
  useCaseMoments,
} from './case-moments';
import { PinHearingPage } from './hearing-selection';
import { MediaTransport } from './media-transport';
import { RecordingPanels } from './recording-transcript-view';
import { RedactedPdfExport } from './redacted-pdf-export';
import { useCitedFrame } from './sampled-frame';

export function sourceLocation(locator = '') {
  const page = /\b(?:pages?\s+|p\.\s*)(\d{1,3}(?:,\d{3})+|\d+)\b/i.exec(
    locator
  );
  const clock =
    /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/.exec(
      locator
    );
  return {
    page: page
      ? Math.max(1, Math.min(2147483647, Number(page[1].replaceAll(',', ''))))
      : 1,
    seconds: clock
      ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
      : 0,
  };
}
type MediaPlayhead = {
  seconds: number;
  sampled?: boolean;
  previewStart?: number;
  finished?: boolean;
};
type InTabPlayhead = MediaPlayhead & { lastFrame?: string };
type OriginalPosition = Partial<MediaPlayhead> & { page?: number };
const positions = new Map<string, OriginalPosition>();
export function viewedSeconds(projectId: string, fileId: string) {
  return positions.get(projectId + '/' + fileId)?.seconds;
}
function remember(scope: string, position: OriginalPosition) {
  positions.delete(scope);
  positions.set(scope, position);
  if (positions.size > 48) {
    const oldest = positions.keys().next();
    if (!oldest.done) positions.delete(oldest.value);
  }
}
const zoomSteps = [0.75, 1, 1.25, 1.5, 2];

/**
 * How the pane around a document wants the viewer's controls placed. Outside
 * a pane (no provider) the viewer shows everything itself.
 */
export type ViewerChrome = {
  /**
   * Where the zoom controls go, beside the Original / Text switch. `null`
   * means the place is not ready yet, so nothing is drawn for a moment.
   */
  tools?: HTMLElement | null;
  /** The pane offers "Make a redacted copy" itself, from its More menu. */
  redactElsewhere?: boolean;
};
export const ViewerChromeContext = createContext<ViewerChrome>({});
function ViewerTools({ children }: { children: ReactNode }) {
  const { tools } = useContext(ViewerChromeContext);
  if (tools === null) return null;
  if (tools) return createPortal(children, tools);
  return <div className="odi-viewbar">{children}</div>;
}
export function ZoomControls({
  zoom,
  change,
}: {
  zoom: number;
  change: (value: number) => void;
}) {
  const idx = zoomSteps.indexOf(zoom);
  return (
    <div className="odi-zoom" role="group" aria-label="Zoom">
      <span className="odi-zoom-word" aria-hidden="true">
        Zoom
      </span>
      <IconButton
        aria-label="Zoom out"
        tooltip="Make it smaller"
        icon={<MinusIcon />}
        disabled={idx <= 0}
        onClick={() => change(zoomSteps[idx - 1])}
      />
      <output className="odi-zoom-value" aria-label="Zoom level">
        {Math.round(zoom * 100)}%
      </output>
      <IconButton
        aria-label="Zoom in"
        tooltip="Make it bigger"
        icon={<PlusIcon />}
        disabled={idx >= zoomSteps.length - 1}
        onClick={() => change(zoomSteps[idx + 1])}
      />
      <button
        type="button"
        className="o-btn odi-zoom-fit"
        data-size="sm"
        disabled={zoom === 1}
        title="Show the whole width of the page"
        onClick={() => change(1)}
      >
        Fit width
      </button>
    </div>
  );
}
function pageTextStatus(
  coverage: PdfCoverage | undefined,
  page: number,
  active: boolean
) {
  if (!coverage) return;
  if (coverage.failedPages?.includes(page))
    return {
      tone: 'danger' as const,
      label: 'Ordin could not read this page',
      title:
        'Ordin could not read the words on this page, so it cannot find or quote them. Read the page yourself here.',
    };
  if (coverage.gaps.some(([first, last]) => page >= first && page <= last)) {
    if (!active)
      return {
        label: 'Not read yet',
        title: 'This page is waiting to be read.',
      };
    return {
      busy: true,
      label: 'Reading this page',
      title: 'Ordin is still reading this page.',
    };
  }
  if (coverage.reviewPages?.includes(page)) return;
  const withheld = coverage.redacted?.some(
    ([first, last]) => page >= first && page <= last
  )
    ? 'Fully redacted page'
    : coverage.blank?.some(([first, last]) => page >= first && page <= last)
      ? 'Blank page'
      : undefined;
  if (withheld)
    return {
      label: withheld,
      title:
        'Ordin found nothing to read on this page. Check the page yourself before relying on that.',
    };
  // A page Ordin has read needs no label: that is the normal state.
  if (page <= pdfProcessedThrough(coverage)) return;
  return {
    label: 'Not read yet',
    title:
      coverage.state === 'indexing'
        ? 'Ordin has not reached this page yet.'
        : 'Ordin has not read this page.',
  };
}
type Scoped = {
  projectId: string;
  fileId: string;
};
export function PdfOriginal({
  quick,
  matter,
  projectId,
  fileId,
  fileName,
  coverage,
  initial,
  revision,
  onNavigate,
  onPageChange,
}: Scoped & {
  quick?: boolean;
  matter?: MatterPreparationStatus;
  fileName: string;
  coverage?: PdfCoverage;
  initial: number;
  revision?: number;
  onNavigate?: () => void;
  onPageChange?: (page: number) => void;
}) {
  const [page, setPage] = useState(initial),
    [input, setInput] = useState(String(initial)),
    [count, setCount] = useState(0);
  const [preview, setPreview] = useState<PdfPreview>(),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    live = useRef(true);
  const high = zoom > 1.25;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    setPage(initial);
    setInput(String(initial));
  }, [initial, revision]);
  useLayoutEffect(() => {
    onPageChange?.(page);
  }, [onPageChange, page]);
  useEffect(() => {
    let current = true;
    setError('');
    setPreview(undefined);
    setNotice('');
    const quickPage = window.ordinEvidence?.quickPdf;
    const read = quick
      ? quickPage &&
        ((_project: string, id: string, n: number) => quickPage(id, n))
      : window.ordinDiscovery?.pdfPage;
    if (!read) {
      setError('The original PDF preview is unavailable in this window.');
      return;
    }
    const requestId =
      !quick && window.ordinDiscovery?.cancelPreview
        ? crypto.randomUUID()
        : undefined;
    const task = requestId
      ? read(projectId, fileId, page, high ? 'high' : undefined, requestId)
      : high
        ? read(projectId, fileId, page, 'high')
        : read(projectId, fileId, page);
    void task
      .then(result => {
        if (!current) return;
        if (result.ok && result.value.page === page) {
          setPreview(result.value);
          setCount(result.value.pages);
        } else
          setError(
            result.ok ? 'The requested PDF page is unavailable.' : result.error
          );
      })
      .catch(() => {
        if (current) setError('Could not read this PDF page.');
      });
    return () => {
      current = false;
      if (requestId)
        void window.ordinDiscovery?.cancelPreview?.(requestId).catch(() => {});
    };
  }, [projectId, fileId, page, high, retry, quick]);
  useLayoutEffect(() => {
    const target = canvas.current;
    if (!preview || !target) return;
    const context = target.getContext('2d');
    if (context)
      context.putImageData(
        new ImageData(
          new Uint8ClampedArray(preview.rgba),
          preview.width,
          preview.height
        ),
        0,
        0
      );
  }, [preview]);
  useEffect(() => {
    if (preview?.page === page) remember(projectId + '/' + fileId, { page });
  }, [preview, page, projectId, fileId]);
  useLayoutEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = 0;
      scroll.current.scrollLeft = 0;
    }
  }, [fileId, page, revision]);
  function jump(n: number) {
    if (Number.isSafeInteger(n) && n > 0 && n <= (count || 2147483647)) {
      if (n !== page) onNavigate?.();
      setPage(n);
      setInput(String(n));
    } else setInput(String(page));
  }
  function enterPage() {
    const entered = input.trim();
    const target = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(entered)
      ? Number(entered.replaceAll(',', ''))
      : 0;
    if (
      !Number.isSafeInteger(target) ||
      target < 1 ||
      target > (count || 2147483647)
    ) {
      setInput(String(page));
      setNotice(
        count
          ? 'Enter a page from 1 to ' + count + '.'
          : 'Enter a positive page number.'
      );
      return;
    }
    jump(target);
  }
  async function openLocalCopy() {
    try {
      const r = await window.ordinDiscovery?.openPdf?.(projectId, fileId);
      if (live.current && r && !r.ok) setError(r.error);
    } catch {
      if (live.current) setError('Could not open the original PDF.');
    }
  }
  const status = pageTextStatus(
    coverage,
    page,
    readingNow({ id: fileId, projectId }, matter, page)
  );
  const shown = preview?.page === page;
  const chrome = useContext(ViewerChromeContext);
  return (
    <section className="odi-view odi-pdf" aria-label="Original PDF">
      <ViewerTools>
        <ZoomControls zoom={zoom} change={setZoom} />
      </ViewerTools>
      <div
        className="odi-sheet-scroll"
        tabIndex={0}
        ref={scroll}
        aria-label="PDF page viewport"
        onKeyDown={e => {
          if (
            e.target !== e.currentTarget ||
            e.ctrlKey ||
            e.metaKey ||
            e.altKey
          )
            return;
          if (e.key === 'ArrowRight' && count && page < count) {
            e.preventDefault();
            jump(page + 1);
          } else if (e.key === 'ArrowLeft' && page > 1) {
            e.preventDefault();
            jump(page - 1);
          }
        }}
      >
        {error ? (
          <div className="odi-empty odi-empty-card">
            <span className="odi-empty-icon" aria-hidden="true">
              !
            </span>
            <h3>This page could not be shown</h3>
            <p role="status">{error}</p>
            <div className="odi-empty-actions">
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                onClick={() => setRetry(n => n + 1)}
              >
                Try again
              </button>
              {!quick && window.ordinDiscovery?.openPdf && (
                <button
                  type="button"
                  className="o-btn"
                  onClick={() => void openLocalCopy()}
                >
                  <OpenInNewIcon aria-hidden="true" />
                  Open in another app
                </button>
              )}
            </div>
          </div>
        ) : shown ? (
          <canvas
            ref={canvas}
            role="img"
            aria-label={'Original PDF, page ' + page}
            className="odi-page"
            width={preview.width}
            height={preview.height}
            style={{
              width: zoom * 100 + '%',
              aspectRatio: preview.width + '/' + preview.height,
            }}
          />
        ) : (
          <div className="odi-page-loading" style={{ width: zoom * 100 + '%' }}>
            <span className="odi-page-skeleton" aria-hidden="true">
              <i className="o-skeleton" />
              <i className="o-skeleton" />
              <i className="o-skeleton" />
              <i className="o-skeleton" />
              <i className="o-skeleton" />
            </span>
            <span className="odi-loading" role="status">
              Opening page {page}…
            </span>
          </div>
        )}
      </div>
      {notice && (
        <p className="odi-foot-notice" role="status">
          {notice}
        </p>
      )}
      <div className="odi-pagebar">
        <div className="odi-pager" role="group" aria-label="Pages">
          <IconButton
            aria-label="Previous page"
            tooltip="Previous page (←)"
            icon={<ArrowLeftSmallIcon />}
            disabled={page <= 1}
            onClick={() => jump(page - 1)}
          />
          <label className="odi-page-entry">
            <span>Page</span>
            <input
              aria-label="Original PDF page"
              title="Type a page number and press Enter"
              maxLength={13}
              inputMode="numeric"
              type="text"
              value={input}
              style={{ width: Math.max(4, input.length + 1) + 'ch' }}
              onChange={e => {
                setNotice('');
                setInput(e.currentTarget.value);
              }}
              onFocus={e => e.currentTarget.select()}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  enterPage();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setInput(String(page));
                  setNotice('');
                  e.currentTarget.select();
                }
              }}
              onBlur={enterPage}
            />
            {count > 0 && <span className="odi-page-count">of {count}</span>}
          </label>
          <IconButton
            aria-label="Next page"
            tooltip="Next page (→)"
            icon={<ArrowRightSmallIcon />}
            disabled={!count || page >= count}
            onClick={() => jump(page + 1)}
          />
        </div>
        <div className="odi-pagebar-side">
          {status && (
            <Status tone={status.tone} busy={status.busy} title={status.title}>
              {status.label}
            </Status>
          )}
          {shown && !quick && (
            <PinHearingPage
              key={page}
              projectId={projectId}
              fileId={fileId}
              page={page}
            />
          )}
        </div>
      </div>
      {!quick &&
        !chrome.redactElsewhere &&
        window.ordinDiscovery?.prepareRedactedPdf && (
          <details className="odi-fold">
            <summary>Make a redacted copy</summary>
            <RedactedPdfExport
              projectId={projectId}
              fileId={fileId}
              fileName={fileName}
            />
          </details>
        )}
    </section>
  );
}
export function viewerKind(file: LibraryFile) {
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpeg', 'jpg', 'webp'].includes(ext)) return 'image';
  return recordingKind(file.name) ?? 'other';
}
function playerOrigin(player: HTMLMediaElement) {
  return player.seekable.length ? Math.max(0, player.seekable.start(0)) : 0;
}
function seekToCitation(
  player: HTMLMediaElement,
  seconds: number,
  origin: number
) {
  const target = origin + Math.max(0, seconds);
  if (Number.isFinite(target))
    player.currentTime = Number.isFinite(player.duration)
      ? Math.min(target, player.duration)
      : target;
}
function captureLastFrame(player: HTMLMediaElement) {
  if (
    !(player instanceof HTMLVideoElement) ||
    !player.videoWidth ||
    !player.videoHeight
  )
    return;
  const scale = Math.min(
    1,
    640 / Math.max(player.videoWidth, player.videoHeight)
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(player.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(player.videoHeight * scale));
  try {
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(player, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return;
  }
}
export function parseElapsedTimeInput(value: string) {
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    return Number.isFinite(seconds) ? seconds : undefined;
  }
  const match = /^(?:(\d+):)?([0-5]?\d):([0-5]\d(?:\.\d+)?)$/.exec(text);
  if (!match) return undefined;
  const seconds =
    Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : undefined;
}
const previewBoundary = (at: number) =>
  Math.floor(at / recordingPreviewSeconds) * recordingPreviewSeconds;
const previewWarmLeadSeconds = 30;
function reservePreview(url: string, request: RecordingPreviewRequest) {
  const api = window.ordinRecordings;
  if (!api?.openPreview || !api.closePreview) return;
  let lease: string | undefined;
  let closed = false;
  const release = (id: string) => {
    void api.closePreview?.(id).catch(() => {});
  };
  const id = api
    .openPreview(request)
    .then(result => {
      if (!result.ok) return;
      if (closed) release(result.value);
      else lease = result.value;
      return lease;
    })
    .catch(() => undefined);
  return {
    url,
    id,
    close() {
      closed = true;
      if (lease) release(lease);
      lease = undefined;
    },
  };
}

function MediaOriginal({
  file,
  projectId,
  initialPlayhead,
  playUntil,
  position,
  kind,
  track,
  autoplay = false,
  onProcessed,
}: {
  file: LibraryFile;
  projectId: string;
  initialPlayhead: MediaPlayhead;
  playUntil?: number;
  autoplay?: boolean;
  /** Tells the case when More tools finishes reading this recording. */
  onProcessed?: (file: DiscoveryFile) => void;
  position: {
    read: () => InTabPlayhead | undefined;
    save: (playhead: InTabPlayhead) => void;
    sound: { muted: boolean; volume: number };
  };
  kind: 'image' | 'video' | 'audio';
  track?: number;
}) {
  const [resume] = useState<InTabPlayhead>(
    () => position.read() ?? initialPlayhead
  );
  // Counsel-chosen audio track: the citation-supplied track is only the
  // initial value — inspecting counsel may switch tracks for both playback
  // and bounded clip export.
  const [activeTrack, setActiveTrack] = useState<number | undefined>(track);
  const at = resume.seconds;
  const citation = useCitedFrame(
    projectId,
    file.id,
    kind === 'video' && resume.sampled && !autoplay ? at : undefined,
    track
  );
  // The native playhead sits inside the frame. Keep the actual locator
  // when a tab unmounts, until an intentional play or seek takes over.
  const pinnedFrame = useRef(citation.active ? at : undefined);
  const releaseFrame = () => {
    pinnedFrame.current = undefined;
    citation.release();
  };
  const moments = useCaseMoments(kind === 'image' ? '' : projectId, file.id);
  const [momentFilter, setMomentFilter] = useState<CaseMomentFilter>('all');
  const marked = useMemo(
    () => momentsShown(moments, momentFilter),
    [moments, momentFilter]
  );
  const initialPreviewStart = resume.previewStart ?? previewBoundary(at);
  const completed = useRef(resume.finished ? resume : undefined);
  const [completion, setCompletion] = useState(
    resume.finished ? resume : undefined
  );
  const [zoom, setZoom] = useState(1),
    [error, setError] = useState(false),
    [plan, setPlan] = useState<RecordingPlan>(),
    [compatibility, setCompatibility] = useState(
      resume.previewStart !== undefined
    ),
    [previewStart, setPreviewStart] = useState(initialPreviewStart),
    [elapsed, setElapsed] = useState(at),
    [nativeDuration, setNativeDuration] = useState(resume.finished ? at : 0),
    [previewEnd, setPreviewEnd] = useState(0);
  const audioTracks = (plan?.tracks ?? []).filter(t => t.kind === 'audio');
  const media = useRef<HTMLMediaElement | null>(null);
  const mediaStage = useRef<HTMLDivElement | null>(null);
  const player = useRef<HTMLDivElement | null>(null);
  const [openId, setOpenId] = useState(() => crypto.randomUUID());
  const [playbackRate, setPlaybackRate] = useState(1);
  const playbackRateValue = useRef(1);
  const [previewLease, setPreviewLease] = useState<{
    url: string;
    id: string;
  }>();
  const [readySrc, setReadySrc] = useState<string>();
  const warmPreview = useRef<ReturnType<typeof reservePreview>>(undefined);
  // MediaOpen remounts on an explicit citation change. Initialize the target
  // once here, then follow actual playback and transport requests. Reapplying
  // the opening target from a passive effect can undo an immediate replay.
  const latestTarget = useRef(at);
  const resumePlaying = useRef(autoplay);
  const url =
    '/original/' +
    encodeURIComponent(projectId) +
    '/' +
    encodeURIComponent(file.id) +
    '?open=' +
    openId;
  const scope = projectId + '/' + file.id;
  const citedTrack = plan?.tracks.find(t => t.index === activeTrack);
  const firstOfKind = plan?.tracks.find(t => t.kind === citedTrack?.kind);
  const preview =
    kind !== 'image' &&
    (compatibility ||
      requiresRecordingPreview(file.name) ||
      (plan !== undefined &&
        (Math.abs(plan.origin) >= 0.1 ||
          (activeTrack !== undefined && firstOfKind?.index !== activeTrack))));
  const previewUrl = (start: number) =>
    url +
    '&preview=' +
    start +
    (activeTrack === undefined ? '' : '&track=' + activeTrack);
  const playerUrl = preview ? previewUrl(previewStart) : url;
  const src = preview
    ? previewLease?.url === playerUrl
      ? playerUrl + '&lease=' + previewLease.id
      : undefined
    : playerUrl;
  const preparing =
    citation.pending || (preview && !completion && (!src || readySrc !== src));
  const citedSeek = citation.active ? citation.frame?.seek : undefined;
  useLayoutEffect(() => {
    const node = media.current;
    if (!node || !node.paused || citedSeek === undefined) return;
    latestTarget.current = citedSeek;
    if (node.readyState >= 1)
      seekToCitation(
        node,
        citedSeek - (preview ? previewStart : 0),
        playerOrigin(node)
      );
  }, [citedSeek, preview, previewStart, src]);
  useEffect(
    () => () => {
      warmPreview.current?.close();
      warmPreview.current = undefined;
    },
    []
  );
  useEffect(() => {
    const warm = warmPreview.current;
    warmPreview.current = undefined;
    if (!preview || completion || error) {
      warm?.close();
      return;
    }
    const open = () =>
      reservePreview(playerUrl, {
        projectId,
        fileId: file.id,
        start: previewStart,
        track: activeTrack,
      });
    let lease = warm?.url === playerUrl ? warm : open();
    if (warm && warm !== lease) warm.close();
    if (!lease) {
      setError(true);
      return;
    }
    let active = true;
    void lease.id
      .then(async id => {
        if (active && !id && lease === warm) {
          lease = open();
          id = await lease?.id;
        }
        if (!active) return;
        if (id) setPreviewLease({ url: playerUrl, id });
        else setError(true);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
      lease?.close();
    };
  }, [
    preview,
    completion,
    error,
    projectId,
    file.id,
    previewStart,
    activeTrack,
    playerUrl,
  ]);
  useEffect(() => {
    if (kind === 'image') return;
    const api = window.ordinRecordings;
    let current = true;
    void api
      ?.playback?.(projectId, file.id)
      .then(result => {
        if (current && result.ok) setPlan(result.value);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [kind, projectId, file.id]);
  const savePosition = useCallback(
    (player: HTMLMediaElement, finish = false) => {
      const start = player.dataset.previewStart;
      const windowStart = start === undefined ? undefined : Number(start);
      const seconds =
        Math.max(0, player.currentTime - playerOrigin(player)) +
        (windowStart ?? 0);
      if (
        !completed.current &&
        (player.readyState < 1 || !Number.isFinite(seconds))
      )
        return;
      const playhead = completed.current ?? {
        seconds,
        previewStart: windowStart,
        finished: finish,
        lastFrame: finish ? captureLastFrame(player) : undefined,
      };
      if (finish) completed.current = playhead;
      position.save(
        pinnedFrame.current === undefined
          ? playhead
          : { seconds: pinnedFrame.current, sampled: true }
      );
      remember(scope, {
        seconds: playhead.seconds,
        previewStart: playhead.previewStart,
        finished: playhead.finished,
      });
      return playhead;
    },
    [position, scope]
  );
  const boundary = useRef(playUntil);
  const clearBoundary = useRef<(() => void) | undefined>(undefined);
  const rangeStopped = useRef(false);
  const ref = useCallback(
    (node: HTMLMediaElement | null) => {
      const previous = media.current;
      media.current = node;
      if (previous && previous !== node) {
        clearBoundary.current?.();
        position.sound.muted = previous.muted;
        position.sound.volume = previous.volume;
        savePosition(previous);
        previous.pause();
        previous.removeAttribute('src');
        previous.load();
      }
      if (node && previous !== node) {
        if (boundary.current !== undefined)
          clearBoundary.current = bindPlaybackEnd(
            node,
            boundary.current,
            () => Number(node.dataset.previewStart ?? 0) - playerOrigin(node),
            () => {
              rangeStopped.current = true;
              boundary.current = undefined;
              resumePlaying.current = false;
            }
          );
        node.muted = position.sound.muted;
        node.volume = position.sound.volume;
        node.playbackRate = playbackRateValue.current;
        if (node.ownerDocument.activeElement === mediaStage.current)
          node.focus({ preventScroll: true });
      }
    },
    [position, savePosition]
  );
  if (error && kind !== 'image')
    return (
      <div className="odi-empty rec-gate" role="status">
        <p>
          <strong>Ordin could not play this recording.</strong>
        </p>
        <p>
          {file.originalStorage === 'linked'
            ? 'The file may have been moved or changed since it was added. Check it in the file details, then open it again.'
            : 'It is saved in a format this computer cannot play on its own.'}{' '}
          Unusual video and audio formats need a free helper program called
          FFmpeg. Ask the person who looks after your computer to install it,
          then open this recording again.
        </p>
      </div>
    );
  if (error)
    return (
      <div className="odi-empty" role="status">
        {file.originalStorage === 'linked'
          ? 'The original could not be played or displayed. Use Verify original in the file details to check whether it moved or changed.'
          : `The desktop viewer could not decode this ${kind}.`}
      </div>
    );
  if (kind === 'image')
    return (
      <section className="odi-view odi-photo" aria-label="Original image">
        <ViewerTools>
          <ZoomControls zoom={zoom} change={setZoom} />
        </ViewerTools>
        <div className="odi-sheet-scroll" tabIndex={0}>
          <img
            className="odi-image"
            alt={'Original image: ' + file.name}
            src={url}
            style={{ width: zoom * 100 + '%' }}
            onError={() => setError(true)}
          />
        </div>
        <p className="odi-view-note">
          This is the photo itself. Check anything Ordin says about it against
          what you see here.
        </p>
      </section>
    );
  const storePosition = (e: { currentTarget: HTMLMediaElement }) => {
    if (e.currentTarget !== media.current) return;
    const saved = savePosition(e.currentTarget);
    if (!saved) return;
    latestTarget.current = saved.seconds;
    setElapsed(saved.seconds);
    // Keep the native player's fallback window current if a track switch
    // or decoding error later requires a compatibility preview.
    if (!preview) setPreviewStart(previewBoundary(saved.seconds));
  };
  const warmNext = (player: HTMLMediaElement) => {
    const start = previewStart + recordingPreviewSeconds;
    if (
      !preview ||
      !plan ||
      start >= plan.duration ||
      player.paused ||
      player !== media.current ||
      warmPreview.current ||
      player.currentTime - playerOrigin(player) <
        recordingPreviewSeconds - previewWarmLeadSeconds
    )
      return;
    warmPreview.current = reservePreview(previewUrl(start), {
      projectId,
      fileId: file.id,
      start,
      track: activeTrack,
      warm: true,
    });
  };
  const showReady = (player: HTMLMediaElement) => {
    if (preparing && src && !player.seeking) setReadySrc(src);
  };
  const total = preview
    ? Math.max(plan?.duration ?? 0, previewEnd, completion?.seconds ?? 0) ||
      undefined
    : (plan?.duration ?? nativeDuration);
  const clipDuration =
    plan?.duration ??
    (nativeDuration > 0 ? Number(nativeDuration.toFixed(6)) : undefined);
  const jump = (seconds: number, continuePlaying = false) => {
    releaseFrame();
    const player = media.current;
    const target = Math.max(0, Math.min(total ?? Infinity, seconds));
    if (completed.current) {
      if (target >= completed.current.seconds && !continuePlaying) return;
      completed.current = undefined;
      setCompletion(undefined);
      setOpenId(crypto.randomUUID());
    }
    latestTarget.current = target;
    const start = previewBoundary(
      Math.max(0, Math.min(target, (total ?? Infinity) - 0.001))
    );
    setPreviewStart(start);
    setElapsed(target);
    if (!player || (preview && start !== previewStart)) {
      if (player?.ownerDocument.activeElement === player)
        mediaStage.current?.focus({ preventScroll: true });
      resumePlaying.current = continuePlaying || (!!player && !player.paused);
      return;
    }
    if (player.readyState >= 1) {
      seekToCitation(
        player,
        target - (preview ? previewStart : 0),
        playerOrigin(player)
      );
      if (continuePlaying && player.paused) void player.play().catch(() => {});
    }
  };
  const setRate = (value: number) => {
    playbackRateValue.current = value;
    setPlaybackRate(value);
    if (media.current) media.current.playbackRate = value;
  };
  const props = {
    onTimeUpdate: (e: { currentTarget: HTMLMediaElement }) => {
      storePosition(e);
      warmNext(e.currentTarget);
    },
    onPause: storePosition,
    onPlay: () => {
      releaseFrame();
      rangeStopped.current = false;
    },
    onSeeked: (e: { currentTarget: HTMLMediaElement }) => {
      storePosition(e);
      if (e.currentTarget.readyState >= 2) showReady(e.currentTarget);
    },
    onLoadedData: (e: { currentTarget: HTMLMediaElement }) => {
      showReady(e.currentTarget);
    },
    preload: 'metadata',
    src,
    'data-preview-start': preview ? previewStart : undefined,
    onError: () => {
      if (preview) setError(true);
      else setCompatibility(true);
    },
    onEnded: (e: { currentTarget: HTMLMediaElement }) => {
      if (e.currentTarget !== media.current || rangeStopped.current) return;
      if (
        preview &&
        boundary.current !== undefined &&
        boundary.current <= previewStart + recordingPreviewSeconds
      ) {
        clearBoundary.current?.();
        boundary.current = undefined;
        resumePlaying.current = false;
        storePosition(e);
        return;
      }
      if (
        preview &&
        plan &&
        previewStart + recordingPreviewSeconds < plan.duration
      ) {
        jump(previewStart + recordingPreviewSeconds, true);
      } else {
        const saved = savePosition(e.currentTarget, true);
        if (saved) {
          setElapsed(saved.seconds);
          setCompletion(saved);
        }
      }
    },
    onLoadedMetadata: (e: { currentTarget: HTMLMediaElement }) => {
      const player = e.currentTarget,
        origin = playerOrigin(player);
      if (Number.isFinite(player.duration)) {
        if (preview)
          setPreviewEnd(end =>
            Math.max(
              end,
              previewStart +
                Math.min(recordingPreviewSeconds, player.duration - origin)
            )
          );
        else setNativeDuration(player.duration - origin);
      }
      seekToCitation(
        player,
        (citedSeek ?? latestTarget.current) - (preview ? previewStart : 0),
        origin
      );
      if (resumePlaying.current) {
        resumePlaying.current = false;
        void player.play().catch(() => {});
      }
    },
  };
  return (
    <section
      className={'odi-view odi-playback rec rec-' + kind}
      aria-label="Recording player"
    >
      <div className="rec-player" ref={player}>
        <div className="rec-stage" ref={mediaStage} tabIndex={-1}>
          {completion ? (
            <button
              type="button"
              className="rec-finished"
              aria-label="Replay recording from the beginning"
              onClick={() => jump(0, true)}
            >
              {completion.lastFrame && (
                <img
                  className="rec-last-frame"
                  src={completion.lastFrame}
                  alt="Last displayed frame"
                />
              )}
              <span className="rec-finished-note">
                The recording has finished. Play it again
              </span>
            </button>
          ) : !src ? null : kind === 'video' ? (
            <video
              {...props}
              tabIndex={0}
              aria-label="Original video"
              style={citation.active ? { opacity: 0 } : undefined}
              ref={ref}
            />
          ) : (
            <audio {...props} aria-label="Original audio" ref={ref} />
          )}
          {citation.active && citation.frame && (
            <img
              className="rec-last-frame rec-cited-frame"
              src={citation.frame.src}
              alt="Cited frame from the original video"
              data-frame-time={citation.frame.at}
            />
          )}
          {citation.failed && (
            <span role="status" className="rec-preparing">
              The exact frame could not be verified. Play the recording to
              review this point.
            </span>
          )}
          {preparing && (
            <span className="rec-preparing" role="status">
              <span className="o-spinner" aria-hidden="true" />
              Getting the recording ready to play…
            </span>
          )}
        </div>
        <MediaTransport
          kind={kind}
          media={media}
          player={player}
          elapsed={elapsed}
          total={total}
          jump={jump}
          rate={playbackRate}
          setRate={setRate}
          finished={!!completion}
          replay={() => jump(0, true)}
          ready={!!src && !preparing}
          parseTime={parseElapsedTimeInput}
          moments={marked}
        />
      </div>
      {(audioTracks.length > 1 || preview) && (
        <div className="rec-notes">
          {audioTracks.length > 1 && (
            <label className="rec-track">
              Audio track
              <select
                className="rec-field"
                value={activeTrack ?? audioTracks[0]?.index}
                onChange={event => setActiveTrack(Number(event.target.value))}
              >
                {audioTracks.map(t => (
                  <option key={t.index} value={t.index}>
                    Track {t.index}
                    {t.channels === undefined
                      ? ''
                      : ' · ' +
                        t.channels +
                        ' channel' +
                        (t.channels === 1 ? '' : 's')}
                  </option>
                ))}
              </select>
            </label>
          )}
          {preview && (
            <p className="rec-note">
              Playing a converted copy
              {activeTrack === undefined ? '' : ' of track ' + activeTrack}, so
              it can play on this computer. Quiet gaps may have been added to
              keep the timing right: a silent stretch here does not prove the
              original is silent.
            </p>
          )}
        </div>
      )}
      <RecordingPanels
        projectId={projectId}
        file={file}
        kind={kind}
        primary={media}
        elapsed={elapsed}
        duration={clipDuration}
        clock={plan?.origin ?? 0}
        track={activeTrack}
        jump={jump}
        moments={moments}
        momentFilter={momentFilter}
        setMomentFilter={setMomentFilter}
        onProcessed={onProcessed}
      />
    </section>
  );
}

function VerifiedMedia(props: ComponentProps<typeof MediaOriginal>) {
  const { projectId, file } = props;
  const [state, setState] = useState<
    'checking' | 'current' | 'changed' | 'unavailable'
  >('checking');
  const [attempt, setAttempt] = useState(0);
  const [relinkNotice, setRelinkNotice] = useState('');
  const [relinking, setRelinking] = useState(false);
  const chooseReplacement = async () => {
    const relink = window.ordinDiscovery?.relinkOriginal;
    if (!relink || relinking) return;
    setRelinking(true);
    setRelinkNotice('');
    try {
      const result = await relink(projectId, file.id);
      if (result.ok && result.value === true) {
        setState('checking');
        setAttempt(old => old + 1);
      } else if (result.ok && result.value === 'canceled') {
        setRelinkNotice('Nothing was changed.');
      } else if (result.ok) {
        setRelinkNotice(
          'That is a different file. Choose the exact file that was added to this case.'
        );
      } else {
        setRelinkNotice(result.error);
      }
    } finally {
      setRelinking(false);
    }
  };
  useEffect(() => {
    let live = true;
    const verify = window.ordinDiscovery?.verifyOriginal;
    const unavailable = () => {
      if (live) setState('unavailable');
    };
    if (verify) {
      Promise.resolve()
        .then(() => verify(projectId, file.id))
        .then(result => {
          if (live) setState(result.ok ? result.value : 'unavailable');
        })
        .catch(unavailable);
    } else unavailable();
    return () => {
      live = false;
    };
  }, [projectId, file.id, attempt]);
  if (state === 'current') return <MediaOriginal {...props} />;
  if (state === 'checking')
    return (
      <div className="odi-empty rec-gate" role="status">
        <span className="o-spinner" aria-hidden="true" />
        Checking that the file has not changed…
      </div>
    );
  return (
    <div className="odi-empty rec-gate" role="status">
      <p>
        <strong>
          {state === 'changed'
            ? 'The original changed since it was added to the case.'
            : 'The original is unavailable. Ordin cannot find this file.'}
        </strong>
      </p>
      <p>
        {state === 'changed'
          ? 'Put the original file back where it was, then check again.'
          : 'Put the file back where it was, or show Ordin where it is now.'}
      </p>
      <div className="rec-actions">
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          onClick={() => {
            setState('checking');
            setAttempt(old => old + 1);
          }}
        >
          Check original again
        </button>
        {window.ordinDiscovery?.relinkOriginal && (
          <button
            type="button"
            className="o-btn"
            disabled={relinking}
            onClick={() => void chooseReplacement()}
          >
            {relinking ? 'Checking the file you chose…' : 'Find the file…'}
          </button>
        )}
      </div>
      {relinkNotice && <p role="status">{relinkNotice}</p>}
    </div>
  );
}

function MediaOpen({
  active,
  ...props
}: Omit<ComponentProps<typeof MediaOriginal>, 'position'> & {
  active: boolean;
}) {
  const [position] = useState(() => {
    let saved: InTabPlayhead | undefined;
    return {
      sound: { muted: false, volume: 1 },
      read: () => saved,
      save: (playhead: InTabPlayhead) => {
        saved = playhead;
      },
    };
  });
  if (!active) return null;
  const Viewer =
    props.file.originalStorage === 'linked' ? VerifiedMedia : MediaOriginal;
  return <Viewer {...props} position={position} />;
}

export function OriginalViewer({
  file,
  matter,
  locator,
  locationRevision,
  mediaActive = true,
  autoplay = false,
  onProcessed,
  onNavigate,
  onPageChange,
}: {
  file: LibraryFile;
  matter?: MatterPreparationStatus;
  locator?: string;
  locationRevision?: number;
  mediaActive?: boolean;
  autoplay?: boolean;
  onProcessed: (file: DiscoveryFile) => void;
  onNavigate?: () => void;
  onPageChange?: (page: number) => void;
}) {
  const kind = viewerKind(file),
    scope = file.projectId + '/' + file.id;
  const track = /(?:recording (?:index|gap), |· )track (\d+)/i.exec(
    locator ?? ''
  )?.[1];
  const target = useMemo(() => {
    if (!mediaActive && kind !== 'pdf') return { page: 1, seconds: 0 };
    if (locator)
      return {
        ...sourceLocation(locator),
        sampled: /^Frame at \d+:/i.test(locator),
      };
    const old = positions.get(scope);
    return {
      page: old?.page ?? 1,
      seconds: old?.seconds ?? 0,
      previewStart: old?.previewStart,
      finished: old?.finished,
    };
  }, [scope, locator, mediaActive, kind]);
  if (!file.projectId || !file.sourceStatus) return null;
  if (kind === 'pdf')
    return (
      <PdfOriginal
        key={scope}
        fileId={file.id}
        projectId={file.projectId}
        fileName={file.name}
        coverage={file.pdfCoverage}
        matter={matter}
        initial={target.page}
        revision={locationRevision}
        onNavigate={onNavigate}
        onPageChange={onPageChange}
      />
    );
  if (kind === 'other') return null;
  const range =
    locator && (autoplay || /^Audio /i.test(locator))
      ? recordingRange(locator)
      : undefined;
  return (
    <MediaOpen
      key={JSON.stringify([
        scope,
        locator,
        locationRevision,
        file.originalStorage === 'linked' ? file.updatedAt : undefined,
      ])}
      active={mediaActive}
      file={file}
      projectId={file.projectId}
      kind={kind}
      initialPlayhead={target}
      playUntil={range && range !== 'invalid' ? range.end : undefined}
      autoplay={autoplay}
      track={track === undefined ? undefined : Number(track)}
      onProcessed={onProcessed}
    />
  );
}
