import './case-preparation.css';

import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import type { EvidenceSettings } from '@affine/electron/ordin-evidence';
import {
  isProviderId,
  providerName as sharedProviderName,
} from '@affine/electron/ordin-models';
import { formatCost, workEstimate } from '@affine/electron/ordin-pricing';
import {
  failedChecks,
  isRecordingName,
  type MatterPreparationStatus,
  type RecordingState,
  unfinishedChecks,
} from '@affine/electron/ordin-recordings';
import { useEffect, useMemo, useRef, useState } from 'react';

import { RsIcon, StatusPill, type Tone } from '../sections/review-suite-ui';
import type {
  LibraryFile,
  Project,
  RecordingPreparationGap,
  RecordingPreparationReport,
} from '../workspace-state';
import { omittedPdfPages } from './case-retrieval';

type Row = {
  file: LibraryFile;
  state?: RecordingState | null;
  error?: string;
};

function pendingCount(state: RecordingState) {
  return unfinishedChecks(state);
}

function splitModel(id: string) {
  const separator = id.indexOf(':');
  return separator > 0
    ? { provider: id.slice(0, separator), model: id.slice(separator + 1) }
    : { provider: 'openai', model: id };
}

/**
 * Rough cost of the recording work still to do with the chosen models: the
 * unheard share of each audio track at the speech model's hourly price, and
 * each frame not yet described at the picture model's price. Undefined when
 * a needed model has no known price.
 */
export function preparationEstimate(
  states: (RecordingState | null | undefined)[],
  models: { transcriptionModel?: string; visualModel?: string }
) {
  let audioSeconds = 0,
    frames = 0;
  for (const state of states) {
    if (!state) continue;
    if (state.audioTotal > state.audioDone) {
      const seconds = state.plan.tracks
        .filter(track => track.kind === 'audio')
        .reduce(
          (total, track) => total + Math.max(0, track.end - track.start),
          0
        );
      audioSeconds +=
        (seconds * (state.audioTotal - state.audioDone)) / state.audioTotal;
    }
    frames += Math.max(0, state.visualTotal - state.visualDone);
  }
  let dollars = 0;
  if (audioSeconds > 0) {
    if (!models.transcriptionModel) return undefined;
    const { provider, model } = splitModel(models.transcriptionModel);
    const hour = workEstimate(provider, model, 'audio-hour');
    if (hour === undefined) return undefined;
    dollars += (hour * audioSeconds) / 3600;
  }
  if (frames > 0) {
    if (!models.visualModel) return undefined;
    const { provider, model } = splitModel(models.visualModel);
    const thousand = workEstimate(provider, model, 'frames');
    if (thousand === undefined) return undefined;
    dollars += (thousand * frames) / 1000;
  }
  return dollars;
}

export function preparationTotals(
  states: (RecordingState | null | undefined)[]
) {
  let audio = 0,
    frames = 0,
    pending = 0,
    done = 0;
  for (const state of states) {
    if (!state) continue;
    audio += state.audioTotal;
    frames += state.visualTotal;
    pending += pendingCount(state);
    done += state.done;
  }
  return { audio, frames, pending, done };
}

function preparationGap(
  file: LibraryFile,
  gap: string
): RecordingPreparationGap {
  return { fileId: file.id, name: file.name, gap, recordedAt: Date.now() };
}

export type CasePreparationProgress = {
  fileId: string;
  state?: RecordingState;
};

export function CasePreparation({
  project,
  files,
  onProcessed,
  onReport,
  onProgress,
  matterName,
}: {
  project?: Project;
  files: LibraryFile[];
  /** Name of another matter, to say which one this matter waits for. */
  matterName?: (projectId: string) => string | undefined;
  onProcessed?: (file: DiscoveryFile) => void;
  onReport?: (report: RecordingPreparationReport) => void;
  onProgress?: (progress?: CasePreparationProgress) => void;
}) {
  const projectId = project?.id;
  const documentsLeft = files.filter(
    file =>
      file.projectId === projectId &&
      ((file.pdfCoverage &&
        file.pdfCoverage.state === 'complete' &&
        omittedPdfPages(file.pdfCoverage).length > 0) ||
        (file.sourceFormat === 'image' &&
          !file.imageOcr &&
          file.sourceStatus === 'no-text'))
  ).length;
  const projectRecordings = files.filter(
    file => file.projectId === projectId && isRecordingName(file.name)
  );
  // The file list changes on every page read. Keep the same list while the
  // recordings themselves are unchanged, so inspection and polling are not
  // restarted each time.
  const recordingKey = JSON.stringify(
    projectRecordings.map(file => [
      file.id,
      file.updatedAt,
      file.passageCount ?? 0,
    ])
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const recordings = useMemo(() => projectRecordings, [recordingKey]);
  const recordingList = useRef(recordings);
  recordingList.current = recordings;
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [settings, setSettings] = useState<EvidenceSettings>();
  const [settingsState, setSettingsState] = useState<
    'loading' | 'ready' | 'unavailable'
  >('loading');
  const [approved, setApproved] = useState(false);
  const [working, setWorking] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [message, setMessage] = useState('');
  const [declined, setDeclined] = useState(false);
  // Background preparation that runs in the main process for this matter.
  const [matter, setMatter] = useState<MatterPreparationStatus>();
  const autoStarted = useRef<string | undefined>(undefined);
  const live = useRef(true);
  const batchActive = useRef(false);
  const processed = useRef(onProcessed);
  const progressReporter = useRef(onProgress);
  const inspected = useRef(new Set<string>());
  processed.current = onProcessed;
  progressReporter.current = onProgress;
  const api = window.ordinRecordings;
  const evidence = window.ordinEvidence;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const priorProject = useRef(projectId);
  useEffect(() => {
    if (priorProject.current === projectId) return;
    priorProject.current = projectId;
    inspected.current.clear();
    setRows({});
    setApproved(false);
    setWorking(false);
    setTracking(false);
    batchActive.current = false;
    setMessage('');
    setDeclined(false);
    setMatter(undefined);
    progressReporter.current?.(undefined);
  }, [projectId]);
  useEffect(() => {
    if (!projectId || !api?.matterStatus || !api.onMatterProgress) return;
    let current = true;
    let shownFile: string | undefined;
    let lastFinished: number | undefined;
    const refreshing = new Map<string, number>();
    const refresh = (fileId: string) => {
      const revision = (refreshing.get(fileId) ?? 0) + 1;
      refreshing.set(fileId, revision);
      api
        .state(projectId, fileId)
        .then(result => {
          if (
            !current ||
            refreshing.get(fileId) !== revision ||
            !result.ok ||
            !result.value
          )
            return;
          const state = result.value;
          setRows(previous => {
            const row = previous[fileId];
            return row
              ? { ...previous, [fileId]: { ...row, state } }
              : previous;
          });
          if (state.file) processed.current?.(state.file);
        })
        .catch(() => {});
    };
    const accept = (status: MatterPreparationStatus) => {
      if (!current || status.projectId !== projectId) return;
      // A recording finished: load its new passages so search and chat see them.
      // Concurrent workers do not all appear as the current file. Reconcile
      // every recording once on completion, including after a background run.
      if (status.state === 'finished' && lastFinished !== status.updatedAt) {
        lastFinished = status.updatedAt;
        for (const file of recordingList.current) refresh(file.id);
      } else if (shownFile && shownFile !== status.currentFileId)
        refresh(shownFile);
      shownFile = status.currentFileId;
      setMatter(status);
    };
    let receivedProgress = false;
    api
      .matterStatus(projectId)
      .then(result => {
        if (result.ok && !receivedProgress) accept(result.value);
      })
      .catch(() => {});
    const unsubscribe = api.onMatterProgress(status => {
      if (status.projectId === projectId) receivedProgress = true;
      accept(status);
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [api, projectId]);
  useEffect(() => {
    if (!projectId || !api || !recordings.length) return;
    let current = true;
    const inspectAll = async () => {
      for (const file of recordings) {
        const key = projectId + ':' + file.id;
        if (inspected.current.has(key)) continue;
        try {
          const result = await api.inspect(projectId, file.id);
          inspected.current.add(key);
          // The file list changes while PDFs are read, which restarts this
          // loop. Keep the answer anyway: the restarted loop skips files
          // already inspected, so dropping it left them "Checking" forever.
          if (priorProject.current !== projectId) return;
          if (result.ok) {
            setRows(previous => ({
              ...previous,
              [file.id]: { file, state: result.value },
            }));
            if (result.value.running) setTracking(true);
            if (result.value.file) processed.current?.(result.value.file);
          } else {
            setRows(previous => ({
              ...previous,
              [file.id]: { file, error: result.error },
            }));
          }
          if (!current) return;
        } catch {
          if (current)
            setRows(previous => ({
              ...previous,
              [file.id]: { file, error: 'Could not inspect this recording.' },
            }));
        }
      }
    };
    inspectAll().catch(() => {});
    return () => {
      current = false;
    };
  }, [api, projectId, recordings]);
  useEffect(() => {
    let current = true;
    if (!evidence) {
      setSettingsState('unavailable');
      return;
    }
    evidence
      .getSettings()
      .then(result => {
        if (!current) return;
        if (result.ok) setSettings(result.value);
        setSettingsState(result.ok ? 'ready' : 'unavailable');
      })
      .catch(() => {
        if (current) setSettingsState('unavailable');
      });
    return () => {
      current = false;
    };
  }, [evidence]);
  useEffect(() => {
    if (!tracking || !projectId || !api) return;
    let current = true;
    const poll = async () => {
      for (const file of recordings) {
        const result = await api.state(projectId, file.id).catch(() => null);
        if (!current || !result?.ok || !result.value?.running) continue;
        const next = { fileId: file.id, state: result.value };
        setRows(previous => ({
          ...previous,
          [file.id]: { file, state: result.value },
        }));
        progressReporter.current?.(next);
        return;
      }
      if (!batchActive.current) {
        setTracking(false);
        progressReporter.current?.(undefined);
      }
    };
    poll().catch(() => {});
    const timer = setInterval(() => {
      poll().catch(() => {});
    }, 1000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [api, projectId, recordings, tracking]);
  useEffect(() => {
    // Include older document-only matters that have no active import timer.
    if (
      !projectId ||
      !api?.matterStart ||
      declined ||
      autoStarted.current === projectId ||
      (!recordings.length && !documentsLeft) ||
      recordings.some(file => rows[file.id] === undefined) ||
      !settings?.connected ||
      !settings.preferences.cloudEnabled ||
      (api.matterStatus && matter?.state !== 'idle')
    )
      return;
    if (
      !documentsLeft &&
      !preparationTotals(recordings.map(file => rows[file.id]?.state)).pending
    )
      return;
    autoStarted.current = projectId;
    setApproved(true);
    api
      .matterStart(projectId)
      .then(result => {
        if (!live.current || priorProject.current !== projectId) return;
        if (result.ok) setMatter(result.value);
        else {
          setApproved(false);
          setMessage('Reading paused. ' + result.error);
        }
      })
      .catch(() => {
        if (!live.current || priorProject.current !== projectId) return;
        setApproved(false);
        setMessage('Reading paused. Try again.');
      });
  }, [
    api,
    declined,
    documentsLeft,
    matter?.state,
    projectId,
    recordings,
    rows,
    settings,
  ]);
  // Waiting behind a matter that is no longer in counsel's list (deleted, or
  // left over from an earlier copy of the workspace): stop that one instead.
  const orphan =
    matter?.state === 'queued' &&
    matter.waitingFor &&
    matterName &&
    matterName(matter.waitingFor) === undefined
      ? matter.waitingFor
      : undefined;
  useEffect(() => {
    if (orphan && api?.matterStop) api.matterStop(orphan).catch(() => {});
  }, [api, orphan]);
  if (!projectId || !api) return null;
  const canPrepareDocuments = !!api.matterStart && documentsLeft > 0;
  if (
    !recordings.length &&
    !canPrepareDocuments &&
    matter?.state !== 'running' &&
    matter?.state !== 'queued'
  )
    return null;
  const states = recordings.map(file => rows[file.id]?.state);
  const totals = preparationTotals(states);
  const inspecting = recordings.some(file => rows[file.id] === undefined);
  const errorRows = recordings.flatMap(file => {
    const error = rows[file.id]?.error;
    return error ? [{ file, error }] : [];
  });
  const lastReport = project?.recordingPreparation;
  const preferences = settings?.preferences;
  const recipientNames = [
    ...new Set(
      [
        totals.audio ? preferences?.transcriptionModel : undefined,
        totals.frames || canPrepareDocuments
          ? preferences?.visualModel
          : undefined,
      ]
        .map(id => id?.split(':')[0])
        .flatMap(provider => (provider ? [providerName(provider)] : []))
    ),
  ];
  const recipients = recipientNames.join(' and ') || 'your model provider';
  const cloudReady = !!(
    settings?.connected &&
    preferences?.cloudEnabled &&
    (!totals.audio ||
      settings.transcriptionModels.includes(preferences.transcriptionModel)) &&
    (!(totals.frames || canPrepareDocuments) ||
      settings.visualModels.includes(preferences.visualModel))
  );
  const unreportedErrors = errorRows.filter(
    row => !lastReport?.gaps.some(gap => gap.fileId === row.file.id)
  );
  const currentGaps = matter?.state === 'finished' ? matter.gaps : undefined;
  const shownGaps = [
    ...(currentGaps ?? lastReport?.gaps ?? []).filter(
      gap =>
        recordings.some(file => file.id === gap.fileId) &&
        !errorRows.some(row => row.file.id === gap.fileId)
    ),
    ...errorRows.map(row => ({
      fileId: row.file.id,
      name: row.file.name,
      gap: row.error,
      recordedAt: 0,
    })),
  ];
  const matterBusy = matter?.state === 'running' || matter?.state === 'queued';
  async function prepareMedia(retryInterrupted = false) {
    if (!api || !projectId || working) return;
    if (api.matterStart) {
      // The main process prepares the whole matter and keeps going while
      // counsel works elsewhere in the app.
      setApproved(true);
      setDeclined(false);
      setMessage('');
      const result = await (
        retryInterrupted
          ? api.matterStart(projectId, 'interrupted')
          : api.matterStart(projectId)
      ).catch(() => undefined);
      if (priorProject.current !== projectId || !live.current) return;
      if (result?.ok) setMatter(result.value);
      else {
        setApproved(false);
        setMessage(
          'Reading paused. ' +
            (result?.error ?? 'Could not start reading. Try again.')
        );
      }
      return;
    }
    batchActive.current = true;
    setApproved(true);
    setWorking(true);
    setTracking(true);
    setMessage('');
    const startedAt = Date.now();
    const gaps: RecordingPreparationGap[] = recordings.flatMap(file => {
      const error = rows[file.id]?.error;
      return error ? [preparationGap(file, error)] : [];
    });
    const latest = new Map(
      recordings.map(file => [file.id, rows[file.id]?.state])
    );
    const completedCount = () =>
      recordings.filter(file => latest.get(file.id)?.pending === 0).length;
    const issueCount = () =>
      [...latest.values()].reduce(
        (total, state) => total + (state ? failedChecks(state) : 0),
        0
      );
    const publish = (status: RecordingPreparationReport['status']) =>
      onReport?.({
        status,
        startedAt,
        updatedAt: Date.now(),
        totalRecordings: recordings.length,
        completedRecordings: completedCount(),
        gaps: gaps.map(gap => ({ ...gap })),
        intervalIssues: issueCount(),
      });
    const rememberGap = (file: LibraryFile, text: string) => {
      const existing = gaps.findIndex(gap => gap.fileId === file.id);
      const next = preparationGap(file, text);
      if (existing === -1) gaps.push(next);
      else gaps[existing] = next;
      publish('started');
    };
    publish('started');
    try {
      for (const file of recordings) {
        const state = rows[file.id]?.state;
        if (!state || !pendingCount(state)) continue;
        progressReporter.current?.({ fileId: file.id });
        try {
          const result = await api.start(projectId, file.id);
          if (result.ok) {
            latest.set(file.id, result.value);
            if (live.current)
              setRows(previous => ({
                ...previous,
                [file.id]: { file, state: result.value },
              }));
            if (result.value.file) processed.current?.(result.value.file);
          } else {
            rememberGap(file, result.error);
            if (live.current)
              setRows(previous => ({
                ...previous,
                [file.id]: { file, state, error: result.error },
              }));
          }
        } catch {
          rememberGap(
            file,
            'Reading stopped before this recording finished. What was read is saved.'
          );
        }
      }
      const issues = issueCount();
      publish(
        gaps.length
          ? 'completed-with-gaps'
          : issues
            ? 'completed-with-issues'
            : 'completed'
      );
      if (live.current)
        setMessage(
          gaps.length
            ? `Ordin finished reading the files. ${gaps.length} ${gaps.length === 1 ? 'recording needs' : 'recordings need'} attention.`
            : issues
              ? 'Ordin finished reading. Some files need a second look.'
              : 'Ordin finished reading the files.'
        );
    } catch {
      if (live.current)
        setMessage('Reading paused. What is already read is saved.');
    } finally {
      batchActive.current = false;
      if (live.current) {
        setWorking(false);
        setTracking(false);
        progressReporter.current?.(undefined);
      }
    }
  }
  const remaining = totals.pending > 0 || canPrepareDocuments;
  const paused = declined || matter?.state === 'paused';
  const consent =
    !inspecting &&
    !tracking &&
    remaining &&
    !approved &&
    !paused &&
    !matterBusy;
  const automatic = !!api.matterStart && matter?.state === 'idle' && cloudReady;
  const offer = consent && cloudReady && !automatic;
  // A paused matter can be picked up again from the same panel.
  const resumable =
    (paused ||
      (approved &&
        (matter?.state === 'finished' || matter?.state === 'needs-setup'))) &&
    !matterBusy &&
    ((matter?.state === 'paused' && !!api.matterStart && inspecting) ||
      (!inspecting && !tracking && remaining)) &&
    cloudReady;
  function preparationStatus(): { label: string; tone?: Tone; busy?: boolean } {
    if (paused) return { label: 'Paused' };
    if (matter?.state === 'queued') return { label: 'Waiting', tone: 'info' };
    if (matterBusy || tracking)
      return { label: 'Reading', tone: 'accent', busy: true };
    if (inspecting) return { label: 'Checking', tone: 'info', busy: true };
    if (shownGaps.length)
      return {
        label:
          shownGaps.length +
          (shownGaps.length === 1 ? ' recording issue' : ' recording issues'),
        tone: 'warning',
      };
    if (!totals.pending && !documentsLeft)
      return { label: 'All read', tone: 'success' };
    if (settingsState === 'loading') return { label: 'Checking settings' };
    if (!cloudReady || matter?.state === 'needs-setup')
      return { label: 'Waiting' };
    if (totals.done || matter?.photosDone)
      return { label: 'Partly read', tone: 'info' };
    return { label: 'Ready to read', tone: 'info' };
  }
  const status = preparationStatus();
  const overallChecks = totals.done + totals.pending;
  const overallPercent = overallChecks
    ? Math.min(100, Math.round((totals.done / overallChecks) * 100))
    : 0;
  const recordingsLeft = recordings.filter(file => {
    const state = rows[file.id]?.state;
    return !!state && pendingCount(state) > 0;
  }).length;
  // Cost of the recording work still to do, at the chosen models' prices.
  const toFinish = preparationEstimate(states, preferences ?? {});
  // PDF pages, pictures and recording checks can run at the same time.
  const photos = matter?.photos ?? 0;
  const framesAndAudio = matter?.checksTotal ?? 0;
  const photoPhase = !!photos && !framesAndAudio;
  const checkingRecordings =
    matterBusy && matter?.recordingsChecked !== undefined;
  const runUnit = checkingRecordings
    ? 'recordings checked'
    : photoPhase
      ? 'images and PDF pages'
      : 'checks';
  const runTotal = checkingRecordings
    ? (matter?.recordings ?? 0)
    : photos + framesAndAudio;
  const runDone = checkingRecordings
    ? (matter?.recordingsChecked ?? 0)
    : (matter?.photosDone ?? 0) + (matter?.checksDone ?? 0);
  const runPercent = runTotal
    ? Math.min(
        runDone < runTotal ? 99 : 100,
        Math.round((runDone / runTotal) * 100)
      )
    : 0;
  const runName =
    photos && framesAndAudio
      ? 'case files'
      : photoPhase
        ? 'images and PDF pages'
        : matter?.currentName;
  const remainingChecks =
    matter && matter.checksTotal && !inspecting
      ? Math.max(0, matter.checksTotal - matter.checksDone)
      : totals.pending;
  // Ordin prepares one matter at a time; this one is in line behind another.
  const waitingFor =
    matter?.state === 'queued' && matter.waitingFor
      ? matter.waitingFor
      : undefined;
  const waitingName = waitingFor
    ? (matterName?.(waitingFor) ?? 'another case')
    : undefined;
  async function prepareFirst() {
    if (!api?.matterFirst || !projectId) return;
    setDeclined(false);
    const result = await api.matterFirst(projectId).catch(() => undefined);
    if (result?.ok) setMatter(result.value);
  }
  async function pause() {
    if (!api?.matterStop || !projectId) return;
    setDeclined(true);
    await api.matterStop(projectId).catch(() => undefined);
    await api
      .stop(projectId, matter?.currentFileId ?? '')
      .catch(() => undefined);
  }
  const tone = messageTone(message);
  return (
    <section
      className="ordin-source-info ordin-prep"
      aria-label="Reading your files"
    >
      <header className="ordin-prep-head">
        <span className="ordin-prep-glyph" aria-hidden="true">
          <RsIcon.Video />
        </span>
        <h3>
          {matter?.state === 'running' || tracking
            ? 'Reading your files'
            : 'File preparation'}
        </h3>
        <StatusPill
          tone={status.tone === 'warning' ? undefined : status.tone}
          icon={
            status.busy ? (
              <span className="o-spinner" aria-hidden="true" />
            ) : undefined
          }
        >
          {status.label}
        </StatusPill>
        {matterBusy && (
          <div className="ordin-prep-actions">
            {waitingFor && api.matterFirst && (
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                data-variant="primary"
                onClick={() => void prepareFirst()}
              >
                Read this case first
              </button>
            )}
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              data-variant="ghost"
              onClick={() => void pause()}
            >
              Pause reading
            </button>
          </div>
        )}
        {(offer || resumable) && !matter?.interrupted && (
          <div className="ordin-prep-actions">
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              data-variant="primary"
              disabled={working}
              onClick={() => void prepareMedia()}
            >
              {paused || totals.done
                ? 'Continue reading'
                : canPrepareDocuments
                  ? 'Read these files'
                  : 'Read the recordings'}
            </button>
          </div>
        )}
      </header>
      <div className="ordin-prep-body">
        {matterBusy ? (
          <div className="ordin-prep-progress">
            <div className="ordin-prep-progress-copy">
              <span className="ordin-prep-progress-label">
                {matter?.state === 'queued' ? (
                  waitingName ? (
                    <>
                      Waiting for <strong>{waitingName}</strong> to finish.
                      Ordin reads one case at a time.
                    </>
                  ) : (
                    'Waiting to start…'
                  )
                ) : checkingRecordings ? (
                  'Checking recording lengths and scenes — ' + runPercent + '%'
                ) : !runName && !runTotal ? (
                  'Checking this case’s recordings…'
                ) : (
                  <>
                    Preparing <strong>{runName ?? 'recordings'}</strong>
                    {runTotal ? ' — ' + runPercent + '%' : ''}
                  </>
                )}
              </span>
              {matter?.state !== 'queued' && (
                <span className="ordin-prep-progress-count">
                  {runDone.toLocaleString()} / {runTotal.toLocaleString()}{' '}
                  {runUnit}
                </span>
              )}
            </div>
            <div
              className="ordin-prep-meter"
              role="progressbar"
              aria-label="Reading your files progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={runTotal ? runPercent : undefined}
              data-indeterminate={runTotal ? undefined : true}
            >
              <span
                style={runTotal ? { width: runPercent + '%' } : undefined}
              />
            </div>
          </div>
        ) : tracking ? (
          <div className="ordin-prep-progress">
            <div className="ordin-prep-progress-copy">
              <span className="ordin-prep-progress-label">
                Preparing case files
                {overallChecks ? ' — ' + overallPercent + '%' : ''}
              </span>
              <span className="ordin-prep-progress-count">
                {recordingsLeft
                  ? recordingsLeft +
                    ' of ' +
                    recordings.length +
                    (recordings.length === 1
                      ? ' recording left'
                      : ' recordings left')
                  : 'Finishing up'}
              </span>
            </div>
            <div
              className="ordin-prep-meter"
              role="progressbar"
              aria-label="Reading your files progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={overallChecks ? overallPercent : undefined}
              data-indeterminate={overallChecks ? undefined : true}
            >
              <span
                style={
                  overallChecks ? { width: overallPercent + '%' } : undefined
                }
              />
            </div>
          </div>
        ) : inspecting && matter?.state !== 'paused' ? (
          <div className="ordin-prep-progress" data-muted>
            <div className="ordin-prep-progress-copy">
              <span className="ordin-prep-progress-label">
                Checking case files…
              </span>
              <span className="ordin-prep-progress-count">
                {(
                  recordings.length -
                  recordings.filter(file => rows[file.id] === undefined).length
                ).toLocaleString()}{' '}
                / {recordings.length.toLocaleString()} recordings
              </span>
            </div>
            <div
              className="ordin-prep-meter"
              role="progressbar"
              aria-label="Checking case files"
              data-indeterminate={true}
            >
              <span />
            </div>
          </div>
        ) : null}
        {offer && (
          <div className="ordin-prep-consent" role="note">
            <CloudGlyph />
            <p>
              Preparing uses <strong>{recipients}</strong> to review this
              matter&apos;s{' '}
              {canPrepareDocuments
                ? recordings.length
                  ? 'recordings, images and PDF pages.'
                  : 'images and PDF pages.'
                : 'recording audio and video.'}{' '}
              {api.matterStart
                ? 'Ordin reads new files on its own, following your Settings.'
                : 'Nothing is sent until you choose Read the recordings.'}
            </p>
          </div>
        )}
        {(offer || ((matterBusy || tracking) && !photoPhase)) &&
          toFinish !== undefined &&
          toFinish >= 0.01 && (
            <details className="ordin-prep-cost">
              <summary>Recording estimate</summary>
              <span>
                About {formatCost(toFinish)} more to finish these recordings.
              </span>
            </details>
          )}
        {matter?.interrupted &&
          !matterBusy &&
          api.matterStart &&
          cloudReady && (
            <div className="ordin-prep-row">
              <span>
                Some readings were interrupted. Retrying may incur a second
                charge.
              </span>
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                disabled={working}
                onClick={() => void prepareMedia(true)}
              >
                Retry unfinished items
              </button>
            </div>
          )}
        {!!currentGaps?.length && !matterBusy && (
          <details className="ordin-prep-cost">
            <summary>
              {currentGaps.length === 1
                ? '1 incomplete item'
                : currentGaps.length + ' incomplete items'}
            </summary>
            {currentGaps.map((gap, i) => (
              <p key={i}>
                {gap.name} — {gap.gap}
              </p>
            ))}
          </details>
        )}
        {(consent || paused) && !cloudReady && !matter?.setupHint && (
          <p className="ordin-prep-row">
            {settingsState === 'loading' ? (
              <span className="o-spinner" aria-hidden="true" />
            ) : (
              <RsIcon.Clock />
            )}
            {settingsState === 'loading'
              ? 'Checking your settings…'
              : 'Connect an AI account in Settings so Ordin can read these files.'}
          </p>
        )}
        {(matter?.state === 'needs-setup' || matter?.state === 'running') &&
          matter.setupHint && (
            <p role="status" className="ordin-prep-row" data-tone="warning">
              <RsIcon.Clock />
              {matter.setupHint} Completed work is saved.
            </p>
          )}
        {declined && (
          <p role="status" className="ordin-prep-row">
            <RsIcon.Lock />
            {totals.done
              ? 'The rest of the recordings has not been read. What is already read is kept.'
              : 'Reading is paused.'}
          </p>
        )}
        {lastReport?.status === 'started' &&
          // Only when something is actually left: a finished matter whose
          // last run was cut short has nothing to resume.
          (remainingChecks > 0 ||
            (matter?.photos ?? 0) > (matter?.photosDone ?? 0)) &&
          !tracking &&
          !inspecting &&
          // Wait for the live status; until it loads a running preparation
          // would look stopped.
          (matter !== undefined || !api?.matterStatus) &&
          !matterBusy &&
          matter?.state !== 'needs-setup' &&
          !message && (
            <p role="status" className="ordin-prep-row" data-tone="warning">
              <RsIcon.Clock />
              Last batch stopped early. Completed steps are saved on this
              device; resume to finish the remaining checks.
            </p>
          )}
        {lastReport &&
          lastReport.status !== 'started' &&
          recordings.length > 0 &&
          !remaining &&
          !currentGaps?.length &&
          !tracking &&
          !matterBusy &&
          !message &&
          !unreportedErrors.length && (
            <p
              role="status"
              className="ordin-prep-row"
              data-tone={
                lastReport.status === 'completed' ? 'success' : 'warning'
              }
            >
              {lastReport.status === 'completed' ? (
                <RsIcon.Check />
              ) : (
                <RsIcon.Alert />
              )}
              <span>
                Preparation finished — {lastReport.completedRecordings} of{' '}
                {lastReport.totalRecordings}{' '}
                {lastReport.totalRecordings === 1 ? 'recording' : 'recordings'}{' '}
                prepared.
                {lastReport.gaps.length
                  ? ` ${lastReport.gaps.length} need attention.`
                  : lastReport.intervalIssues
                    ? ' Some results need review.'
                    : ''}
              </span>
            </p>
          )}
        {message && (
          <p role="status" className="ordin-prep-row" data-tone={tone}>
            {tone === 'success' ? <RsIcon.Check /> : <RsIcon.Alert />}
            {message}
          </p>
        )}
        {!!unreportedErrors.length && !tracking && !message && (
          <p role="status" className="ordin-prep-row" data-tone="warning">
            <RsIcon.Alert />
            {unreportedErrors.length === 1
              ? '1 recording needs attention.'
              : unreportedErrors.length + ' recordings need attention.'}
          </p>
        )}
        {(cloudReady || tracking || matterBusy || totals.done > 0) && (
          <div className="ordin-prep-foot">
            <p className="ordin-prep-helper">
              <RsIcon.Lock />
              <span>
                {matterBusy || tracking
                  ? 'Ordin is reading on its own. You can pause at any time.'
                  : !remaining &&
                      !shownGaps.length &&
                      !inspecting &&
                      totals.done > 0
                    ? 'Everything has been read. You can search these files or ask about them.'
                    : totals.done > 0 || (matter?.photosDone ?? 0) > 0
                      ? 'What is already read is saved.'
                      : recordings.length
                        ? 'These recordings have not been read yet.'
                        : 'Pages and photos are read automatically.'}
              </span>
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

/** Company name for a provider id or a "provider:model" selection. */
function providerName(id: string) {
  const provider = id.split(':')[0];
  return isProviderId(provider)
    ? sharedProviderName(provider)
    : 'your model provider';
}

/** Tone for the closing batch message; wording comes from prepareMedia. */
function messageTone(message: string): Tone | undefined {
  if (!message) return undefined;
  if (/attention|issue|paused/.test(message)) return 'warning';
  return 'success';
}

function CloudGlyph() {
  return (
    <svg
      className="ordin-prep-cloud"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.75 12.75h6.5a2.75 2.75 0 0 0 .35-5.48A3.75 3.75 0 0 0 4.4 6.6a3.1 3.1 0 0 0 .35 6.15Z" />
      <path d="M8 11V8.25M6.75 9.4 8 8.15 9.25 9.4" />
    </svg>
  );
}
