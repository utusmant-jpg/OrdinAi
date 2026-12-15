import './recording-panels.css';

import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import {
  recordingKind,
  requiresRecordingPreview,
  type SoundAlignment,
} from '@affine/electron/ordin-recordings';
import {
  createRef,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import { MediaTransport, ToolSection } from './media-transport';
import { type ClockFit, suggestClocks } from './recording-clock';
import {
  MatchingAngles,
  ReadingAtTime,
  useRecordingReadings,
} from './recording-clock-view';

type FitRange = Pick<ClockFit, 'start' | 'end' | 'matches' | 'maxResidual'> & {
  sound?: true;
};

const origin = (element: HTMLMediaElement) =>
  element.seekable?.length ? Math.max(0, element.seekable.start(0)) : 0;
const inRange = (seconds: number, range?: FitRange) =>
  !range || (seconds >= range.start && seconds <= range.end);

export type ClockBasis = 'container-clock' | 'device-clock' | 'wall-clock';
export type RecordingAlignmentNote = {
  peerId: string;
  peerName: string;
  anchorA: number;
  anchorB: number;
  driftSecondsPerHour: number;
  basis: ClockBasis;
  fit?: FitRange;
  primaryHash?: string;
  peerHash?: string;
  note: string;
  updatedAt: number;
};
const key = (projectId: string, fileId: string, peerId: string) =>
  'ordin-recording-alignment/' + projectId + '/' + fileId + '/' + peerId;
export function readAlignment(
  projectId: string,
  fileId: string,
  peerId: string
) {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(key(projectId, fileId, peerId)) ?? 'null'
    );
    if (!value || typeof value !== 'object') return undefined;
    const a = value as RecordingAlignmentNote;
    if (
      a.peerId !== peerId ||
      (a.fit &&
        (![a.fit.start, a.fit.end, a.fit.matches, a.fit.maxResidual].every(
          Number.isFinite
        ) ||
          a.fit.end <= a.fit.start))
    )
      return;
    return [a.anchorA, a.anchorB, a.driftSecondsPerHour].every(Number.isFinite)
      ? a
      : undefined;
  } catch {
    return undefined;
  }
}
export function alignedPeerTime(
  anchorA: number,
  anchorB: number,
  drift: number,
  at: number
) {
  return anchorB + (at - anchorA) * (1 + drift / 3600);
}

/** Translate original source clocks even when either player is in a preview. */
export function syncPeer(
  primary: HTMLMediaElement,
  peer: HTMLMediaElement,
  here: number,
  there: number,
  drift: number,
  offset: number,
  range?: FitRange
) {
  const elapsed =
    primary.currentTime -
    origin(primary) +
    Number(primary.dataset.previewStart ?? 0);
  const target =
    alignedPeerTime(here, there, drift, elapsed) - offset + origin(peer);
  if (
    !inRange(elapsed, range) ||
    !Number.isFinite(target) ||
    target < origin(peer) ||
    target >= peer.duration
  ) {
    peer.pause();
    return false;
  }
  const speed = primary.playbackRate * (1 + drift / 3600);
  if (speed < 0.0625 || speed > 16) return false;
  if (Math.abs(peer.playbackRate - speed) > 0.00001) peer.playbackRate = speed;
  // Leave sub-frame jitter alone and resynchronize a slipped clock.
  if (
    !peer.seeking &&
    Math.abs(peer.currentTime - target) > (primary.paused ? 0.016 : 0.1)
  )
    peer.currentTime = target;
  if (primary.paused || primary.seeking || primary.readyState < 2) peer.pause();
  return true;
}

type AlignmentProps = {
  primary?: RefObject<HTMLMediaElement | null>;
  projectId: string;
  file: Pick<DiscoveryFile, 'id'>;
  elapsed: number;
  jump: (seconds: number, continuePlaying?: boolean) => void;
};
export function RecordingAlignment(props: AlignmentProps) {
  return (
    <CameraGroup
      key={JSON.stringify([props.projectId, props.file.id])}
      {...props}
    />
  );
}

type CameraControls = {
  start: number;
  end: number;
  linkAt: (time: number) => void;
};
function cameraSlot() {
  return { peerId: '', ref: createRef<CameraControls | null>() };
}
function CameraGroup(props: AlignmentProps) {
  const { projectId, file, elapsed, primary, jump } = props;
  const [files, setFiles] = useState<DiscoveryFile[]>([]);
  const [slots, setSlots] = useState(() => [cameraSlot()]);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    const request = window.ordinDiscovery?.list?.(projectId);
    if (!request) return;
    request
      .then(result => {
        if (live && result.ok)
          setFiles(
            result.value.filter(
              other =>
                other.projectId === projectId &&
                (other.id === file.id || recordingKind(other.name) === 'video')
            )
          );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, file.id]);

  const count = files.filter(item => item.id !== file.id).length;
  // With nothing to compare against there is no tool to show.
  if (!count) return null;
  function link() {
    const controls = slots.flatMap(slot =>
      slot.ref.current ? [slot.ref.current] : []
    );
    if (controls.length !== slots.length) {
      setNotice(
        'Line up each recording by sound or speech first, or save its anchors first.'
      );
      return;
    }
    const from = Math.max(0, ...controls.map(x => x.start));
    const until = Math.min(...controls.map(x => x.end));
    if (from >= until) {
      setNotice('These recordings do not cover the same stretch of time.');
      return;
    }
    const when = elapsed >= from && elapsed < until ? elapsed : from;
    primary?.current?.pause();
    jump(when, false);
    for (const camera of controls) camera.linkAt(when);
    setNotice('');
  }
  const select = (index: number, peerId: string) => {
    setNotice('');
    setSlots(all =>
      all.map((slot, i) => (index === i ? { ...slot, peerId } : slot))
    );
  };
  return (
    <ToolSection
      title="Compare with another recording"
      about="Play a second camera or recording beside this one, lined up to the same moment."
    >
      <div className="rec-camera-toolbar">
        {slots.length < count && slots.every(item => item.peerId) && (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            onClick={() => {
              setNotice('');
              setSlots(items => [...items, cameraSlot()]);
            }}
          >
            Add another recording
          </button>
        )}
        {slots.length > 1 && primary && (
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            data-size="sm"
            onClick={link}
          >
            Play all together
          </button>
        )}
      </div>
      {notice && (
        <p className="rec-help" role="status">
          {notice}
        </p>
      )}
      <div className="rec-camera-slots">
        {slots.map(({ peerId, ref }, index) => (
          <RecordingComparison
            {...props}
            key={index}
            files={files.filter(
              item =>
                !slots.some(
                  (other, i) => i !== index && other.peerId === item.id
                )
            )}
            peerId={peerId}
            setPeerId={next => select(index, next)}
            controls={ref}
            remove={
              index === slots.length - 1 && index > 0
                ? () => {
                    setSlots(items => items.slice(0, -1));
                    setNotice('');
                  }
                : undefined
            }
          />
        ))}
      </div>
    </ToolSection>
  );
}

function RecordingComparison({
  primary,
  projectId,
  file,
  elapsed,
  jump,
  files,
  peerId,
  setPeerId,
  controls,
  remove,
}: AlignmentProps & {
  files: DiscoveryFile[];
  peerId: string;
  setPeerId: (id: string) => void;
  controls: RefObject<CameraControls | null>;
  remove?: () => void;
}) {
  const [fit, setFit] = useState<FitRange>();
  const [showReadings, setShowReadings] = useState(false);
  const [linked, setLinked] = useState(false);
  const [issue, setIssue] = useState('');
  const [matching, setMatching] = useState(false);
  const [soundNotice, setSoundNotice] = useState('');
  const soundRequest = useRef<string | undefined>(undefined);
  const [expanded, setExpanded] = useState(false);
  const [anchorA, setAnchorA] = useState('0');
  const [anchorB, setAnchorB] = useState('0');
  const [drift, setDrift] = useState('0');
  const [basis, setBasis] = useState<ClockBasis>('container-clock');
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState<RecordingAlignmentNote>();
  const companion = useRef<HTMLVideoElement>(null);
  const companionPlayer = useRef<HTMLDivElement>(null);
  const [companionRate, setCompanionRate] = useState(1);
  const [companionDuration, setCompanionDuration] = useState<number>();
  const [measuredPeer, setMeasuredPeer] = useState<number>();
  const [companionSrc, setCompanionSrc] = useState<string>();
  const [companionOffset, setCompanionOffset] = useState(0);
  const lease = useRef<string | undefined>(undefined);
  const alignRequest = useRef(0);

  const source = files.find(other => other.id === file.id);
  const peers = files.filter(other => other.id !== file.id);
  const peer = peers.find(other => other.id === peerId);
  const here = useRecordingReadings(
    projectId,
    showReadings || peer ? file.id : ''
  );
  const there = useRecordingReadings(projectId, peer?.id ?? '');
  const suggestions = useMemo(
    () => (here && there ? suggestClocks(here, there) : []),
    [here, there]
  );
  function cancelMatch() {
    const request = soundRequest.current;
    soundRequest.current = undefined;
    if (request)
      void window.ordinRecordings?.stopMatching?.(request)?.catch(() => {});
  }
  useEffect(() => {
    setMatching(false);
    setSoundNotice('');
    setExpanded(false);
    return cancelMatch;
  }, [peerId]);
  async function matchSounds() {
    const bridge = window.ordinRecordings;
    if (!peer || !bridge?.matchSounds) return;
    if (soundRequest.current) {
      cancelMatch();
      setMatching(false);
      return;
    }
    setSoundNotice('');
    const request = crypto.randomUUID();
    soundRequest.current = request;
    setMatching(true);
    try {
      const result = await bridge.matchSounds(
        projectId,
        file.id,
        peer.id,
        request
      );
      if (request !== soundRequest.current) return;
      if (!result.ok) setSoundNotice(result.error);
      else if (!result.value)
        setSoundNotice(
          'Ordin could not find the same sounds in both recordings. You can line them up by hand below.'
        );
      else applyFit(result.value, true);
    } catch {
      if (request === soundRequest.current)
        setSoundNotice(
          'Ordin could not compare the sound. You can still line them up by hand below.'
        );
    } finally {
      if (request === soundRequest.current) {
        soundRequest.current = undefined;
        setMatching(false);
      }
    }
  }
  const applyFit = (suggestion: SoundAlignment, sound = false) => {
    if (!sound) {
      cancelMatch();
      setMatching(false);
    }
    setSoundNotice('');
    setExpanded(false);
    alignRequest.current++;
    setLinked(false);
    companion.current?.pause();
    setAnchorA(String(suggestion.anchorA));
    setAnchorB(String(Number(suggestion.anchorB.toFixed(6))));
    setDrift(String(Number(suggestion.driftSecondsPerHour.toFixed(6))));
    setBasis('container-clock');
    const { start, end, matches, maxResidual } = suggestion;
    setFit({
      start,
      end,
      matches,
      maxResidual,
      ...(sound ? { sound: true as const } : {}),
    });
    setIssue('');
  };
  const adjust = () => {
    cancelMatch();
    setMatching(false);
    setSoundNotice('');
    alignRequest.current++;
    setLinked(false);
    companion.current?.pause();
    setFit(undefined);
  };
  useEffect(() => {
    const previous = peerId
      ? readAlignment(projectId, file.id, peerId)
      : undefined;
    const existing =
      previous &&
      (!previous.peerHash || previous.peerHash === peer?.sha256) &&
      (!previous.primaryHash || previous.primaryHash === source?.sha256)
        ? previous
        : undefined;
    setSaved(existing);
    setFit(existing?.fit);
    if (existing) {
      setAnchorA(String(existing.anchorA));
      setAnchorB(String(existing.anchorB));
      setDrift(String(existing.driftSecondsPerHour));
      setBasis(existing.basis);
      setNote(existing.note);
    } else {
      setAnchorA('0');
      setAnchorB('0');
      setDrift('0');
      setNote('');
      setBasis('container-clock');
    }
  }, [projectId, file.id, peerId, source?.sha256, peer?.sha256]);
  useEffect(() => {
    alignRequest.current += 1;
    setLinked(false);
    setIssue('');
    setCompanionRate(1);
    setCompanionDuration(undefined);
    setCompanionSrc(undefined);
    setCompanionOffset(0);
    setMeasuredPeer(undefined);
  }, [peerId]);
  useEffect(
    () => () => {
      alignRequest.current += 1;
      if (lease.current)
        void window.ordinRecordings
          ?.closePreview?.(lease.current)
          ?.catch(() => {});
      lease.current = undefined;
    },
    [peerId]
  );
  const a = Number(anchorA),
    b = Number(anchorB),
    rate = Number(drift);
  const valid =
    [anchorA, anchorB, drift].every(value => !!value.trim()) &&
    [a, b, rate].every(Number.isFinite) &&
    a >= 0 &&
    b >= 0 &&
    rate > -3600;
  useEffect(() => {
    if (!linked || !primary || !companionSrc || !valid) return;
    const player = companion.current;
    if (!player) return;
    let active = true,
      starting = false;
    function fail() {
      if (!active) return;
      player?.pause();
      setLinked(false);
      setIssue(
        'Playback could not stay aligned. Check the original recordings and seek to the shared event again.'
      );
    }
    const tick = () => {
      const main = primary.current;
      if (!main || main.readyState < 1 || player.readyState < 1) {
        player.pause();
        return;
      }
      try {
        if (!syncPeer(main, player, a, b, rate, companionOffset, fit)) {
          player.pause();
          setIssue(
            'The aligned time is outside the available playback range. Choose a shared event within both recordings.'
          );
          return;
        }
        setIssue('');
        if (
          !main.paused &&
          !main.seeking &&
          main.readyState >= 2 &&
          player.paused &&
          !starting
        ) {
          starting = true;
          void player
            .play()
            .catch(fail)
            .finally(() => {
              starting = false;
            });
        }
      } catch {
        fail();
      }
    };
    const timer = setInterval(tick, 125);
    return () => {
      active = false;
      clearInterval(timer);
      player.pause();
    };
  }, [linked, primary, companionSrc, valid, a, b, rate, companionOffset, fit]);
  useEffect(() => {
    if (!peerId) return;
    const player = companion.current;
    const tools = player?.closest('details');
    if (!tools) return;
    const close = () => {
      if (!tools.open) {
        alignRequest.current++;
        player?.pause();
        setLinked(false);
      }
    };
    tools.addEventListener('toggle', close);
    return () => tools.removeEventListener('toggle', close);
  }, [peerId]);
  const mapped =
    valid && (fit || saved || companionSrc) && inRange(elapsed, fit)
      ? alignedPeerTime(a, b, rate, elapsed)
      : undefined;

  // Transport seeks on the companion's own source clock (preview windows
  // start at companionOffset), mirroring how alignment positions it.
  const seekCompanion = (seconds: number, play?: boolean) => {
    const player = companion.current;
    if (!player || !companionSrc) return;
    player.currentTime =
      origin(player) + Math.max(0, seconds - companionOffset);
    if (play) void player.play().catch(() => {});
  };

  const peerAt =
    saved && inRange(elapsed, saved.fit)
      ? alignedPeerTime(
          saved.anchorA,
          saved.anchorB,
          saved.driftSecondsPerHour,
          elapsed
        )
      : undefined;
  const closeLease = () => {
    if (lease.current)
      void window.ordinRecordings
        ?.closePreview?.(lease.current)
        ?.catch(() => {});
    lease.current = undefined;
  };
  const align = (play: boolean, hereAt = a, thereAt = b, grouped = false) => {
    if (!valid || !peer) return;
    setIssue('');
    setLinked(false);
    primary?.current?.pause();
    companion.current?.pause();
    const request = ++alignRequest.current;
    if (!grouped) jump(hereAt, false);
    const prepare = (src: string, offset: number) => {
      if (request !== alignRequest.current || !companion.current) return;
      setCompanionOffset(offset);
      setMeasuredPeer(undefined);
      const seek = () => {
        if (request !== alignRequest.current || !companion.current) return;
        const player = companion.current;
        const startWhenReady = () => {
          if (request !== alignRequest.current || !companion.current) return;
          if (player.seeking || player.readyState < 2) return;
          player.removeEventListener('seeked', startWhenReady);
          player.removeEventListener('canplay', startWhenReady);
          setLinked(!!primary);
          setExpanded(false);
          if (grouped) return;
          jump(hereAt, true);
          void player.play().catch(() => {});
        };
        if (grouped) player.muted = true;
        if (play || grouped) {
          player.addEventListener('seeked', startWhenReady);
          player.addEventListener('canplay', startWhenReady);
        }
        player.currentTime = origin(player) + Math.max(0, thereAt - offset);
        if (play || grouped) startWhenReady();
      };
      if (companionSrc === src && companion.current.readyState >= 1) seek();
      else {
        setCompanionSrc(src);
        companion.current.addEventListener('loadedmetadata', seek, {
          once: true,
        });
      }
    };
    if (!requiresRecordingPreview(peer.name)) {
      closeLease();
      prepare(
        '/original/' +
          encodeURIComponent(projectId) +
          '/' +
          encodeURIComponent(peer.id),
        0
      );
      return;
    }

    if (!window.ordinRecordings?.openPreview) {
      setIssue(
        'A playback preview is unavailable. Open the original recording in the desktop app.'
      );
      return;
    }
    const windowStart = Math.floor(thereAt / 45) * 45;
    void window.ordinRecordings
      ?.openPreview?.({
        projectId,
        fileId: peer.id,
        start: windowStart,
        warm: true,
      })
      .then(result => {
        if (!result.ok) {
          if (request === alignRequest.current) setIssue(result.error);
          return;
        }
        if (request !== alignRequest.current) {
          void window.ordinRecordings
            ?.closePreview?.(result.value)
            ?.catch(() => {});
          return;
        }
        closeLease();
        lease.current = result.value;
        prepare(
          '/original/' +
            encodeURIComponent(projectId) +
            '/' +
            encodeURIComponent(peer.id) +
            '?preview=' +
            windowStart +
            '&lease=' +
            result.value,
          windowStart
        );
      })
      .catch(() => {
        if (request === alignRequest.current)
          setIssue(
            'Could not prepare the companion recording. Reopen the original and retry.'
          );
      });
  };
  // A blank 0 ↔ 0 form is not evidence that two clocks coincide.
  useImperativeHandle<CameraControls | null, CameraControls | null>(
    controls,
    () => {
      if (
        !valid ||
        !peer ||
        matching ||
        (!fit &&
          (!saved ||
            saved.anchorA !== a ||
            saved.anchorB !== b ||
            saved.driftSecondsPerHour !== rate))
      )
        return null;
      return {
        start: fit?.start ?? Math.max(0, a - b / (1 + rate / 3600)),
        end: fit?.end ?? Infinity,
        linkAt: (seconds: number) =>
          align(false, seconds, alignedPeerTime(a, b, rate, seconds), true),
      };
    }
  );
  const streamlined = linked && !expanded;
  const compact = (!!fit?.sound && !expanded) || streamlined;
  return (
    <section
      className="rec-align"
      aria-label="Recording alignment"
      data-linked={streamlined || undefined}
    >
      {linked && peer && (
        <div className="rec-camera-linked">
          <div>
            <strong title={peer.name}>{peer.name}</strong>
            <span className="rec-help">
              {measuredPeer === undefined
                ? 'Aligning…'
                : issue
                  ? 'Outside matched range'
                  : `${(measuredPeer + companionOffset).toFixed(3)}s · ${fit?.sound ? 'Linked by sound' : fit ? 'Linked by speech' : 'Linked'}`}
            </span>
          </div>
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Done' : 'Adjust'}
          </button>
        </div>
      )}
      {remove && !streamlined && (
        <button
          type="button"
          className="o-btn"
          data-size="sm"
          data-variant="ghost"
          onClick={remove}
        >
          Remove this recording
        </button>
      )}
      {peers.length > 1 && !streamlined && (
        <MatchingAngles
          projectId={projectId}
          fileId={file.id}
          peers={peers}
          choose={setPeerId}
        />
      )}
      {peers.length > 0 && !streamlined && (
        <label className="rec-align-pick">
          Compare with{' '}
          <select
            value={peerId}
            onChange={event => setPeerId(event.target.value)}
          >
            <option value="">Choose a recording</option>
            {peers.map(other => (
              <option key={other.id} value={other.id}>
                {other.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {peer && !streamlined && window.ordinRecordings?.matchSounds && (
        <div className="rec-match-controls">
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            onClick={() => void matchSounds()}
          >
            {matching
              ? 'Stop lining up'
              : fit?.sound
                ? 'Line up again'
                : 'Line up by sound'}
          </button>
          {matching && (
            <span role="status" className="rec-help">
              Listening to both recordings on this computer…
            </span>
          )}
          {!matching && !fit?.sound && !soundNotice && (
            <span className="rec-help">
              Ordin looks for the same sounds in both recordings.
            </span>
          )}
          {soundNotice && (
            <span role="status" className="rec-help">
              {soundNotice}
            </span>
          )}
        </div>
      )}
      {peer &&
        !compact &&
        here !== undefined &&
        there !== undefined &&
        (suggestions.length ? (
          <div className="rec-align-saved">
            <strong>The same words are spoken in both</strong>
            {suggestions.map(suggestion => (
              <div key={suggestion.start}>
                <p className="rec-help">
                  {suggestion.matches} matching phrases · largest timing
                  difference after alignment {suggestion.maxResidual.toFixed(3)}
                  s
                </p>
                <p className="rec-help">“{suggestion.example}”</p>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  onClick={() => applyFit(suggestion)}
                >
                  Use estimate for {suggestion.start}–{suggestion.end}s
                </button>
              </div>
            ))}
            <p className="rec-help">
              This is an estimate from the transcripts. Watch both recordings to
              check it before saving.
            </p>
          </div>
        ) : (
          <p className="rec-help">
            {here === null || there === null
              ? 'Saved readings are unavailable for this pair.'
              : 'Ordin did not find enough of the same words in both.'}{' '}
            Line them up by sound, or by hand below.
          </p>
        ))}
      <details
        hidden={compact}
        className="rec-quiet"
        onToggle={event => setShowReadings(event.currentTarget.open)}
      >
        <summary>Speech and frames at this position</summary>
        {showReadings && (
          <>
            <p className="rec-help">
              Elapsed times are approximate. A nearby frame cannot identify a
              speaker or establish cause.
            </p>
            {here ? (
              <ReadingAtTime
                label="This recording"
                at={elapsed}
                readings={here}
                jump={seconds => {
                  const target = alignedPeerTime(a, b, rate, seconds);
                  if (
                    peer &&
                    mapped !== undefined &&
                    target >= 0 &&
                    inRange(seconds, fit)
                  )
                    align(false, seconds, target);
                  else jump(seconds, false);
                }}
              />
            ) : (
              <p className="rec-help">
                {here === null
                  ? 'No saved readings available.'
                  : 'Loading readings…'}
              </p>
            )}
            {peer && there && mapped !== undefined && mapped >= 0 && (
              <ReadingAtTime
                label={peer.name}
                at={mapped}
                readings={there}
                jump={seconds => {
                  const target = a + (seconds - b) / (1 + rate / 3600);
                  if (target >= 0 && inRange(target, fit))
                    align(false, target, seconds);
                  else
                    setIssue(
                      'This sample falls outside the shared time range.'
                    );
                }}
              />
            )}
          </>
        )}
      </details>
      {peer && (
        <>
          {fit?.sound && !streamlined && (
            <div className="rec-match-result">
              <strong>{fit.matches} shared sound sequences</strong>
              <span className="rec-help">
                Matched from {fit.start.toFixed(2)}s to {fit.end.toFixed(2)}s ·
                largest difference {Math.round(fit.maxResidual * 1000)} ms
              </span>
              <span className="rec-help">
                Original positions &nbsp;{a.toFixed(2)}s ↔ {b.toFixed(2)}s
              </span>
              <div className="rec-align-actions">
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="primary"
                  onClick={() => align(true)}
                >
                  Play from match
                </button>
                {!linked && (
                  <button
                    type="button"
                    className="o-btn"
                    data-size="sm"
                    data-variant="ghost"
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? 'Hide details' : 'Adjust or save'}
                  </button>
                )}
              </div>
            </div>
          )}
          {fit && !fit.sound && !streamlined && (
            <p className="rec-help">
              Transcript estimate applies from {fit.start}s to {fit.end}s in
              this recording. Largest timing difference{' '}
              {fit.maxResidual.toFixed(3)}s.
            </p>
          )}
          <div className="rec-align-grid" hidden={!companionSrc}>
            <div hidden={streamlined} className="rec-align-here">
              <strong>This recording</strong>
              <output>
                {' '}
                {elapsed.toFixed(3)}s
                {linked &&
                  measuredPeer !== undefined &&
                  ` ↔ ${(measuredPeer + companionOffset).toFixed(3)}s · Linked`}
              </output>
            </div>
            <div className="rec-player rec-companion" ref={companionPlayer}>
              <div className="rec-stage">
                <video
                  ref={companion}
                  onError={() => {
                    if (companionSrc) {
                      setLinked(false);
                      setIssue(
                        'Cannot play the companion recording. Check that the original is available and try again.'
                      );
                    }
                  }}
                  preload="metadata"
                  data-preview-start={companionOffset || undefined}
                  onTimeUpdate={event =>
                    setMeasuredPeer(
                      event.currentTarget.currentTime -
                        origin(event.currentTarget)
                    )
                  }
                  onSeeked={event =>
                    setMeasuredPeer(
                      event.currentTarget.currentTime -
                        origin(event.currentTarget)
                    )
                  }
                  onLoadedMetadata={event => {
                    setMeasuredPeer(
                      event.currentTarget.currentTime -
                        origin(event.currentTarget)
                    );
                    setCompanionDuration(
                      event.currentTarget.duration - origin(event.currentTarget)
                    );
                    event.currentTarget.playbackRate = companionRate;
                  }}
                  aria-label={'Aligned original: ' + peer.name}
                  src={companionSrc}
                />
              </div>
              <MediaTransport
                kind="video"
                media={companion}
                player={companionPlayer}
                elapsed={(measuredPeer ?? 0) + companionOffset}
                total={
                  Number.isFinite(companionDuration)
                    ? companionOffset + (companionDuration ?? 0)
                    : undefined
                }
                jump={(seconds, play) => {
                  setLinked(false);
                  seekCompanion(seconds, play);
                }}
                rate={companionRate}
                setRate={value => {
                  setLinked(false);
                  setCompanionRate(value);
                  if (companion.current) companion.current.playbackRate = value;
                }}
                finished={false}
                replay={() => seekCompanion(0, true)}
                ready={!!companionSrc}
                fileName={peer.name}
              />
            </div>
          </div>
          <details className="rec-quiet" hidden={compact}>
            <summary>Line up by hand</summary>
            <p className="rec-help">
              Find one moment you can recognise in both recordings, such as a
              door slam, and type the time it happens in each.
            </p>
            <div className="rec-align-form">
              <label>
                Anchor here (seconds)
                <input
                  value={anchorA}
                  onChange={e => {
                    adjust();
                    setAnchorA(e.target.value);
                  }}
                />
              </label>
              <label>
                Anchor there (seconds)
                <input
                  value={anchorB}
                  onChange={e => {
                    adjust();
                    setAnchorB(e.target.value);
                  }}
                />
              </label>
              <label>
                Drift (seconds per hour)
                <input
                  value={drift}
                  onChange={e => {
                    adjust();
                    setDrift(e.target.value);
                  }}
                />
              </label>
              <label>
                Clock evidence
                <select
                  value={basis}
                  onChange={e => setBasis(e.target.value as ClockBasis)}
                >
                  <option value="container-clock">
                    Container timestamp only
                  </option>
                  <option value="device-clock">Known device clock</option>
                  <option value="wall-clock">Known wall clock</option>
                </select>
              </label>
              <label className="rec-align-note">
                Note on how you lined them up
                <input
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder="For example, the door slam"
                />
              </label>
              <div className="rec-align-actions">
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="primary"
                  disabled={!valid}
                  onClick={() => {
                    const value: RecordingAlignmentNote = {
                      peerId: peer.id,
                      peerName: peer.name,
                      fit,
                      primaryHash: source?.sha256,
                      peerHash: peer.sha256,
                      anchorA: a,
                      anchorB: b,
                      driftSecondsPerHour: rate,
                      basis,
                      note: note.trim(),
                      updatedAt: Date.now(),
                    };
                    try {
                      localStorage.setItem(
                        key(projectId, file.id, peer.id),
                        JSON.stringify(value)
                      );
                      setSaved(value);
                      setIssue('');
                    } catch {
                      setIssue(
                        'Alignment was not saved. Check available storage and retry.'
                      );
                    }
                  }}
                >
                  Save alignment
                </button>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="ghost"
                  disabled={!valid}
                  onClick={() => align(false)}
                >
                  Seek both to anchors
                </button>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="ghost"
                  disabled={!valid}
                  onClick={() => align(true)}
                >
                  Play from anchors
                </button>
                {primary && companionSrc && (
                  <button
                    type="button"
                    className="o-btn"
                    data-size="sm"
                    data-variant="ghost"
                    aria-pressed={linked}
                    disabled={!valid}
                    onClick={() => setLinked(value => !value)}
                  >
                    {linked ? 'Unlink playback' : 'Link playback'}
                  </button>
                )}
              </div>
            </div>
          </details>
          {issue && (
            <p role="status" className="rec-help">
              {issue}
            </p>
          )}
          {saved && !streamlined && (
            <div className="rec-align-saved">
              <div className="rec-align-saved-head" aria-hidden="true">
                <svg viewBox="0 0 16 16" focusable="false">
                  <path d="m3.5 8.4 2.9 2.9 6-6.3" />
                </svg>
                <strong>Saved</strong>
                <span className="o-pill" data-tone="info">
                  {saved.basis === 'container-clock'
                    ? 'Container timestamp only'
                    : saved.basis === 'device-clock'
                      ? 'Known device clock'
                      : 'Known wall clock'}
                </span>
              </div>
              <dl className="rec-align-facts" aria-hidden="true">
                <div>
                  <dt>Anchors</dt>
                  <dd>
                    {saved.anchorA}s <span>↔</span> {saved.anchorB}s
                  </dd>
                </div>
                <div>
                  <dt>Drift</dt>
                  <dd>{saved.driftSecondsPerHour} s/h</dd>
                </div>
                {peerAt !== undefined && (
                  <div>
                    <dt>Expected peer</dt>
                    <dd>{peerAt.toFixed(3)}s</dd>
                  </div>
                )}
                {measuredPeer !== undefined && (
                  <div>
                    <dt>Measured peer</dt>
                    <dd>{(measuredPeer + companionOffset).toFixed(3)}s</dd>
                  </div>
                )}
              </dl>
              {saved.basis === 'container-clock' && (
                <p className="rec-help" aria-hidden="true">
                  Not represented as a device or wall clock.
                </p>
              )}
              <p role="status" className="o-visually-hidden">
                Alignment documented: {saved.peerName} at {saved.anchorB}s when
                this recording is at {saved.anchorA}s; drift{' '}
                {saved.driftSecondsPerHour}s/hour; clock evidence:{' '}
                {saved.basis === 'container-clock'
                  ? 'container timestamp only — not represented as a device or wall clock'
                  : saved.basis === 'device-clock'
                    ? 'known device clock documented by counsel'
                    : 'known wall clock documented by counsel'}
                .
                {peerAt !== undefined &&
                  ' Expected aligned peer position: ' +
                    peerAt.toFixed(3) +
                    's.'}
                {measuredPeer !== undefined &&
                  ' Measured companion source position: ' +
                    (measuredPeer + companionOffset).toFixed(3) +
                    's.'}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
