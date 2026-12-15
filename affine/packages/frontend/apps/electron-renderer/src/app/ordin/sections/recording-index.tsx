import './recording-panels.css';

import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import type { EvidenceSettings } from '@affine/electron/ordin-evidence';
import {
  failedChecks,
  isRecordingName,
  recordingFrameSamplingSummary,
  recordingFrameSamplingText,
  type RecordingState,
  sourceNotes,
  unfinishedChecks,
} from '@affine/electron/ordin-recordings';
import { useEffect, useRef, useState } from 'react';

import { Meter } from '../ui/kit';
import type { LibraryFile } from '../workspace-state';
import { ToolSection } from './media-transport';

function length(seconds: number) {
  const s = Math.floor(seconds);
  return (
    Math.floor(s / 3600) +
    ':' +
    String(Math.floor(s / 60) % 60).padStart(2, '0') +
    ':' +
    String(s % 60).padStart(2, '0')
  );
}

export function RecordingIndex({
  file,
  onProcessed,
  embedded,
}: {
  file: LibraryFile;
  onProcessed: (latest: DiscoveryFile) => void;
  /** Shown as one of the recording viewer's "More tools". */
  embedded?: boolean;
}) {
  const api = window.ordinRecordings,
    scope = file.projectId;
  const [state, setState] = useState<RecordingState | null>(null),
    [prefs, setPrefs] = useState<EvidenceSettings>();
  const [busy, setBusy] = useState(false),
    [working, setWorking] = useState(false),
    [message, setMessage] = useState('');
  const live = useRef(false),
    started = useRef(false),
    updated = useRef(onProcessed);
  updated.current = onProcessed;
  const recording = isRecordingName(file.name);
  useEffect(() => {
    if (!recording || !api || !scope) return;
    live.current = true;
    let current = true;
    void Promise.resolve(api.state(scope, file.id))
      .then(s => {
        if (current && s?.ok) {
          setState(s.value);
          setWorking(!!s.value?.running);
        }
      })
      .catch(() => {});
    void window.ordinEvidence
      ?.getSettings()
      .then(s => {
        if (current && s.ok) setPrefs(s.value);
      })
      .catch(() => {});
    return () => {
      current = false;
      live.current = false;
      if (started.current) void api.stop(scope, file.id).catch(() => {});
    };
  }, [recording, api, scope, file.id]);
  useEffect(() => {
    if (!working || !api || !scope) return;
    let current = true,
      polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void api
        .state(scope, file.id)
        .then(s => {
          if (current && s.ok && s.value) {
            setState(s.value);
            if (s.value.file) updated.current(s.value.file);
            if (!s.value.running) setWorking(false);
          }
        })
        .catch(() => {})
        .finally(() => {
          polling = false;
        });
    }, 1500);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [api, scope, file.id, working]);
  if (!recording || !scope || !api) return null;
  async function inspect() {
    if (!api || !scope || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const s = await api.inspect(scope, file.id);
      if (!live.current) return;
      if (s.ok) {
        setState(s.value);
        if (s.value.file) onProcessed(s.value.file);
      } else setMessage(s.error);
    } catch {
      if (live.current) setMessage('Ordin could not look at this recording.');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function start(retryUncertain = false) {
    if (!api || !scope || started.current) return;
    started.current = true;
    setWorking(true);
    setBusy(true);
    setMessage('');
    try {
      const s = retryUncertain
        ? await api.start(scope, file.id, 'retry-uncertain')
        : await api.start(scope, file.id);
      if (!live.current) return;
      if (s.ok) {
        setState(s.value);
        if (s.value.file) onProcessed(s.value.file);
        setMessage(
          s.value.issues
            ? 'Ordin reached the end but missed some parts. Try the missed parts again, or play the recording at the time shown.'
            : 'Ordin has finished. Check what it wrote against the recording.'
        );
      } else {
        setMessage(s.error);
        const p = await api.state(scope, file.id);
        if (live.current && p.ok) {
          setState(p.value);
          if (p.value?.file) onProcessed(p.value.file);
        }
      }
    } catch {
      if (live.current)
        setMessage(
          'Ordin stopped. Open this recording again to see what was saved.'
        );
    } finally {
      started.current = false;
      if (live.current) {
        setWorking(false);
        setBusy(false);
      }
    }
  }
  async function stop() {
    if (!scope || !api) return;
    try {
      await api.stop(scope, file.id);
      if (live.current) setMessage('Stopping after the part being saved…');
    } catch {
      if (live.current)
        setMessage(
          'Ordin could not stop. Close the case to stop it.'
        );
    }
  }
  const unfinished = !!state && unfinishedChecks(state) > 0;
  // Failed checks can be retried; notes describe the source itself, such as
  // a few seconds the file cannot decode, and asking again changes nothing.
  const failed = state ? failedChecks(state) : 0;
  const notes = state ? sourceNotes(state) : 0;
  const allow =
    !!prefs?.connected &&
    prefs.preferences.cloudEnabled &&
    (!state?.audioTotal ||
      prefs.transcriptionModels.includes(
        prefs.preferences.transcriptionModel
      )) &&
    (!state?.visualTotal ||
      prefs.visualModels.includes(prefs.preferences.visualModel));
  const gapCount = failed;
  const status = !state
    ? undefined
    : working
      ? { tone: 'accent', text: 'Working' }
      : gapCount > 0
        ? {
            tone: 'danger',
            text: gapCount === 1 ? '1 part missed' : gapCount + ' parts missed',
          }
        : undefined;
  const body = (
    <>
      {!state ? (
        <div className="rec-read-start">
          <p className="rec-tool-text">
            First Ordin looks at the recording on this computer to see how long
            it is and what it holds. Nothing is sent anywhere at this step, and
            it does not show that every part can be played.
          </p>
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            disabled={busy}
            onClick={() => void inspect()}
          >
            {busy && <span className="o-spinner" aria-hidden="true" />}
            {busy ? 'Looking at the recording…' : 'Look at this recording'}
          </button>
        </div>
      ) : (
        <>
          <dl className="rec-facts" aria-hidden="true">
            <Fact label="Length" value={length(state.plan.duration)} />
            <Fact
              label="Sound"
              value={
                state.audioTotal
                  ? state.audioTotal +
                    (state.audioTotal === 1 ? ' part' : ' parts')
                  : 'None found'
              }
              muted={!state.audioTotal}
            />
            <Fact
              label="Picture"
              value={
                state.visualTotal
                  ? state.visualTotal +
                    (state.visualTotal === 1 ? ' still' : ' stills')
                  : 'None found'
              }
              muted={!state.visualTotal}
            />
          </dl>
          <p className="o-visually-hidden">
            Duration {length(state.plan.duration)}.{' '}
            {state.audioTotal
              ? `${state.audioTotal} audio intervals planned.`
              : 'No audio track was reported.'}{' '}
            {state.visualTotal
              ? `Video: ${state.visualDone} of ${state.visualTotal} selected frames checked.`
              : 'No video track was reported.'}
          </p>
          <div className="rec-read-progress">
            <Meter
              value={Math.min(state.done, state.total)}
              max={state.total}
              label="Parts of the recording Ordin has gone through"
              tone={unfinished ? undefined : 'success'}
            />
            <p className="rec-tool-text">
              {state.done} of {state.total} results saved.{' '}
              {unfinished
                ? 'Closing this file pauses the work. When you come back, Ordin carries on from where it stopped.'
                : 'Ordin has gone through everything it planned to.'}
            </p>
          </div>
          <dl className="rec-stats" aria-hidden="true">
            {state.audioTotal > 0 && (
              <>
                <Stat
                  label="Sound parts heard"
                  value={state.audioDone + ' of ' + state.audioTotal}
                />
                <Stat label="With speech" value={state.speech} />
                <Stat label="Silent" value={state.silence} />
                <Stat label="No speech heard" value={state.noSpeech} />
              </>
            )}
            {state.visualTotal > 0 && (
              <Stat
                label="Stills looked at"
                value={state.visualDone + ' of ' + state.visualTotal}
              />
            )}
            {failed > 0 && (
              <Stat label="Parts missed" value={failed} tone="danger" />
            )}
          </dl>
          {state.audioTotal > 0 && (
            <p className="o-visually-hidden">
              Audio: {state.audioDone} of {state.audioTotal} intervals checked.{' '}
              {state.speech} with transcripts, {state.silence} with digital
              silence in decoded samples, {state.noSpeech} with no speech
              returned.
            </p>
          )}
          {notes > 0 && !failed && state.firstIssue && (
            <p role="status" className="rec-note">
              {state.firstIssue.reason}
            </p>
          )}
          {failed > 0 && (
            <p role="status" className="rec-note" data-tone="danger">
              Ordin missed {failed} {failed === 1 ? 'part' : 'parts'}.{' '}
              {state.firstIssue &&
                `The first is in the ${state.firstIssue.mode === 'audio' ? 'sound' : 'picture'} (track ${state.firstIssue.stream}) at ${length(state.firstIssue.start)}. ${state.firstIssue.reason}`}
            </p>
          )}
          {!!state.uncertain && (
            <p role="status" className="rec-note" data-tone="danger">
              Ordin cannot tell whether {state.uncertain}{' '}
              {state.uncertain === 1 ? 'request was' : 'requests were'} charged
              for. Check your AI provider’s activity page before trying again.
              A retry may be billed again.
            </p>
          )}
          {state.visualTotal > 0 && (
            <details className="rec-quiet">
              <summary>Which parts of the picture Ordin looks at</summary>
              <p>{recordingFrameSamplingSummary(state.plan)}</p>
              <p>{recordingFrameSamplingText(state.plan)}</p>
            </details>
          )}
          <p className="rec-note" data-tone="warning">
            To write down a recording, Ordin sends the chosen pieces of sound
            and still pictures to the AI provider you set up. If no words were
            written for a stretch, that does not prove it is silent.
          </p>
          {(working || unfinished || !!state.uncertain) && (
            <div className="rec-actions">
              {unfinished &&
                !working &&
                (!state.uncertain ||
                  unfinishedChecks(state) > state.uncertain) && (
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="primary"
                    disabled={!allow || busy}
                    onClick={() => void start()}
                  >
                    {failed && !state.pending
                      ? 'Try the missed parts again'
                      : state.done || failed
                        ? 'Carry on writing it down'
                        : 'Write down this recording'}
                  </button>
                )}
              {!!state.uncertain && !working && (
                <button
                  type="button"
                  className="o-btn"
                  disabled={!allow || busy}
                  onClick={() => void start(true)}
                >
                  Retry uncertain requests
                </button>
              )}
              {working && (
                <button
                  type="button"
                  className="o-btn"
                  onClick={() => void stop()}
                >
                  Stop
                </button>
              )}
              {!working && unfinished && !allow && (
                <p className="rec-tool-text">
                  To start, connect an AI provider and choose its models in
                  Settings.
                </p>
              )}
            </div>
          )}
        </>
      )}
      {message && (
        <p role="status" className="rec-tool-status">
          {message}
        </p>
      )}
    </>
  );
  const about =
    'See how much of this recording Ordin has listened to and looked at, and finish any part it missed.';
  if (embedded)
    return (
      <ToolSection title="How Ordin read this recording" about={about}>
        <div aria-busy={working || busy || undefined}>{body}</div>
      </ToolSection>
    );
  return (
    <section
      className="ordin-sec-group rec-read"
      aria-label="How Ordin read this recording"
      aria-busy={working || busy || undefined}
    >
      <header className="rec-read-head">
        <h2>How Ordin read this recording</h2>
        {status && (
          <span className="o-pill" data-tone={status.tone}>
            {status.text}
          </span>
        )}
      </header>
      {body}
    </section>
  );
}

function Fact({
  label,
  value,
  muted,
}: {
  label: string;
  value: string;
  muted?: boolean;
}) {
  return (
    <div data-muted={muted || undefined}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | string;
  tone?: 'danger';
}) {
  return (
    <div data-tone={tone}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
