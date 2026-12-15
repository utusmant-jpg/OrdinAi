import {
  pdfRangeCount,
  pdfWithheldPages,
} from '@affine/electron/ordin-discovery';
import type { EvidencePreferences } from '@affine/electron/ordin-evidence';
import { isProviderId, providerName } from '@affine/electron/ordin-models';
import { formatCost } from '@affine/electron/ordin-pricing';
import {
  type MatterPreparationStatus,
  recordingFrameSamplingSummary,
  recordingKind,
  type RecordingState,
} from '@affine/electron/ordin-recordings';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import { readingNow } from '../ui/file-readiness';
import type { LibraryFile } from '../workspace-state';
import { fileKind } from './file-browser';
import { timeLeftLabel } from './library-progress';

const count = new Intl.NumberFormat();

/** Progress readings over time, for a speed-based estimate. */
export type WorkSample = { at: number; done: number };
const SAMPLE_WINDOW = 3 * 60_000;

/** Adds a reading; a count that went down starts a new measurement. */
export function addSample(
  samples: WorkSample[],
  at: number,
  done: number
): WorkSample[] {
  const last = samples.at(-1);
  if (!last || done < last.done) return [{ at, done }];
  if (done === last.done) return samples;
  const next = [...samples, { at, done }];
  // Keep the last few minutes so the speed follows the current work, but
  // always keep one earlier reading to measure from.
  while (next.length > 2 && at - next[1].at > SAMPLE_WINDOW) next.shift();
  return next;
}

/** Seconds left at the speed seen so far, once there is enough to tell. */
export function secondsLeft(
  samples: WorkSample[],
  now: number,
  done: number,
  total: number
) {
  const first = samples[0];
  if (!first || total <= done) return undefined;
  const elapsed = (now - first.at) / 1000;
  const progressed = done - first.done;
  const last = samples[samples.length - 1];
  if (elapsed < 15 || progressed < 1 || now - last.at > 30_000)
    return undefined;
  return (total - done) / (progressed / elapsed);
}

/** Follows one count over time and returns its estimate. */
function useSecondsLeft(done: number, total: number, active: boolean) {
  const samples = useRef<WorkSample[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      samples.current = [];
      return;
    }
    samples.current = addSample(samples.current, Date.now(), done);
  }, [active, done]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [active]);
  return active ? secondsLeft(samples.current, now, done, total) : undefined;
}

/** The live status of the matter's background preparation. */
export function useMatterStatus(projectId: string | undefined) {
  const [status, setStatus] = useState<MatterPreparationStatus>();
  useEffect(() => {
    setStatus(undefined);
    const api = window.ordinRecordings;
    if (!projectId || !api?.matterStatus || !api.onMatterProgress) return;
    let live = true;
    const accept = (next: MatterPreparationStatus) => {
      if (live && next.projectId === projectId) setStatus(next);
    };
    let receivedProgress = false;
    const stop = api.onMatterProgress(next => {
      if (next.projectId === projectId) receivedProgress = true;
      accept(next);
    });
    api
      .matterStatus(projectId)
      .then(result => {
        if (result.ok && !receivedProgress) accept(result.value);
      })
      .catch(() => {});
    return () => {
      live = false;
      stop();
    };
  }, [projectId]);
  return status?.projectId === projectId ? status : undefined;
}

/** The models chosen in Evidence settings. */
export function useEvidenceModels() {
  const [preferences, setPreferences] = useState<EvidencePreferences>();
  useEffect(() => {
    let live = true;
    window.ordinEvidence
      ?.getSettings()
      .then(result => {
        if (live && result.ok) setPreferences(result.value.preferences);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return preferences;
}

/** "gpt-5 · OpenAI" for a "provider:model" choice. */
export function modelLabel(choice: string | undefined) {
  if (!choice) return undefined;
  const at = choice.indexOf(':');
  if (at < 0) return choice;
  const provider = choice.slice(0, at);
  const model = choice.slice(at + 1);
  return isProviderId(provider)
    ? model + ' · ' + providerName(provider)
    : model;
}

const isMatterBusy = (matter?: MatterPreparationStatus) =>
  matter?.state === 'running' || matter?.state === 'queued';

type Group = { done: number; total: number; one: string; many: string };

/** Finished and total files of each kind, for the line under the bar. */
export function processingCounts(
  files: LibraryFile[],
  matter?: MatterPreparationStatus
): Group[] {
  const documents = files.filter(f => {
    const kind = fileKind(f.name);
    return kind === 'PDF' || kind === 'Document';
  });
  const photos = files.filter(f => fileKind(f.name) === 'Image');
  const recordings = files.filter(f => recordingKind(f.name));
  const videos = recordings.filter(f => recordingKind(f.name) === 'video');
  const groups: Group[] = [];
  if (documents.length)
    groups.push({
      done: documents.filter(f => {
        const pdf = f.pdfCoverage;
        return pdf
          ? pdf.state === 'complete' &&
              pdf.pages !== null &&
              !pdf.gaps.length &&
              !pdf.failedPages?.length &&
              pdf.searchable + pdfWithheldPages(pdf) >= pdf.pages
          : f.sourceStatus === 'ready';
      }).length,
      total: documents.length,
      one: 'document',
      many: 'documents',
    });
  // The preparation queue can still be working through its first batch
  // when Files has already counted the pages of the rest of the production.
  const pictures = matter?.photos
    ? Math.max(
        matter.photos,
        documents.reduce((total, file) => {
          const pdf = file.pdfCoverage;
          return (
            total +
            (pdf?.pages ? Math.max(0, pdf.pages - pdfWithheldPages(pdf)) : 0)
          );
        }, photos.length)
      )
    : 0;
  if (pictures)
    groups.push({
      done: Math.min(matter?.photosDone ?? 0, pictures),
      total: pictures,
      one: 'image or PDF page',
      many: 'images and PDF pages',
    });
  else if (photos.length)
    groups.push({
      done: photos.filter(f => (f.imageOcr ?? f.sourceStatus) === 'ready')
        .length,
      total: photos.length,
      one: 'photo',
      many: 'photos',
    });
  if (recordings.length) {
    const total = matter?.recordings || recordings.length;
    const done = matter?.recordings
      ? matter.finishedRecordings
      : recordings.filter(
          f =>
            f.recordingProgress?.total &&
            f.recordingProgress.done === f.recordingProgress.total
        ).length;
    const [one, many] =
      videos.length === recordings.length
        ? ['video', 'videos']
        : videos.length
          ? ['recording', 'recordings']
          : ['audio file', 'audio files'];
    groups.push({ done: Math.min(done, total), total, one, many });
  }
  return groups;
}

/**
 * One line under the preparation bar: how many files of each kind are done
 * and roughly how long the rest will take. Shown only while work is running.
 */
export function ProcessingSummary({
  files,
  matter,
}: {
  files: LibraryFile[];
  matter?: MatterPreparationStatus;
}) {
  const busy = isMatterBusy(matter);
  const documentsWorking = files.some(
    f => f.pdfCoverage?.state === 'indexing' || f.imageOcr === 'pending'
  );
  const active = busy || documentsWorking;
  const groups = processingCounts(files, busy ? matter : undefined);
  const documents = groups.find(g => g.one === 'document');
  const documentSeconds = useSecondsLeft(
    documents?.done ?? 0,
    documents?.total ?? 0,
    active && documentsWorking
  );
  const photoPhase = busy && matter?.phase === 'photos';
  const checks = useSecondsLeft(
    matter?.checksDone ?? 0,
    matter?.checksTotal ?? 0,
    busy && !photoPhase
  );
  const pictureTotal =
    groups.find(g => g.one === 'image or PDF page')?.total ?? 0;
  const picturesWaiting = busy && pictureTotal > (matter?.photosDone ?? 0);
  const pictures = useSecondsLeft(
    matter?.photosDone ?? 0,
    pictureTotal,
    picturesWaiting
  );
  if (!active || !groups.length) return null;
  // Visual and recording jobs run in parallel. Estimate both and show the slower one.
  const estimates = [
    documentsWorking ? documentSeconds : 0,
    busy && !photoPhase ? checks : 0,
    picturesWaiting ? pictures : 0,
  ];
  const seconds = estimates.some(value => value === undefined)
    ? undefined
    : Math.max(...(estimates as number[]));
  const range = matter?.etaSeconds;
  const cost = matter?.estimatedCostUsd;
  const eta =
    range &&
    Number.isFinite(range.min) &&
    Number.isFinite(range.max) &&
    range.min >= 0 &&
    range.max >= range.min
      ? range.max < 60
        ? 'Less than a minute left'
        : Math.floor(range.min / 60) +
          '–' +
          Math.ceil(range.max / 60) +
          ' min left'
      : seconds !== undefined && seconds > 0
        ? timeLeftLabel(seconds)
        : 'Working out how long this will take';
  return (
    <div className="ordin-processing-summary" aria-label="Processing progress">
      <ul className="ordin-processing-counts">
        {groups.map(group => (
          <li
            key={group.one}
            data-done={group.done >= group.total || undefined}
          >
            <strong>{count.format(group.done)}</strong>
            {' of ' + count.format(group.total) + ' '}
            {group.total === 1 ? group.one : group.many}
          </li>
        ))}
      </ul>
      <span className="ordin-processing-eta">{eta}</span>
      {busy && cost !== undefined && Number.isFinite(cost) && cost > 0 && (
        <details className="ordin-processing-eta">
          <summary>Estimate</summary>
          <span>About {formatCost(cost)} remaining</span>
        </details>
      )}
    </div>
  );
}

function duration(seconds: number) {
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function Meter({
  done,
  total,
  label,
}: {
  done: number;
  total: number;
  label: string;
}) {
  const value = total ? Math.min(1, done / total) : 0;
  return (
    <span
      className="ordin-processing-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      style={{ '--value': value } as CSSProperties}
    />
  );
}

type Line = {
  label: string;
  value: string;
  note?: string;
  meter?: { done: number; total: number };
};

function DetailGrid({ lines }: { lines: Line[] }) {
  return (
    <dl className="ordin-processing-grid">
      {lines.map(line => (
        <div key={line.label} className="ordin-processing-line">
          <dt>{line.label}</dt>
          <dd>
            <span className="ordin-processing-value">{line.value}</span>
            {line.meter && (
              <Meter
                done={line.meter.done}
                total={line.meter.total}
                label={line.label}
              />
            )}
            {line.note && (
              <span className="ordin-processing-note">{line.note}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function of(done: number, total: number, unit: string) {
  return `${count.format(done)} of ${count.format(total)} ${unit}`;
}

/** Live state of a recording, refreshed while it is being prepared. */
function useRecordingState(
  projectId: string | undefined,
  fileId: string,
  current: boolean
) {
  const [state, setState] = useState<RecordingState | null>();
  useEffect(() => {
    const api = window.ordinRecordings;
    if (!api || !projectId) {
      setState(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      api
        .state(projectId, fileId)
        .then(result => {
          if (!live) return;
          const next = result.ok ? result.value : null;
          setState(next);
          if (next?.running || current) timer = setTimeout(load, 2000);
        })
        .catch(() => {
          if (live) setState(null);
        });
    };
    load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, fileId, current]);
  return state;
}

function RecordingDetail({
  file,
  matter,
  models,
}: {
  file: LibraryFile;
  matter?: MatterPreparationStatus;
  models?: EvidencePreferences;
}) {
  const current = readingNow(file, matter);
  const state = useRecordingState(file.projectId, file.id, current);
  const running = !!state?.running || current;
  const seconds = useSecondsLeft(
    state?.done ?? 0,
    state?.total ?? 0,
    running && !!state
  );
  if (state === undefined)
    return (
      <p className="ordin-processing-empty">
        <span className="o-spinner" aria-hidden="true" /> Checking this
        recording…
      </p>
    );
  if (state === null)
    return (
      <p className="ordin-processing-empty">
        This recording has not been inspected yet. Its details appear once
        preparation starts.
      </p>
    );
  const left = state.total - state.done;
  const stage = running
    ? state.audioDone < state.audioTotal && state.visualDone < state.visualTotal
      ? 'Listening to the audio and looking at frames'
      : state.audioDone < state.audioTotal
        ? 'Listening to the audio'
        : state.visualDone < state.visualTotal
          ? 'Looking at frames'
          : 'Saving the results'
    : left <= 0
      ? state.issues
        ? 'Prepared with source notes'
        : 'Prepared'
      : isMatterBusy(matter)
        ? 'Waiting for its turn'
        : state.done
          ? 'Paused part way'
          : 'Not started';
  const lines: Line[] = [
    { label: 'Status', value: stage },
    { label: 'Length', value: duration(state.plan.duration) },
  ];
  if (state.audioTotal)
    lines.push({
      label: 'Audio',
      value: of(state.audioDone, state.audioTotal, 'sections heard'),
      note: modelLabel(models?.transcriptionModel),
      meter: { done: state.audioDone, total: state.audioTotal },
    });
  if (state.plan.audioOverlap)
    lines.push({
      label: 'Audio overlap',
      value: state.plan.audioOverlap + ' s between intervals',
    });
  if (state.uncertain)
    lines.push({
      label: 'Billing unknown',
      value: state.uncertain + ' requests',
      note: 'Check provider usage before retrying these requests.',
    });
  if (state.visualTotal)
    lines.push({
      label: 'Frames',
      value: of(state.visualDone, state.visualTotal, 'frames checked'),
      note:
        [
          modelLabel(models?.visualModel),
          recordingFrameSamplingSummary(state.plan),
        ]
          .filter(Boolean)
          .join(' · ') || undefined,
      meter: { done: state.visualDone, total: state.visualTotal },
    });
  lines.push({
    label: 'Left',
    value:
      left > 0
        ? `${count.format(left)} ${left === 1 ? 'step' : 'steps'}`
        : 'Nothing',
  });
  if (running)
    lines.push({
      label: 'Time left',
      value:
        seconds === undefined ? 'Measuring the speed…' : timeLeftLabel(seconds),
    });
  if (state.issues)
    lines.push({
      label: 'Source notes',
      value: `${count.format(state.issues)} ${state.issues === 1 ? 'note' : 'notes'}`,
      note: state.firstIssue?.reason,
    });
  return <DetailGrid lines={lines} />;
}

function PdfDetail({
  coverage,
  reading,
}: {
  coverage: NonNullable<LibraryFile['pdfCoverage']>;
  reading: boolean;
}) {
  const read = coverage.searchable + pdfWithheldPages(coverage);
  const seconds = useSecondsLeft(
    read,
    coverage.pages ?? 0,
    coverage.state === 'indexing' && coverage.pages !== null
  );
  const lines: Line[] = [
    {
      label: 'Status',
      value:
        coverage.state === 'indexing'
          ? 'Reading pages'
          : coverage.state === 'stopped'
            ? 'Stopped part way'
            : coverage.failedPages?.length
              ? 'Needs retry'
              : coverage.gaps.length
                ? reading
                  ? 'Reading pages'
                  : 'Waiting'
                : 'Read',
    },
    {
      label: 'Pages',
      value:
        coverage.pages === null
          ? count.format(read) + ' read so far'
          : of(Math.min(read, coverage.pages), coverage.pages, 'read'),
      note: 'Includes confirmed blank and redacted pages',
      meter:
        coverage.pages === null
          ? undefined
          : { done: Math.min(read, coverage.pages), total: coverage.pages },
    },
    {
      label: 'Searchable',
      value: `${count.format(coverage.searchable)} ${coverage.searchable === 1 ? 'page' : 'pages'}`,
    },
  ];
  if (coverage.reviewPages?.length)
    lines.push({
      label: 'Source notes',
      value: 'Pages ' + coverage.reviewPages.join(', '),
      note: 'Compare the saved text with the original.',
    });
  const gaps = pdfRangeCount(coverage.gaps);
  if (gaps)
    lines.push({
      label: 'Not read yet',
      value: `${count.format(gaps)} ${gaps === 1 ? 'page' : 'pages'}`,
    });
  if (coverage.failedPages?.length)
    lines.push({
      label: 'Unreadable',
      value: `${count.format(coverage.failedPages.length)} ${coverage.failedPages.length === 1 ? 'page' : 'pages'}`,
    });
  if (coverage.state === 'indexing')
    lines.push({
      label: 'Time left',
      value:
        seconds === undefined ? 'Measuring the speed…' : timeLeftLabel(seconds),
    });
  return <DetailGrid lines={lines} />;
}

function PhotoDetail({
  file,
  models,
}: {
  file: LibraryFile;
  models?: EvidencePreferences;
}) {
  const ocr = file.imageOcr ?? file.sourceStatus;
  const lines: Line[] = [
    {
      label: 'Text in photo',
      value:
        ocr === 'pending'
          ? 'Reading now'
          : ocr === 'ready'
            ? 'Read'
            : ocr === 'partial'
              ? 'Partly read'
              : ocr === 'no-text'
                ? file.imageOcr
                  ? 'No text found'
                  : 'Preparing'
                : ocr === 'failed'
                  ? 'Could not be read'
                  : 'Not read for this type of file',
      note: file.imageOcr ? 'Saved text from a previous import' : undefined,
    },
    {
      label: 'Description',
      value: file.passageCount ? 'Described' : 'Waiting for case preparation',
      note: modelLabel(models?.visualModel),
    },
  ];
  return <DetailGrid lines={lines} />;
}

/**
 * Everything Ordin is doing with one file: the stage, how much is done and
 * left, which model is used and how long the rest should take.
 */
export function FileProcessingDetail({
  file,
  matter,
  models,
  onMore,
}: {
  file: LibraryFile;
  matter?: MatterPreparationStatus;
  models?: EvidencePreferences;
  onMore?: () => void;
}) {
  const kind = fileKind(file.name);
  return (
    <section
      className="ordin-processing-detail"
      aria-label={'Processing details for ' + file.name}
    >
      {recordingKind(file.name) ? (
        <RecordingDetail file={file} matter={matter} models={models} />
      ) : file.pdfCoverage ? (
        <PdfDetail
          coverage={file.pdfCoverage}
          reading={readingNow(file, matter)}
        />
      ) : kind === 'Image' ? (
        <PhotoDetail file={file} models={models} />
      ) : (
        <DetailGrid
          lines={[
            {
              label: 'Text',
              value: file.textIndexed
                ? 'Searchable'
                : file.sourceStatus === 'ready'
                  ? 'Read'
                  : 'Kept for reference',
              note: file.imageOcr
                ? 'Saved text from a previous import'
                : undefined,
            },
          ]}
        />
      )}
      {onMore && (
        <button
          type="button"
          className="o-btn ordin-processing-more"
          data-size="sm"
          data-variant="ghost"
          onClick={onMore}
        >
          All file details
        </button>
      )}
    </section>
  );
}
