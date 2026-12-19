import './presentation.css';

import type { PdfPreview } from '@affine/electron/ordin-discovery';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { SectionPageProps } from '../workspace-state';
import { transportIcons } from './media-transport';
import {
  approvedMedia,
  approvedPage,
  type MediaApproval,
} from './presentation-rules';

type PublicExhibit = { id: string; projectId: string };

function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}
function useVerified(file: PublicExhibit) {
  const [state, setState] = useState<
    'checking' | 'current' | 'changed' | 'unavailable'
  >('checking');
  useEffect(() => {
    let live = true;
    const verify = window.ordinDiscovery?.verifyOriginal;
    if (!verify || !file.projectId) {
      setState('unavailable');
      return;
    }
    verify(file.projectId, file.id).then(
      result => {
        if (live) setState(result.ok ? result.value : 'unavailable');
      },
      () => {
        if (live) setState('unavailable');
      }
    );
    return () => {
      live = false;
    };
  }, [file.projectId, file.id]);
  return state;
}
export function presentationUrl(
  file: PublicExhibit,
  lease: string,
  approval: MediaApproval
) {
  const query = new URLSearchParams({ lease });
  if (approval.mode === 'interval') {
    query.set('preview', String(approval.start));
    query.set('end', String(approval.end));
  } else query.set('frame', String(approval.start));
  if (approval.track !== undefined) query.set('track', String(approval.track));
  return (
    '/original/' +
    encodeURIComponent(file.projectId || '') +
    '/' +
    encodeURIComponent(file.id) +
    '?' +
    query.toString()
  );
}
export function BoundedPdf({
  file,
  page,
  rehearsal = false,
}: {
  file: PublicExhibit;
  page: number;
  rehearsal?: boolean;
}) {
  const [preview, setPreview] = useState<PdfPreview>();
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    setPreview(undefined);
    setFailed(false);
    const read = window.ordinDiscovery?.pdfPage;
    if (!read || !file.projectId) {
      setFailed(true);
      return;
    }
    const requestId = crypto.randomUUID();
    read(file.projectId, file.id, page, 'high', requestId).then(
      result => {
        if (!live) return;
        if (result.ok && result.value.page === page) setPreview(result.value);
        else setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      }
    );
    return () => {
      live = false;
      void window.ordinDiscovery?.cancelPreview?.(requestId).catch(() => {});
    };
  }, [file.projectId, file.id, page]);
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
  if (failed)
    return rehearsal ? (
      <p role="status">
        This page could not be opened. Check the original in Files.
      </p>
    ) : (
      <BlankPublic />
    );
  return (
    <section
      className="odi-view ordin-bounded-pdf"
      aria-label={rehearsal ? 'Rehearsal PDF page' : 'Approved PDF page'}
    >
      <p className="ordin-approved-label">
        {rehearsal ? 'Preview' : 'Approved'} page {page}
      </p>
      {preview ? (
        <canvas
          ref={canvas}
          role="img"
          aria-label={
            (rehearsal ? 'Preview PDF page ' : 'Approved PDF page ') + page
          }
          className="odi-page"
          width={preview.width}
          height={preview.height}
          style={{ aspectRatio: preview.width + '/' + preview.height }}
        />
      ) : (
        <p role="status" className="ordin-presentation-wait">
          {rehearsal ? 'Loading preview…' : 'Loading approved page…'}
        </p>
      )}
    </section>
  );
}
function BoundedMedia({
  file,
  kind,
  approval,
  lease,
}: {
  file: PublicExhibit;
  kind: 'audio' | 'video';
  approval: Extract<MediaApproval, { mode: 'interval' }>;
  lease: string;
}) {
  const verified = useVerified(file);
  const media = useRef<HTMLMediaElement | null>(null);
  const duration = approval.end - approval.start;
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);
  const src = presentationUrl(file, lease, approval);
  const clamp = (value: number) => Math.max(0, Math.min(duration, value));
  const finish = () => {
    const player = media.current;
    if (!player || finished) return;
    player.pause();
    player.currentTime = clamp(duration);
    setPosition(duration);
    setFinished(true);
    setPlaying(false);
  };
  const enforce = () => {
    const player = media.current;
    if (!player) return;
    if (player.currentTime < -0.03 || player.currentTime > duration + 0.03)
      player.currentTime = clamp(player.currentTime);
    setPosition(clamp(player.currentTime));
    if (player.currentTime >= duration - 0.04) finish();
  };
  const replay = () => {
    const player = media.current;
    if (!player) return;
    player.currentTime = 0;
    setPosition(0);
    setFinished(false);
    void player.play().catch(() => {});
  };
  const toggle = () => {
    const player = media.current;
    if (!player) return;
    if (playing) player.pause();
    else if (finished || player.currentTime >= duration - 0.04) replay();
    else void player.play().catch(() => {});
  };
  if (verified === 'checking')
    return (
      <p role="status" className="ordin-presentation-wait">
        Checking the approved original…
      </p>
    );
  if (verified !== 'current') return <BlankPublic />;
  const setMediaElement = (element: HTMLMediaElement | null) => {
    media.current = element;
  };
  const props = {
    src,
    preload: 'auto',
    onLoadedMetadata: () => {
      setPosition(0);
    },
    onTimeUpdate: enforce,
    onSeeked: enforce,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: finish,
  };
  return (
    <section
      className={'odi-view odi-playback ordin-bounded-media odi-' + kind}
      aria-label="Approved media interval"
    >
      <div className="odi-media-stage ordin-media-stage">
        {kind === 'video' ? (
          <video
            ref={setMediaElement}
            {...props}
            aria-label="Approved video interval"
          />
        ) : (
          <>
            <audio
              ref={setMediaElement}
              {...props}
              aria-label="Approved audio interval"
            />
            <p className="ordin-audio-panel">
              <span className="ordin-audio-glyph">{transportIcons.audio}</span>
              Approved audio interval
            </p>
          </>
        )}
      </div>
      <div className="odi-controls odi-transport ordin-interval-controls">
        <button type="button" className="ordin-interval-play" onClick={toggle}>
          {playing
            ? transportIcons.pause
            : finished
              ? transportIcons.replay
              : transportIcons.play}
          {playing
            ? 'Pause interval'
            : finished
              ? 'Replay interval'
              : 'Play interval'}
        </button>
        <label className="ordin-interval-seek">
          <span className="o-visually-hidden">
            Seek within approved interval{' '}
          </span>
          <input
            style={{
              ['--ordin-seek' as string]:
                (duration > 0 ? (clamp(position) / duration) * 100 : 0) + '%',
            }}
            aria-label="Seek within approved interval"
            type="range"
            min={0}
            max={duration}
            step="0.01"
            value={clamp(position)}
            onChange={event => {
              const player = media.current;
              if (!player) return;
              player.currentTime = clamp(Number(event.currentTarget.value));
              setFinished(false);
              enforce();
            }}
          />
        </label>
        <span
          className="ordin-interval-time"
          aria-label="Approved interval elapsed time"
        >
          {clock(position)} / {clock(duration)} approved interval
        </span>
        {finished && (
          <span role="status" className="ordin-interval-ended">
            Approved interval ended.
          </span>
        )}
      </div>
    </section>
  );
}
function BoundedStill({
  file,
  approval,
  lease,
}: {
  file: PublicExhibit;
  approval: Extract<MediaApproval, { mode: 'frame' }>;
  lease: string;
}) {
  const verified = useVerified(file);
  if (verified === 'checking')
    return (
      <p role="status" className="ordin-presentation-wait">
        Checking the approved original…
      </p>
    );
  if (verified !== 'current') return <BlankPublic />;
  return (
    <section
      className="odi-view ordin-bounded-still"
      aria-label="Approved video frame"
    >
      <p className="ordin-approved-label">Approved video frame</p>
      <img
        src={presentationUrl(file, lease, approval)}
        alt="Approved video frame"
      />
    </section>
  );
}
function BlankPublic() {
  return (
    <main
      className="ordin-presentation"
      aria-label="Public exhibit presentation"
    >
      <p role="status" className="ordin-presentation-blank">
        No approved exhibit selected.
      </p>
    </main>
  );
}
export function PresentationPage({ route }: Pick<SectionPageProps, 'route'>) {
  if (
    route.section !== 'presentation' ||
    !route.projectId ||
    !route.id ||
    !route.presentationKind
  )
    return <BlankPublic />;
  const file = { projectId: route.projectId, id: route.id };
  const kind = route.presentationKind;
  const publicTitle = (
    <p className="ordin-presentation-locator">Presented exhibit</p>
  );
  if (kind === 'pdf') {
    const page = approvedPage(route.locator);
    if (!page || (typeof route.pdfPages === 'number' && page > route.pdfPages))
      return <BlankPublic />;
    return (
      <main
        className="ordin-presentation"
        aria-label="Public exhibit presentation"
      >
        {publicTitle}
        <BoundedPdf file={file} page={page} />
      </main>
    );
  }
  if (kind === 'audio' || kind === 'video') {
    const decision = approvedMedia(route.locator, kind);
    if (!decision.approval || !route.lease) return <BlankPublic />;
    return (
      <main
        className="ordin-presentation"
        aria-label="Public exhibit presentation"
      >
        {publicTitle}
        {decision.approval.mode === 'interval' ? (
          <BoundedMedia
            file={file}
            kind={kind}
            approval={decision.approval}
            lease={route.lease}
          />
        ) : kind === 'video' ? (
          <BoundedStill
            file={file}
            approval={decision.approval}
            lease={route.lease}
          />
        ) : (
          <BlankPublic />
        )}
      </main>
    );
  }
  return <BlankPublic />;
}
