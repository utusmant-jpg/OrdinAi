import './recording-tools.css';

import {
  recordingKind,
  type RecordingTool,
  type ToolAction,
  type ToolJob,
} from '@affine/electron/ordin-recordings';
import { DoneIcon, MicrophoneIcon, PlayIcon } from '@blocksuite/icons/rc';
import { useCallback, useEffect, useRef, useState } from 'react';

import { FileKindIcon, SegTabs } from './ui/kit';
import type { ShellRoute } from './workspace-state';

export function ToolsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
      <path d="M17.5 3v7M14 6.5h7" strokeLinecap="round" />
    </svg>
  );
}

function QueueItem({
  job,
  duplicate,
  act,
}: {
  job: ToolJob;
  duplicate: boolean;
  act: (action: ToolAction) => void;
}) {
  const [confirm, setConfirm] = useState<'remove' | 'retry-uncertain'>();
  const running = job.state === 'running',
    busy = running || job.state === 'queued';
  const button = (label: string, run: () => void, primary = false) => (
    <button
      type="button"
      className="o-btn"
      data-size="sm"
      data-variant={primary ? 'primary' : 'ghost'}
      onClick={run}
    >
      {label}
    </button>
  );
  return (
    <li data-state={job.state}>
      <FileKindIcon name={job.name} />
      <div className="ot-info">
        <strong title={job.name}>{job.name}</strong>
        <span>
          {duplicate && 'Report ' + job.id.slice(0, 8) + ' · '}
          {job.state === 'ready' && <DoneIcon />}
          {job.state === 'queued' ? 'Queued' : job.phase || 'Paused'}
          {running &&
            !!job.total &&
            job.total > 1 &&
            ' · ' + job.done + ' of ' + job.total}
        </span>
        {running && (
          <progress
            aria-label={'Processing ' + job.name}
            max={job.total || 1}
            value={job.total && job.done ? job.done : undefined}
          />
        )}
        {confirm && (
          <span>
            {confirm === 'remove'
              ? 'Remove this job and its stored report? Your original and saved copies stay on disk.'
              : 'The provider may have charged for the last request. Retry it?'}
          </span>
        )}
      </div>
      <div className="ot-actions">
        {confirm ? (
          <>
            {button('Cancel', () => setConfirm(undefined))}
            {button(
              confirm === 'remove' ? 'Remove job' : 'Retry anyway',
              () => {
                act(confirm);
                setConfirm(undefined);
              },
              true
            )}
          </>
        ) : (
          <>
            {busy
              ? button('Pause', () => act('pause'))
              : job.state === 'ready'
                ? button('Save PDF', () => act('save'), true)
                : !job.needsSelection &&
                  recordingKind(job.name) === job.kind &&
                  button(job.state === 'paused' ? 'Resume' : 'Retry', () =>
                    job.uncertain
                      ? setConfirm('retry-uncertain')
                      : act('resume')
                  )}
            {!running && button('Remove', () => setConfirm('remove'))}
          </>
        )}
      </div>
    </li>
  );
}
export function RecordingTools({
  route,
  navigate,
}: {
  route: ShellRoute;
  navigate: (route: ShellRoute) => void;
}) {
  const kind = route.tab === 'video' ? 'video' : 'audio';
  const video = kind === 'video';
  const [jobs, setJobs] = useState<ToolJob[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [drag, setDrag] = useState(false);
  const api = window.ordinTools;
  const generation = useRef({ version: 0 });
  const refresh = useCallback(
    async (recheck = false) => {
      if (!api) return;
      const version = ++generation.current.version;
      try {
        const next = await api.list(recheck);
        const recovered = recheck && (await api.recovered());
        if (version !== generation.current.version) return;
        setJobs(next);
        if (recovered)
          setNotice(
            'The saved queue was damaged. Ordin kept the jobs it could verify. Add any missing recordings again.'
          );
      } catch {
        if (version === generation.current.version)
          setError(
            'Could not read the queue. Check that Ordin can access its data folder.'
          );
      }
    },
    [api]
  );
  const processing = jobs.some(
    job => job.state === 'running' || job.state === 'queued'
  );
  useEffect(() => {
    const pending = generation.current;
    refresh(true).catch(() => setError('Could not open the recording queue.'));
    return () => {
      pending.version++;
    };
  }, [refresh]);
  useEffect(() => {
    if (!processing) return;
    const interval = setInterval(() => void refresh(), 800);
    return () => clearInterval(interval);
  }, [refresh, processing]);
  const act = async (fn: () => Promise<void>) => {
    setError('');
    setNotice('');
    try {
      await fn();
    } catch {
      setError(
        'Could not complete this action. Check the file location, permissions and available disk space.'
      );
    }
    await refresh();
  };
  const names = new Map<string, number>();
  for (const job of jobs) names.set(job.name, (names.get(job.name) ?? 0) + 1);
  const ready = jobs.filter(job => job.state === 'ready').length;
  const failed = jobs.filter(job => job.state === 'failed').length;
  return (
    <div className="ok-page-scroll">
      <section className="ok-page ot-page">
        <header className="ok-hero">
          <h1 className="ok-title">Tools</h1>
        </header>
        <SegTabs<RecordingTool>
          label="Recording tools"
          value={kind}
          options={[
            {
              label: 'Audio transcription',
              value: 'audio',
              icon: <MicrophoneIcon />,
            },
            { label: 'Video analyzer', value: 'video', icon: <PlayIcon /> },
          ]}
          onChange={tab => navigate({ section: 'tools', tab })}
        />
        <div
          className="ot-drop"
          data-drag={drag}
          onDragOver={e => {
            e.preventDefault();
            e.stopPropagation();
            setDrag(true);
          }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDrag(false);
          }}
          onDrop={e => {
            e.preventDefault();
            e.stopPropagation();
            setDrag(false);
            const files = Array.from(e.dataTransfer.files);
            if (api && files.length)
              act(() => api.add(kind, files)).catch(() =>
                setError('Could not update the recording queue.')
              );
          }}
        >
          <div>
            <h2>{video ? 'Drop videos here' : 'Drop audio files here'}</h2>
            <p>
              {video
                ? 'Get a detailed analysis of the visuals and sound, a full transcript when audio is present, and notes for every sampled frame.'
                : 'Get a full transcript with timestamps and speaker labels when available.'}{' '}
              One PDF per file.
            </p>
          </div>
          <button
            className="o-btn"
            data-variant="primary"
            disabled={!api}
            onClick={() => api && void act(() => api.choose(kind))}
          >
            {video ? 'Choose videos' : 'Choose audio files'}
          </button>
        </div>
        <p className="ot-note">
          Files stay separate from cases. Adding a file sends it to your
          configured AI services for processing.{' '}
          <button
            onClick={() => navigate({ section: 'settings', id: 'evidence' })}
          >
            Processing settings
          </button>
        </p>
        {(error || !api) && (
          <p role="alert">
            {error || 'Recording tools require the desktop app.'}
          </p>
        )}
        <header className="ot-heading">
          <h2>Queue</h2>
          <span role="status">
            {jobs.length > 0 &&
              ready +
                ' of ' +
                jobs.length +
                ' ready' +
                (failed ? ' · ' + failed + ' failed' : '')}
          </span>
          {api && ready > 1 && (
            <button
              className="o-btn"
              data-size="sm"
              disabled={saving}
              onClick={() =>
                void act(async () => {
                  setSaving(true);
                  try {
                    const result = await api.saveMany(
                      jobs.filter(j => j.state === 'ready').map(j => j.id)
                    );
                    if (result)
                      setNotice(
                        'Saved ' +
                          result.saved +
                          ' PDFs.' +
                          (result.failed
                            ? ' ' + result.failed + ' could not be saved.'
                            : '')
                      );
                  } finally {
                    setSaving(false);
                  }
                })
              }
            >
              {saving ? 'Saving…' : 'Save all ready PDFs'}
            </button>
          )}
        </header>
        {notice && <p role="status">{notice}</p>}
        {jobs.length ? (
          <ul>
            {[
              ...jobs.filter(j => j.state === 'running'),
              ...jobs.filter(j => j.state === 'queued'),
              ...jobs
                .filter(j => j.state !== 'queued' && j.state !== 'running')
                .reverse(),
            ].map(job => (
              <QueueItem
                key={job.id}
                job={job}
                duplicate={(names.get(job.name) ?? 0) > 1}
                act={action =>
                  api && void act(() => api.action(job.id, action))
                }
              />
            ))}
          </ul>
        ) : (
          <p className="ot-empty">
            Add one or more recordings. Ordin processes them one at a time while
            you work.
          </p>
        )}
      </section>
    </div>
  );
}
