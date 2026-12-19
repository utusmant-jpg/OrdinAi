import './quick-viewer.css';

import { recordingKind } from '@affine/electron/ordin-recordings';
import { RightSidebarIcon, SidebarIcon } from '@blocksuite/icons/rc';
import {
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { bindPlaybackEnd } from '../recording-range';
import { MediaTransport } from '../sections/media-transport';
import {
  parseElapsedTimeInput,
  PdfOriginal,
  ZoomControls,
} from '../sections/original-viewer';
import { SegTabs } from '../ui/kit';
import type { Attachment } from '../workspace-state';
import { displaySize } from './draft';

type QuickCommand = {
  until?: number;
  at?: number;
  playback?: 'play' | 'pause';
  revision: number;
  clockRef?: Ref<() => number | undefined>;
  active: boolean;
};

type Moment = { seconds: number; time: string; text: string; frame: boolean };

/** Only parse locators from the saved reading, never times in spoken text. */
export function quickMoments(note: string) {
  const rows: Moment[] = [];
  const headers = Array.from(
    note.matchAll(/^(Audio |Frame at )(\d+:\d\d:\d\d(?:\.\d+)?)[^\n]*\n/gm)
  );
  for (const [i, header] of headers.entries()) {
    const time = header[2];
    const seconds = parseElapsedTimeInput(time);
    if (seconds === undefined) continue;
    const text = note
      .slice(header.index + header[0].length, headers[i + 1]?.index)
      .replace(/\n+Track \d+ at [\d:.]+\s*$/, '')
      .replace(
        /^(?:Sampled frame, )?(?:Gemini )?[Mm]achine (?:transcript|observation):\s*/,
        ''
      )
      .replace(/^(Speaker \d+) \(interval [\d:.]+\):/, '$1:')
      .trim();
    if (text)
      rows.push({ seconds, time, text, frame: header[1] === 'Frame at ' });
  }
  return rows.sort((a, b) => a.seconds - b.seconds);
}

function QuickReading({
  note,
  jump,
  elapsed = 0,
  paginated,
}: {
  paginated?: boolean;
  note: string;
  jump?: (seconds: number) => void;
  elapsed?: number;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const rows = useMemo(() => {
    const moments = jump ? quickMoments(note) : [];
    if (moments.length) return moments;
    // Keep the DOM small even for an extended phone export or exhibit.
    return note
      .split(/\n\n+/)
      .flatMap(text => text.match(/[\s\S]{1,8192}/gu) ?? [])
      .map(text => ({ text, seconds: -1, time: '', frame: false }));
  }, [note, jump]);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term
      ? rows.filter(r => (r.time + ' ' + r.text).toLowerCase().includes(term))
      : rows;
  }, [query, rows]);
  // Seek the matching timestamp without rescanning the entire transcript on
  // every playback tick.
  let lower = 0;
  let upper = jump ? matches.length : 0;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (matches[middle].seconds <= elapsed) lower = middle + 1;
    else upper = middle;
  }
  const current = lower - 1;
  return (
    <div className="oq-reading">
      <div className="oq-tools">
        <input
          type="search"
          aria-label="Find in attachment"
          className="o-input"
          placeholder={paginated ? 'Find in this part' : 'Find in this file'}
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            setLimit(60);
          }}
        />
        {query && (
          <small role="status">
            {matches.length} {matches.length === 1 ? 'match' : 'matches'}
          </small>
        )}
      </div>
      <div className="oq-text" key={query} tabIndex={0}>
        {matches.slice(0, limit).map((r, i) =>
          jump && r.time ? (
            <div
              key={i}
              className="oq-moment"
              data-current={current === i || undefined}
            >
              <button
                type="button"
                className="ok-link"
                title={'Go to ' + r.time}
                onClick={() => jump(r.seconds)}
              >
                {r.time}
              </button>
              <div>
                {r.frame && <strong>Frame · </strong>}
                {r.text}
              </div>
            </div>
          ) : (
            <p key={i}>{r.text}</p>
          )
        )}
        {limit < matches.length && (
          <button
            type="button"
            className="o-btn"
            onClick={() => setLimit(n => n + 60)}
          >
            Show more
          </button>
        )}
      </div>
    </div>
  );
}

function QuickPlayer({
  kind,
  url,
  note,
  active,
  revision,
  clockRef,
  at,
  until,
  playback,
  paginated,
}: QuickCommand & {
  paginated: boolean;
  kind: 'video' | 'audio';
  url: string;
  note: string;
}) {
  const media = useRef<HTMLMediaElement | null>(null);
  useImperativeHandle(clockRef, () => () => media.current?.currentTime, []);
  const player = useRef<HTMLDivElement>(null);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);
  const handled = useRef(-1);
  const ref = useCallback((node: HTMLMediaElement | null) => {
    if (media.current && media.current !== node) media.current.pause();
    media.current = node;
  }, []);
  const jump = useCallback((seconds: number, play?: boolean) => {
    const el = media.current;
    if (!el || !Number.isFinite(seconds)) return;
    const target = Math.max(
      0,
      Math.min(seconds, Number.isFinite(el.duration) ? el.duration : Infinity)
    );
    el.currentTime = target;
    setElapsed(target);
    if (play) void el.play().catch(() => {});
  }, []);
  useLayoutEffect(() => {
    const el = media.current;
    if (el && ready && until !== undefined) return bindPlaybackEnd(el, until);
    return;
  }, [revision, until, ready, preview]);
  useLayoutEffect(() => {
    const el = media.current;
    if (!active) {
      el?.pause();
      return;
    }
    if (!el || !ready || handled.current === revision) return;
    handled.current = revision;
    if (at !== undefined) jump(at);
    if (playback === 'play') void el.play().catch(() => {});
    if (playback === 'pause') el.pause();
  }, [active, at, playback, revision, ready, jump]);
  const src = useMemo(() => {
    if (!preview) return url;
    const parsed = new URL(url, window.location.href);
    parsed.searchParams.set('playable', '1');
    return parsed.href;
  }, [preview, url]);
  const props = {
    src,
    preload: 'metadata',
    onLoadedMetadata: () => {
      const el = media.current;
      if (!el) return;
      el.playbackRate = rate;
      if (Number.isFinite(el.duration)) setDuration(el.duration);
      setReady(true);
    },
    onTimeUpdate: () => setElapsed(media.current?.currentTime ?? 0),
    onDurationChange: () => {
      const total = media.current?.duration;
      if (total && Number.isFinite(total)) setDuration(total);
    },
    onError: () => {
      setReady(false);
      if (!preview) {
        handled.current = -1;
        setPreview(true);
      } else setError(true);
    },
  };
  const id = useId();
  const [mode, setMode] = useState<'moments' | 'raw'>('moments');
  return (
    <section
      className={'odi-view odi-playback rec rec-' + kind}
      aria-label="Recording player"
    >
      <div className="rec-player" ref={player}>
        <div className="rec-stage">
          {kind === 'video' ? (
            <video
              {...props}
              ref={ref}
              aria-label="Original video"
              tabIndex={0}
            />
          ) : (
            <audio {...props} ref={ref} aria-label="Original audio" />
          )}
          {!ready && (
            <span className="rec-preparing" role="status">
              {!error && <span className="o-spinner" aria-hidden="true" />}
              {error
                ? 'Playback is unavailable. You can still save the original.'
                : preview
                  ? 'Preparing a compatible preview…'
                  : 'Opening recording…'}
            </span>
          )}
        </div>
        <MediaTransport
          kind={kind}
          media={media}
          player={player}
          elapsed={elapsed}
          total={duration}
          jump={jump}
          rate={rate}
          setRate={r => {
            if (media.current) media.current.playbackRate = r;
            setRate(r);
          }}
          finished={!!media.current?.ended}
          replay={() => jump(0, true)}
          ready={ready}
          parseTime={parseElapsedTimeInput}
        />
      </div>
      {preview && ready && (
        <div className="rec-notes">Playing a converted copy</div>
      )}
      <SegTabs<'moments' | 'raw'>
        label="Recording views"
        idPrefix={id}
        className="rec-tabs"
        value={mode}
        onChange={setMode}
        stretch
        options={[
          {
            value: 'moments',
            label: kind === 'video' ? 'Transcript and frames' : 'Transcript',
          },
          { value: 'raw', label: 'Source text' },
        ]}
      />
      <div
        className="rec-panel oq-panel"
        role="tabpanel"
        id={id + '-panel'}
        aria-labelledby={id + '-tab-' + mode}
      >
        <QuickReading
          key={mode}
          paginated={paginated}
          note={note}
          jump={mode === 'moments' ? jump : undefined}
          elapsed={elapsed}
        />
      </div>
    </section>
  );
}

function QuickPhoto({ name, url }: { name: string; url: string }) {
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  return (
    <section className="odi-view odi-photo" aria-label="Original image">
      <div className="odi-viewbar">
        <ZoomControls zoom={zoom} change={setZoom} />
      </div>
      <div className="odi-sheet-scroll" tabIndex={0}>
        {error ? (
          <p role="status">The image could not be shown.</p>
        ) : (
          <img
            className="odi-image"
            src={url}
            alt={'Original image: ' + name}
            style={{ width: zoom * 100 + '%' }}
            onError={() => setError(true)}
          />
        )}
      </div>
    </section>
  );
}

type QuickViewerProps = QuickCommand & {
  file: Attachment;
  move?: () => void;
  left: boolean;
};

export function QuickViewer(props: QuickViewerProps) {
  // Bulk opens should not start decoding every recording or fetching all
  // transcripts. Once visited, preserve the tab's position and controls.
  const [visited, setVisited] = useState(props.active);
  useLayoutEffect(() => {
    if (props.active) setVisited(true);
  }, [props.active]);
  return visited || props.active ? <QuickSource {...props} /> : null;
}

function QuickSource({ file, move, left, ...command }: QuickViewerProps) {
  const [note, setNote] = useState(file.note ?? '');
  const [part, setPart] = useState(0);
  const [reading, setReading] = useState(false);
  const bytes = file.noteBytes ?? 0;
  const chunk = 1024 * 1024;
  const paginated = bytes > 8 * chunk;
  const total = Math.ceil(bytes / chunk);
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<'source' | 'text'>('source');
  const id = useId();
  const kind = recordingKind(file.name);
  const pdf = /\.pdf$/i.test(file.name);
  const image = /\.(?:png|jpe?g|webp)$/i.test(file.name);
  const original = pdf || image;
  const url = 'ordin-shell://workspace/quick/' + encodeURIComponent(file.id);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (command.at !== undefined && pdf) setMode('source');
  }, [command.at, command.revision, pdf]);
  useEffect(() => {
    let live = true;
    const request = paginated
      ? window.ordinEvidence?.quickNoteChunk?.(file.id, part * chunk, chunk)
      : window.ordinEvidence?.quickNote?.(file.id);
    if (!request) return;
    if (paginated) setNote('');
    setReading(true);
    setIssue('');
    void request
      .then(r => {
        if (!live) return;
        if (r.ok) setNote(r.value);
        else setIssue(r.error);
      })
      .catch(() => {
        if (live) setIssue('Could not open the full reading.');
      })
      .finally(() => {
        if (live) setReading(false);
      });
    return () => {
      live = false;
    };
  }, [file.id, part, paginated, chunk]);
  async function save() {
    setSaving(true);
    setIssue('');
    try {
      const result = await window.ordinEvidence?.quickSave?.(file.id);
      if (!result?.ok)
        setIssue(result?.error ?? 'Could not save the original.');
    } catch {
      setIssue('Could not save the original.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="odi-inspector oq-view" aria-label="Chat attachment">
      <header className="odi-head">
        <div className="odi-heading">
          <h2>{file.name}</h2>
          <p className="odi-sub">
            <span>Chat attachment</span>
            <span>{displaySize(file.size)}</span>
            {kind && note.match(/\d+ sampled frames/) && (
              <span>{note.match(/\d+ sampled frames/)?.[0]}</span>
            )}
          </p>
        </div>
        <button
          type="button"
          className="o-btn"
          data-size="sm"
          onClick={() => void save()}
          disabled={saving}
        >
          Save original
        </button>
        {move && (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            aria-label={
              'Move viewer to the ' + (left ? 'right' : 'left') + ' side'
            }
            onClick={move}
          >
            {left ? <RightSidebarIcon /> : <SidebarIcon />}
          </button>
        )}
      </header>
      {paginated && (!original || mode === 'text') && (
        <div
          className="odi-controls"
          role="group"
          aria-label="Source text parts"
        >
          <button
            className="o-btn"
            type="button"
            data-size="sm"
            disabled={part === 0}
            onClick={() => setPart(n => n - 1)}
          >
            Previous
          </button>
          <span role="status">
            {reading ? 'Opening part ' : 'Text part '}
            {part + 1} of {total}
          </span>
          <button
            className="o-btn"
            type="button"
            data-size="sm"
            disabled={part + 1 >= total}
            onClick={() => setPart(n => n + 1)}
          >
            Next
          </button>
        </div>
      )}
      {issue && (
        <p className="odi-view-note" role="status">
          {issue}
        </p>
      )}
      {original && (
        <SegTabs<'source' | 'text'>
          idPrefix={id}
          label="Attachment view"
          value={mode}
          size="sm"
          onChange={setMode}
          options={[
            { value: 'source', label: 'Original' },
            { value: 'text', label: 'Source text' },
          ]}
        />
      )}
      <div
        className="odi-content"
        role={original ? 'tabpanel' : undefined}
        id={id + '-panel'}
        aria-labelledby={original ? id + '-tab-' + mode : undefined}
      >
        {kind ? (
          <QuickPlayer
            {...command}
            kind={kind}
            note={note}
            url={url}
            paginated={paginated}
          />
        ) : !original || mode === 'text' ? (
          <QuickReading key={part} note={note} paginated={paginated} />
        ) : pdf ? (
          <PdfOriginal
            quick
            projectId=""
            fileId={file.id}
            fileName={file.name}
            initial={
              command.at === undefined
                ? page
                : Math.max(1, Math.floor(command.at))
            }
            revision={command.revision}
            onPageChange={setPage}
          />
        ) : (
          <QuickPhoto name={file.name} url={url} />
        )}
      </div>
    </section>
  );
}
