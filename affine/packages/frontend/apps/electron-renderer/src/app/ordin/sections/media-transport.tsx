import './media-player.css';

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type CaseMoment,
  caseMomentLabel,
  momentNear,
  momentTicks,
} from './case-moments';

const noMoments: readonly CaseMoment[] = [];

/*
 * The recording player's controls, in plain words: one large play button,
 * back and forward ten seconds, a wide seek bar, the time, and labelled
 * buttons for going to a time, speed, sound and full screen. It drives the
 * media element that MediaOriginal already owns: loading, leasing,
 * compatibility windows and citation seeking stay in MediaOriginal and are
 * reached only through `jump`, `setRate` and the element itself.
 */

// Decoder times can land just under an exact-second stop. Allow the
// sub-millisecond difference in the label only, never in the media bounds.
const clockSeconds = (seconds: number) => Math.floor(Math.abs(seconds) + 0.001);

export function playbackClock(seconds: number) {
  const s = clockSeconds(seconds);
  return (
    (seconds < 0 ? '-' : '') +
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map(n => String(n).padStart(2, '0'))
      .join(':')
  );
}

/** A time the way people say it: "1:23", or "1:02:03" past the hour. */
export function plainClock(seconds: number) {
  const s = clockSeconds(seconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor(s / 60) % 60;
  return (
    (seconds < 0 ? '-' : '') +
    (hours ? hours + ':' + String(minutes).padStart(2, '0') : minutes) +
    ':' +
    String(s % 60).padStart(2, '0')
  );
}

export const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const frameStep = 1 / 30;

const glyph = (path: ReactNode, viewBox = '0 0 24 24') => (
  <svg
    viewBox={viewBox}
    aria-hidden="true"
    focusable="false"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {path}
  </svg>
);
export const transportIcons = {
  play: glyph(
    <path
      d="M8 5.6v12.8a.9.9 0 0 0 1.37.77l10.2-6.4a.9.9 0 0 0 0-1.54L9.37 4.83A.9.9 0 0 0 8 5.6Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  pause: glyph(
    <>
      <rect
        x="6.5"
        y="5"
        width="3.6"
        height="14"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="13.9"
        y="5"
        width="3.6"
        height="14"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
  replay: glyph(
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
      <path d="M4.5 4.5v3.8h3.8" />
    </>
  ),
  back: glyph(
    <>
      <path d="M4.2 12.5a7.8 7.8 0 1 0 2.3-5.5L4.2 9.2" />
      <path d="M4.2 4.6v4.6h4.6" />
      <text
        x="12.2"
        y="16.1"
        textAnchor="middle"
        fontSize="7.5"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
        fontFamily="Geist, system-ui, sans-serif"
      >
        10
      </text>
    </>
  ),
  forward: glyph(
    <>
      <path d="M19.8 12.5a7.8 7.8 0 1 1-2.3-5.5l2.3 2.2" />
      <path d="M19.8 4.6v4.6h-4.6" />
      <text
        x="11.8"
        y="16.1"
        textAnchor="middle"
        fontSize="7.5"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
        fontFamily="Geist, system-ui, sans-serif"
      >
        10
      </text>
    </>
  ),
  volume: glyph(
    <>
      <path d="M4.5 9.5h3l4.5-3.8v12.6l-4.5-3.8h-3z" fill="currentColor" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6" />
      <path d="M18 6.8a7.4 7.4 0 0 1 0 10.4" />
    </>
  ),
  low: glyph(
    <>
      <path d="M4.5 9.5h3l4.5-3.8v12.6l-4.5-3.8h-3z" fill="currentColor" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6" />
    </>
  ),
  muted: glyph(
    <>
      <path d="M4.5 9.5h3l4.5-3.8v12.6l-4.5-3.8h-3z" fill="currentColor" />
      <path d="m16 9.5 5 5m0-5-5 5" />
    </>
  ),
  fullscreen: glyph(
    <path d="M4.5 9V5.6c0-.6.5-1.1 1.1-1.1H9M15 4.5h3.4c.6 0 1.1.5 1.1 1.1V9M19.5 15v3.4c0 .6-.5 1.1-1.1 1.1H15M9 19.5H5.6c-.6 0-1.1-.5-1.1-1.1V15" />
  ),
  exitFullscreen: glyph(
    <path d="M9 4.5V8c0 .6-.4 1-1 1H4.5M19.5 9H16c-.6 0-1-.4-1-1V4.5M15 19.5V16c0-.6.4-1 1-1h3.5M4.5 15H8c.6 0 1 .4 1 1v3.5" />
  ),
  keyboard: glyph(
    <>
      <rect x="2.8" y="6" width="18.4" height="12" rx="2.2" />
      <path
        d="M6.5 9.6h.01M9.5 9.6h.01M12.5 9.6h.01M15.5 9.6h.01M17.5 9.6h.01M6.5 12.4h.01M17.5 12.4h.01M9.5 12.4h5M8 15.2h8"
        strokeWidth="2"
      />
    </>
  ),
  audio: glyph(
    <>
      <path d="M3.5 13.5v-1a8.5 8.5 0 0 1 17 0v1" />
      <rect x="3.5" y="13" width="4" height="6.5" rx="1.6" />
      <rect x="16.5" y="13" width="4" height="6.5" rx="1.6" />
    </>
  ),
};

export const playerShortcuts: [keys: string[], action: string][] = [
  [['Space', 'K'], 'Play or pause'],
  [['J', 'L'], 'Back or forward 10 seconds'],
  [['←', '→'], 'Back or forward 1 second'],
  [['Shift', '← →'], 'Back or forward 5 seconds'],
  [[',', '.'], 'Step about one frame (paused)'],
  [['0–9'], 'Jump to 0–90%'],
  [['M'], 'Mute'],
  [['F'], 'Full screen'],
  [['?'], 'Show this list over the player'],
];

type Placement = { side: 'up' | 'down'; align: 'start' | 'end' };
/** Open a small panel where it fits inside the recording pane. */
function placementFor(
  anchor: HTMLElement | null,
  height: number,
  width: number
): Placement {
  if (!anchor) return { side: 'down', align: 'end' };
  const box = anchor.getBoundingClientRect();
  const pane = (
    anchor.closest('.rec') ?? anchor.closest('.rec-player')
  )?.getBoundingClientRect();
  const above = box.top - (pane ? Math.max(0, pane.top) : 0);
  const below =
    (pane ? Math.min(window.innerHeight, pane.bottom) : window.innerHeight) -
    box.bottom;
  return {
    side: below >= height + 12 || below >= above ? 'down' : 'up',
    align: box.right - (pane?.left ?? 0) >= width + 8 ? 'end' : 'start',
  };
}

/** A small panel that opens beside its button and closes on a click outside. */
export function usePopover<T extends HTMLElement = HTMLButtonElement>() {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({
    side: 'down',
    align: 'end',
  });
  const anchor = useRef<T>(null);
  const panel = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);
  const toggle = (height: number, width = 240) => {
    if (!open) {
      setPlacement(placementFor(anchor.current, height, width));
      returnTo.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    setOpen(value => !value);
  };
  const dismiss = (refocus = true) => {
    setOpen(false);
    if (refocus)
      (anchor.current?.matches('button')
        ? anchor.current
        : returnTo.current
      )?.focus();
  };
  return { open, placement, anchor, panel, toggle, dismiss };
}

function fullTime(player: HTMLMediaElement) {
  const start = Number(player.dataset.previewStart ?? 0) || 0;
  const origin = player.seekable?.length
    ? Math.max(0, player.seekable.start(0))
    : 0;
  return start + Math.max(0, player.currentTime - origin);
}

export function MediaTransport({
  kind,
  media,
  player,
  elapsed,
  total,
  jump,
  rate,
  setRate,
  finished,
  replay,
  ready,
  parseTime,
  moments = noMoments,
}: {
  kind: 'video' | 'audio';
  media: RefObject<HTMLMediaElement | null>;
  /** Wraps the stage and these controls: keyboard scope and full-screen target. */
  player: RefObject<HTMLDivElement | null>;
  elapsed: number;
  total?: number;
  jump: (seconds: number, continuePlaying?: boolean) => void;
  rate: number;
  setRate: (rate: number) => void;
  finished: boolean;
  replay: () => void;
  ready: boolean;
  fileName?: string;
  /** Reads a typed time such as "1:23". Offers "Go to time" when given. */
  parseTime?: (text: string) => number | undefined;
  /** Case-overview moments in this recording, marked on the seek bar. */
  moments?: readonly CaseMoment[];
}) {
  const [paused, setPaused] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [waiting, setWaiting] = useState(false);
  const [buffered, setBuffered] = useState<[number, number][]>([]);
  const [live, setLive] = useState(elapsed);
  const [scrub, setScrub] = useState<number>();
  const [hover, setHover] = useState<{
    x: number;
    at: number;
    width: number;
  }>();
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [flash, setFlash] = useState<{ text: string; key: number }>();
  const [typedTime, setTypedTime] = useState('');
  const [typedTimeError, setTypedTimeError] = useState('');
  const dragging = useRef<number | undefined>(undefined);
  const goTo = usePopover();
  const speed = usePopover();
  const keys = usePopover<HTMLSpanElement>();
  const typedTimeId = useId();
  const length = total && total > 0 ? total : 0;
  const now = useCallback(() => {
    const element = media.current;
    return element && element.readyState >= 1 ? fullTime(element) : elapsed;
  }, [media, elapsed]);

  const sync = useCallback(() => {
    const element = media.current;
    setPaused(!element || element.paused);
    setMuted(!!element?.muted);
    setVolume(element ? element.volume : 1);
    if (!element) {
      setBuffered([]);
      return;
    }
    const start = Number(element.dataset.previewStart ?? 0) || 0;
    const origin = element.seekable?.length
      ? Math.max(0, element.seekable.start(0))
      : 0;
    const ranges: [number, number][] = [];
    const loaded = element.buffered;
    for (let i = 0; i < (loaded?.length ?? 0); i++)
      ranges.push([
        start + loaded.start(i) - origin,
        start + loaded.end(i) - origin,
      ]);
    setBuffered(ranges);
  }, [media]);

  // Media events do not bubble, so listen in the capture phase on the
  // player wrapper; this follows every element MediaOriginal mounts.
  useEffect(() => {
    const root = player.current;
    if (!root) return;
    const onWaiting = (event: Event) => {
      if (event.target === media.current) setWaiting(true);
    };
    const onFlow = (event: Event) => {
      if (event.target === media.current) {
        setWaiting(!!media.current?.seeking);
        sync();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (
        event.target instanceof HTMLVideoElement &&
        event.target === media.current
      )
        toggleRef.current();
    };
    const onDouble = (event: MouseEvent) => {
      if (
        event.target instanceof HTMLVideoElement &&
        event.target === media.current
      )
        void fullscreenRef.current().catch(() => {});
    };
    const flow = [
      'play',
      'pause',
      'playing',
      'volumechange',
      'progress',
      'loadedmetadata',
      'loadeddata',
      'emptied',
      'seeked',
      'canplay',
      'ended',
    ];
    flow.forEach(type => root.addEventListener(type, onFlow, true));
    root.addEventListener('waiting', onWaiting, true);
    root.addEventListener('seeking', onWaiting, true);
    root.addEventListener('click', onClick);
    root.addEventListener('dblclick', onDouble);
    sync();
    return () => {
      flow.forEach(type => root.removeEventListener(type, onFlow, true));
      root.removeEventListener('waiting', onWaiting, true);
      root.removeEventListener('seeking', onWaiting, true);
      root.removeEventListener('click', onClick);
      root.removeEventListener('dblclick', onDouble);
    };
  }, [player, media, sync]);
  useEffect(sync, [sync, ready, finished]);

  // A smooth playhead while playing; the clock text keeps MediaOriginal's
  // saved elapsed time.
  useEffect(() => {
    if (paused) {
      setLive(elapsed);
      return;
    }
    let frame = 0;
    const tick = () => {
      const element = media.current;
      if (element) setLive(fullTime(element));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, elapsed, media]);

  useEffect(() => {
    const onChange = () => {
      setFullscreen(document.fullscreenElement === player.current);
      sync();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [player, sync]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(undefined), 650);
    return () => window.clearTimeout(timer);
  }, [flash]);
  const show = (text: string) => setFlash({ text, key: Date.now() });

  const toggle = () => {
    if (finished) {
      replay();
      return;
    }
    const element = media.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  };
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const skip = (delta: number) => {
    const target = Math.max(0, Math.min(length || Infinity, now() + delta));
    jump(target);
    setLive(target);
    show((delta > 0 ? '+' : '−') + formatDelta(Math.abs(delta)));
  };
  const step = (direction: 1 | -1) => {
    const element = media.current;
    if (!element || !element.paused) return;
    jump(Math.max(0, now() + direction * frameStep));
  };
  const toggleMute = () => {
    const element = media.current;
    if (!element) return;
    element.muted = !element.muted;
    if (!element.muted && element.volume === 0) element.volume = 0.5;
    show(element.muted ? 'Sound off' : 'Sound on');
  };
  const changeVolume = (value: number) => {
    const element = media.current;
    if (!element) return;
    element.volume = value;
    element.muted = value === 0;
  };
  const toggleFullscreen = async () => {
    if (kind !== 'video') return;
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    if (expanded) {
      setExpanded(false);
      return;
    }
    const target = player.current;
    try {
      if (!target?.requestFullscreen || !document.fullscreenEnabled)
        throw new Error('unavailable');
      await target.requestFullscreen();
    } catch {
      // The desktop shell may refuse element full screen; fill the pane.
      setExpanded(true);
    }
  };
  const fullscreenRef = useRef(toggleFullscreen);
  fullscreenRef.current = toggleFullscreen;
  const chooseRate = (value: number) => {
    setRate(value);
    show(formatRate(value));
  };
  const goToTypedTime = () => {
    const seconds = parseTime?.(typedTime);
    if (seconds === undefined) {
      setTypedTimeError(
        'Type a time like 1:23, or 1:02:03 for a long recording.'
      );
      return;
    }
    if (!length) {
      setTypedTimeError(
        'The recording is still loading. Try again in a moment.'
      );
      return;
    }
    if (seconds > length + 0.001) {
      setTypedTimeError(
        'This recording is only ' + plainClock(length) + ' long.'
      );
      return;
    }
    setTypedTimeError('');
    setTypedTime('');
    jump(seconds);
    setLive(seconds);
    goTo.dismiss();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'input:not([type="range"]), textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]'
      )
    )
      return;
    const onButton = !!target.closest('button');
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const key = event.key;
    if (
      target.matches('.rec-volume') &&
      [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ].includes(key)
    )
      return;
    if ((key === ' ' && !onButton) || key === 'k' || key === 'K') {
      handled();
      toggle();
    } else if (key === 'j' || key === 'J') {
      handled();
      skip(-10);
    } else if (key === 'l' || key === 'L') {
      handled();
      skip(10);
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      handled();
      skip((key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 5 : 1));
    } else if (key === ',' || key === '.') {
      handled();
      step(key === ',' ? -1 : 1);
    } else if (key === 'm' || key === 'M') {
      handled();
      toggleMute();
    } else if ((key === 'f' || key === 'F') && kind === 'video') {
      handled();
      void toggleFullscreen().catch(() => {});
    } else if (key === '?') {
      handled();
      keys.toggle(380, 300);
    } else if (/^[0-9]$/.test(key) && length) {
      handled();
      const target = (length * Number(key)) / 10;
      jump(target);
      setLive(target);
    } else if (key === 'Home' && !target.matches('input')) {
      handled();
      jump(0);
    } else if (key === 'Escape' && expanded) {
      handled();
      setExpanded(false);
    }
  };

  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;
  useEffect(() => {
    const root = player.current;
    if (!root) return;
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    root.addEventListener('keydown', listener);
    return () => root.removeEventListener('keydown', listener);
  }, [player]);

  useLayoutEffect(() => {
    const root = player.current;
    if (!root) return;
    if (expanded) root.dataset.expanded = '';
    else delete root.dataset.expanded;
  }, [expanded, player]);

  const shown = scrub ?? (paused ? elapsed : live);
  const percent = length ? Math.min(100, (shown / length) * 100) : 0;
  const silent = muted || volume === 0;
  const ticks = useMemo(() => momentTicks(moments, length), [moments, length]);
  const hoverMoment =
    hover && moments.length && length
      ? momentNear(
          moments,
          hover.at,
          Math.max(1, (6 / Math.max(1, hover.width)) * length)
        )
      : undefined;
  const pointerTime = (element: HTMLInputElement, clientX: number) => {
    const { left, width } = element.getBoundingClientRect();
    return Math.min(
      length,
      Math.max(0, ((clientX - left) * length) / Math.max(1, width))
    );
  };
  const cancelDrag = () => {
    dragging.current = undefined;
    setScrub(undefined);
  };
  const commit = (value: number) => {
    setScrub(undefined);
    jump(value);
    setLive(value);
  };
  const playLabel = finished ? 'Replay recording' : paused ? 'Play' : 'Pause';

  return (
    <>
      {kind === 'video' && ready && paused && !finished && !waiting && (
        <span className="rec-stage-play" aria-hidden="true">
          {transportIcons.play}
        </span>
      )}
      {kind === 'video' && waiting && !paused && (
        <span className="rec-stage-wait o-spinner" aria-hidden="true" />
      )}
      {kind === 'video' && flash && (
        <span className="rec-stage-flash" key={flash.key} aria-hidden="true">
          {flash.text}
        </span>
      )}
      <div
        className="rec-controls"
        data-placeholder={!ready && !finished ? '' : undefined}
      >
        <div
          className="rec-seek"
          data-scrubbing={scrub === undefined ? undefined : ''}
          onPointerMove={event => {
            if (!length) return;
            const box = event.currentTarget.getBoundingClientRect();
            const x = Math.max(
              0,
              Math.min(box.width, event.clientX - box.left)
            );
            setHover({ x, at: (x / box.width) * length, width: box.width });
          }}
          onPointerLeave={() => setHover(undefined)}
        >
          <div className="rec-seek-rail" aria-hidden="true">
            {length > 0 &&
              buffered.map(([start, end], index) => (
                <span
                  key={index}
                  className="rec-seek-loaded"
                  style={{
                    left: Math.max(0, (start / length) * 100) + '%',
                    width:
                      Math.max(
                        0,
                        Math.min(100, ((end - start) / length) * 100)
                      ) + '%',
                  }}
                />
              ))}
            <span
              className="rec-seek-played"
              style={{ width: percent + '%' }}
            />
          </div>
          {ticks.length > 0 && (
            <div className="rec-seek-marks" aria-hidden="true">
              {ticks.map(tick => (
                <span
                  key={tick.at}
                  data-conflict={tick.conflict ? '' : undefined}
                  style={{ left: (tick.at / length) * 100 + '%' }}
                />
              ))}
            </div>
          )}
          <span
            className="rec-seek-head"
            aria-hidden="true"
            style={{ left: percent + '%' }}
          />
          <input
            className="rec-seek-input"
            type="range"
            aria-label="Seek in full recording"
            min={0}
            max={length || 1}
            step="any"
            disabled={!length}
            value={Math.min(shown, length || 0)}
            aria-valuetext={plainClock(shown) + ' elapsed'}
            onPointerDown={event => {
              if (event.button !== 0 || dragging.current !== undefined) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              dragging.current = event.pointerId;
              setScrub(pointerTime(event.currentTarget, event.clientX));
            }}
            onPointerMove={event => {
              if (dragging.current === event.pointerId)
                setScrub(pointerTime(event.currentTarget, event.clientX));
            }}
            onPointerUp={event => {
              if (dragging.current !== event.pointerId) return;
              dragging.current = undefined;
              commit(pointerTime(event.currentTarget, event.clientX));
            }}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
            onChange={event => {
              if (dragging.current === undefined)
                commit(Number(event.target.value));
            }}
          />
          {hover && (
            <span
              className="rec-seek-tip"
              aria-hidden="true"
              data-moment={hoverMoment ? '' : undefined}
              style={{
                left:
                  (hoverMoment
                    ? Math.max(
                        Math.min(150, hover.width / 2),
                        Math.min(hover.x, hover.width - 150)
                      )
                    : Math.max(22, Math.min(hover.x, hover.width - 22))) + 'px',
              }}
            >
              {plainClock(hover.at)}
              {hoverMoment && (
                <>
                  <span className="rec-seek-tip-kind">
                    {' · ' + caseMomentLabel[hoverMoment.kind]}
                  </span>
                  <span className="rec-seek-tip-text">{hoverMoment.text}</span>
                </>
              )}
            </span>
          )}
        </div>
        <div className="rec-controls-row">
          <div className="rec-controls-main">
            <button
              type="button"
              className="rec-play"
              aria-label={playLabel}
              aria-keyshortcuts="K"
              title={finished ? playLabel : playLabel + ' (K)'}
              disabled={!ready && !finished}
              onClick={toggle}
            >
              {finished
                ? transportIcons.replay
                : paused
                  ? transportIcons.play
                  : transportIcons.pause}
            </button>
            <button
              type="button"
              className="rec-ctl rec-skip"
              aria-label="Back 10 seconds"
              aria-keyshortcuts="J"
              title="Back 10 seconds (J)"
              onClick={() => skip(-10)}
            >
              {transportIcons.back}
              <span className="rec-skip-word">Back 10 s</span>
            </button>
            <button
              type="button"
              className="rec-ctl rec-skip"
              aria-label="Forward 10 seconds"
              aria-keyshortcuts="L"
              title="Forward 10 seconds (L)"
              onClick={() => skip(10)}
            >
              <span className="rec-skip-word">Forward 10 s</span>
              {transportIcons.forward}
            </button>
            <span className="rec-time">
              <span aria-label="Clip elapsed time" className="rec-time-now">
                {plainClock(elapsed)}
                <span className="o-visually-hidden"> elapsed</span>
              </span>
              <span className="rec-time-total">
                <span aria-hidden="true"> / </span>
                <span className="o-visually-hidden">of </span>
                {length ? plainClock(length) : '–:––'}
              </span>
            </span>
          </div>
          <div className="rec-controls-more">
            {parseTime && (
              <div className="rec-pop-anchor">
                <button
                  ref={goTo.anchor}
                  type="button"
                  className="rec-ctl"
                  aria-haspopup="dialog"
                  aria-expanded={goTo.open}
                  title="Jump to a time you type"
                  onClick={() => {
                    setTypedTimeError('');
                    goTo.toggle(170, 260);
                  }}
                >
                  Go to time
                </button>
                {goTo.open && (
                  <div
                    ref={goTo.panel}
                    className="rec-pop rec-goto"
                    data-side={goTo.placement.side}
                    data-align={goTo.placement.align}
                    role="dialog"
                    aria-label="Go to a time in this recording"
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        goTo.dismiss();
                      }
                    }}
                  >
                    <form
                      onSubmit={event => {
                        event.preventDefault();
                        goToTypedTime();
                      }}
                    >
                      <label className="rec-pop-title" htmlFor={typedTimeId}>
                        Type a time
                      </label>
                      <div className="rec-goto-row">
                        <input
                          id={typedTimeId}
                          className="rec-field"
                          value={typedTime}
                          placeholder="1:23"
                          autoComplete="off"
                          // The field opens on request, so it may take focus.
                          // eslint-disable-next-line jsx-a11y/no-autofocus
                          autoFocus
                          onChange={event => {
                            setTypedTime(event.target.value);
                            setTypedTimeError('');
                          }}
                        />
                        <button
                          type="submit"
                          className="o-btn"
                          data-variant="primary"
                        >
                          Go
                        </button>
                      </div>
                      {typedTimeError ? (
                        <p className="rec-pop-error" role="status">
                          {typedTimeError}
                        </p>
                      ) : (
                        <p className="rec-pop-hint">
                          Minutes and seconds, like 1:23.
                          {length > 0 &&
                            ' This recording is ' +
                              plainClock(length) +
                              ' long.'}
                        </p>
                      )}
                    </form>
                  </div>
                )}
              </div>
            )}
            <div className="rec-pop-anchor">
              <button
                ref={speed.anchor}
                type="button"
                className="rec-ctl"
                aria-label={'Speed, ' + rateName(rate)}
                aria-haspopup="menu"
                aria-expanded={speed.open}
                title="How fast the recording plays"
                onClick={() =>
                  speed.toggle(playbackRates.length * 40 + 52, 200)
                }
              >
                Speed <b>{formatRate(rate)}</b>
              </button>
              {speed.open && (
                <SpeedMenu
                  panel={speed.panel}
                  placement={speed.placement}
                  rate={rate}
                  choose={value => {
                    chooseRate(value);
                    speed.dismiss();
                  }}
                  dismiss={speed.dismiss}
                />
              )}
            </div>
            <div className="rec-sound">
              <button
                type="button"
                className="rec-ctl"
                aria-label={silent ? 'Turn sound on' : 'Turn sound off'}
                aria-keyshortcuts="M"
                title={silent ? 'Turn sound on (M)' : 'Turn sound off (M)'}
                disabled={!ready}
                onClick={toggleMute}
              >
                {silent
                  ? transportIcons.muted
                  : volume < 0.5
                    ? transportIcons.low
                    : transportIcons.volume}
                <span>{silent ? 'Sound off' : 'Sound'}</span>
              </button>
              <input
                type="range"
                className="rec-volume"
                aria-label="Volume"
                title="Volume"
                min={0}
                max={1}
                step={0.05}
                disabled={!ready}
                value={silent ? 0 : volume}
                aria-valuetext={Math.round((silent ? 0 : volume) * 100) + '%'}
                style={
                  { '--rec-level': (silent ? 0 : volume) * 100 + '%' } as never
                }
                onChange={event => changeVolume(Number(event.target.value))}
              />
            </div>
            {kind === 'video' && (
              <button
                type="button"
                className="rec-ctl"
                aria-keyshortcuts="F"
                title={
                  fullscreen || expanded
                    ? 'Exit full screen (F)'
                    : 'Full screen (F)'
                }
                onClick={() => void toggleFullscreen()}
              >
                {fullscreen || expanded
                  ? transportIcons.exitFullscreen
                  : transportIcons.fullscreen}
                <span>
                  {fullscreen || expanded ? 'Exit full screen' : 'Full screen'}
                </span>
              </button>
            )}
          </div>
        </div>
        <span className="rec-pop-anchor rec-keys-anchor" ref={keys.anchor}>
          {keys.open && (
            <div
              ref={keys.panel}
              className="rec-pop rec-keys"
              data-side={keys.placement.side}
              data-align="end"
              role="dialog"
              aria-label="Player keyboard shortcuts"
              tabIndex={-1}
              onKeyDown={event => {
                if (event.key === 'Escape' || event.key === '?') {
                  event.preventDefault();
                  event.stopPropagation();
                  keys.dismiss();
                }
              }}
            >
              <p className="rec-pop-title">Keyboard shortcuts</p>
              <PlayerShortcuts kind={kind} />
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                onClick={() => keys.dismiss()}
              >
                Close
              </button>
            </div>
          )}
        </span>
      </div>
    </>
  );
}

/** The player's keyboard shortcuts as a plain list. */
export function PlayerShortcuts({ kind }: { kind: 'video' | 'audio' }) {
  return (
    <dl className="rec-keys-list">
      {playerShortcuts
        .filter(([k]) => kind === 'video' || k[0] !== 'F')
        .map(([k, action]) => (
          <div key={action}>
            <dt>
              {k.map(part => (
                <kbd key={part}>{part}</kbd>
              ))}
            </dt>
            <dd>{action}</dd>
          </div>
        ))}
    </dl>
  );
}

function formatRate(value: number) {
  return value + '×';
}
function rateName(value: number) {
  return value === 1 ? 'normal' : value + ' times';
}
function formatDelta(seconds: number) {
  return seconds < 1 ? 'frame' : seconds + ' s';
}

function SpeedMenu({
  panel,
  placement,
  rate,
  choose,
  dismiss,
}: {
  panel: RefObject<HTMLDivElement | null>;
  placement: Placement;
  rate: number;
  choose: (value: number) => void;
  dismiss: () => void;
}) {
  useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true });
  }, [panel]);
  return (
    <div
      ref={panel}
      className="rec-pop rec-speed"
      data-side={placement.side}
      data-align={placement.align}
      role="menu"
      aria-label="Playback speed"
      onKeyDown={event => {
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            '[role="menuitemradio"]'
          )
        );
        const at = items.indexOf(document.activeElement as HTMLElement);
        let next = -1;
        if (event.key === 'ArrowDown') next = (at + 1) % items.length;
        else if (event.key === 'ArrowUp')
          next = (at - 1 + items.length) % items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        else if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
          return;
        }
        if (next >= 0) {
          event.preventDefault();
          items[next].focus();
        }
      }}
    >
      <p className="rec-pop-title" aria-hidden="true">
        Playing speed
      </p>
      {playbackRates.map(value => (
        <button
          key={value}
          type="button"
          role="menuitemradio"
          aria-checked={value === rate}
          tabIndex={value === rate ? 0 : -1}
          onClick={() => choose(value)}
        >
          <span className="rec-speed-check" aria-hidden="true">
            {value === rate ? '✓' : ''}
          </span>
          {formatRate(value)}
          <span className="rec-speed-note">
            {value === 1 ? 'Normal' : value < 1 ? 'Slower' : 'Faster'}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * One named tool under "More tools": a title and one sentence that says what
 * it is for, opening to the tool itself.
 */
export function ToolSection({
  title,
  about,
  children,
  open,
}: {
  title: string;
  about: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="rec-tool" open={open || undefined}>
      <summary>
        <span className="rec-tool-title">{title}</span>
        <span className="rec-tool-about">{about}</span>
      </summary>
      <div className="rec-tool-body">{children}</div>
    </details>
  );
}
