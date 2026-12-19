import type { DiscoveryFile } from './ordin-discovery';
import type { ModelResult } from './ordin-models';
export const recordingPreviewSeconds = 45;
export const recordingCoverageLocator = 'Recording index coverage';
export const recordingInspectionErrorLocator = 'Recording inspection error';
const compatibilityAudio =
  /\.(aac|aiff|aif|aifc|wma|w64|sph|sphere|nist|opus|oga|mka)$/i;
const compatibilityVideo =
  /\.(avi|mkv|wmv|3gp|3g2|ts|mts|m2ts|mpg|mpeg|vob|asf|mxf|flv|dav)$/i;
export function recordingKind(name: string) {
  if (/\.(mp3|wav|flac|m4a|ogg)$/i.test(name) || compatibilityAudio.test(name))
    return 'audio';
  if (/\.(mp4|mov|webm|m4v)$/i.test(name) || compatibilityVideo.test(name))
    return 'video';
  return undefined;
}
export function requiresRecordingPreview(name: string) {
  return compatibilityAudio.test(name) || compatibilityVideo.test(name);
}
export function isRecordingName(name: string) {
  return recordingKind(name) !== undefined;
}
export type RecordingSceneScan = {
  status: 'complete' | 'limited' | 'unavailable';
  threshold: number;
  detected: number;
  included: number;
  /** Legacy plans retain the original sampling limits on resume. */
  cap?: number;
  regional?: number;
  reason?: string;
};
export type RecordingTrack = {
  index: number;
  start: number;
  end: number;
  kind: 'audio' | 'video';
  channels?: number;
  codec?: string;
  language?: string;
  channelLayout?: string;
  audioChunkSeconds?: number;
  timeBase?: string;
  frameSpacing?: number;
  sceneChanges?: number[];
  sceneScan?: RecordingSceneScan;
};
export type RecordingPlan = {
  duration: number;
  origin: number;
  tracks: RecordingTrack[];
  // Audio chunk length in seconds chosen when the plan was created. Older
  // plans predate this field and keep their original 60-second grid so their
  // completed indexing journals stay exactly aligned — never re-indexed.
  audioSeconds?: number;
  /** Seconds of additional context decoded after each non-final chunk. */
  audioOverlap?: number;
};
/**
 * One plain sentence on which moments of a video were looked at, for the
 * recording panel; the full sampling record stays in
 * recordingFrameSamplingText.
 */
export function recordingFrameSamplingSummary(plan: RecordingPlan) {
  const video = plan.tracks.filter(track => track.kind === 'video');
  if (!video.length) return '';
  const spacings = [...new Set(video.map(track => track.frameSpacing ?? 30))];
  const added = video.reduce(
    (total, track) => total + (track.sceneScan?.included ?? 0),
    0
  );
  return (
    (spacings.length === 1
      ? `Ordin looks at one frame every ${spacings[0]} seconds`
      : `Ordin looks at least at one frame every ${Math.max(...spacings)} seconds`) +
    (added ? ` and at ${added} scene change${added === 1 ? '' : 's'}` : '') +
    '. Moments between those frames are not described; watch the original to confirm a detail.'
  );
}
export function recordingFrameSamplingText(plan: RecordingPlan) {
  const video = plan.tracks.filter(track => track.kind === 'video');
  if (!video.length) return 'No video track was reported.';
  const spacings = new Map<number, number[]>();
  for (const track of video) {
    const spacing = track.frameSpacing ?? 30;
    spacings.set(spacing, [...(spacings.get(spacing) ?? []), track.index]);
  }
  const cadence =
    spacings.size === 1
      ? `Regular frame samples are planned every ${[...spacings.keys()][0]} seconds`
      : 'Regular frame samples are planned ' +
        [...spacings.entries()]
          .map(
            ([spacing, tracks]) =>
              `every ${spacing} seconds on track${tracks.length === 1 ? '' : 's'} ${tracks.join(', ')}`
          )
          .join('; ');
  const scanned = video.filter(track => track.sceneScan);
  const scene: string[] = [];
  if (!scanned.length) {
    scene.push(
      'No scene-change scan is recorded, so only the regular cadence is planned.'
    );
  } else {
    const unavailable = scanned.filter(
      track => track.sceneScan?.status === 'unavailable'
    );
    const limited = scanned.filter(
      track => track.sceneScan?.status === 'limited'
    );
    const detected = scanned.reduce(
      (total, track) => total + (track.sceneScan?.detected ?? 0),
      0
    );
    const included = scanned.reduce(
      (total, track) => total + (track.sceneScan?.included ?? 0),
      0
    );
    const threshold = scanned[0]?.sceneScan?.threshold ?? 5;
    const cap = scanned[0]?.sceneScan?.cap ?? 240;
    if (included)
      scene.push(
        `A local scene-change scan at score threshold ${threshold} adds ${included} exact scene-change frame sample${included === 1 ? '' : 's'}.`
      );
    else if (!unavailable.length)
      scene.push(
        `The local scene-change scan at score threshold ${threshold} found no scene changes to add.`
      );
    if (limited.length)
      scene.push(
        `The scan detected ${detected} changes but only ${included} are separate samples because of the ${cap}-per-track cap; remaining detected changes rely on regular sampling.`
      );
    if (unavailable.length)
      scene.push(
        `Scene-change scanning was unavailable on track${unavailable.length === 1 ? '' : 's'} ${unavailable
          .map(track => track.index)
          .join(', ')}; only regular samples are planned there.`
      );
  }
  if (scanned.some(track => track.sceneScan?.regional !== undefined)) {
    scene.push(
      'Local changes are sampled at the start and end of activity and every second during sustained changes.'
    );
  }
  const bound = video.some(t => t.frameSpacing === undefined)
    ? ' (saved legacy cadence)'
    : '';
  return `${cadence}${bound}. ${scene.join(' ')} No coverage is claimed between samples.`;
}

export type RecordingOutcome = 'speech' | 'silence' | 'no-speech' | 'frame';
export type RecordingIssue = {
  mode: 'audio' | 'frame';
  start: number;
  seconds: number;
  stream: number;
  reason: string;
};
export type RecordingCheck = {
  mode: 'audio' | 'frame';
  start: number;
  stream: number;
  seconds: number;
  result: RecordingOutcome | 'pending' | 'failed' | 'uncertain';
  reason?: string;
};
export type RecordingState = {
  /** Only populated on demand in the coverage inspector. */
  checks?: RecordingCheck[];

  plan: RecordingPlan;
  done: number;
  total: number;
  audioDone: number;
  visualDone: number;
  audioTotal: number;
  visualTotal: number;
  speech: number;
  silence: number;
  noSpeech: number;
  issues: number;
  uncertain?: number;
  pending: number;
  firstIssue?: RecordingIssue;
  running: boolean;
  file?: DiscoveryFile;
};
// Checks that still need a provider result. An issue on a check whose result
// was saved is a note about the source, such as audio the file itself cannot
// decode; asking again gives the same answer, so it is not unfinished work.
export function unfinishedChecks(
  state: Pick<RecordingState, 'done' | 'total'>
) {
  return Math.max(0, state.total - state.done);
}
export function failedChecks(
  state: Pick<RecordingState, 'done' | 'total' | 'pending'>
) {
  return Math.max(0, state.total - state.done - state.pending);
}
export function sourceNotes(
  state: Pick<RecordingState, 'done' | 'total' | 'pending' | 'issues'>
) {
  return Math.max(0, state.issues - failedChecks(state));
}
export type RecordingIndexMode = 'evidence' | 'retry-uncertain';
export type RecordingClipRequest = {
  projectId: string;
  fileId: string;
  start: number;
  end: number;
  track?: number;
  contextSeconds?: number;
  enhanceAudio?: boolean;
};
export type RecordingClipResult = {
  path: string;
  referencePath: string;
  sha256: string;
};
export type RecordingCaseMemoryEvent = {
  kind:
    | 'extraction'
    | 'discrepancy'
    | 'timeline'
    | 'issue'
    | 'finding'
    | 'authority';
  summary: string;
  source: string;
  recordedAt: number;
  fileId?: string;
  locator?: string;
  issue?: string;
  url?: string;
};
/** A case or statute legal research found, kept in the matter's memory. */
export type RecordingCaseAuthority = {
  summary: string;
  source: string;
  url: string;
  issue: string;
};
/** A cited fact a chat answer found, kept in the matter's case memory. */
export type RecordingCaseFinding = {
  summary: string;
  source: string;
  fileId: string;
  locator: string;
};
export type RecordingCaseMemory = {
  version: 1;
  people: { name: string; role?: string; source: string }[];
  events: RecordingCaseMemoryEvent[];
  weakSegments: {
    fileId: string;
    fileName: string;
    start: number;
    end: number;
    reason: string;
    recordedAt: number;
  }[];
  updatedAt: number;
};

export type MatterPreparationStatus = {
  projectId: string;
  state: 'idle' | 'queued' | 'running' | 'finished' | 'needs-setup' | 'paused';
  recordings: number;
  finishedRecordings: number;
  checksDone: number;
  checksTotal: number;
  /** While recordings are first checked on this computer: how many are done. */
  recordingsChecked?: number;
  /** Photos and PDF pages in the matter and how many have a saved AI result. */
  photos?: number;
  photosDone?: number;
  /** Remaining time and estimated incremental dollars, absent without enough data. */
  etaSeconds?: { min: number; max: number };
  estimatedCostUsd?: number;
  /** The active phase. Pictures can run while recordings are prepared. */
  phase?: 'recordings' | 'photos';
  /** Only the files and PDF pages currently held by a worker in this case. */
  activeReadings?: { fileId: string; page?: number }[];
  currentFileId?: string;
  currentName?: string;
  /** While queued: the matter being prepared first (its project id). */
  waitingFor?: string;
  interrupted?: boolean;
  gaps: { fileId: string; name: string; gap: string; interrupted?: boolean }[];
  setupHint?: string;
  startedAt?: number;
  updatedAt: number;
};
export type SoundAlignment = {
  start: number;
  end: number;
  anchorA: number;
  anchorB: number;
  driftSecondsPerHour: number;
  matches: number;
  maxResidual: number;
};
export interface RecordingBridge {
  matchSounds?(
    projectId: string,
    fileId: string,
    peerId: string,
    requestId: string
  ): Promise<ModelResult<SoundAlignment | null>>;
  stopMatching?(requestId: string): Promise<void>;
  /** Prepare every recording in the matter in the background. */
  matterStart?(
    projectId: string,
    retry?: 'interrupted'
  ): Promise<ModelResult<MatterPreparationStatus>>;
  matterStatus?(
    projectId: string
  ): Promise<ModelResult<MatterPreparationStatus>>;
  matterStop?(projectId: string): Promise<ModelResult<boolean>>;
  /** Prepare this matter before the one that is running. */
  matterFirst?(
    projectId: string
  ): Promise<ModelResult<MatterPreparationStatus>>;
  onMatterProgress?(
    listener: (status: MatterPreparationStatus) => void
  ): () => void;
  exportClip?(
    request: RecordingClipRequest
  ): Promise<ModelResult<RecordingClipResult>>;
  playback?(
    projectId: string,
    fileId: string
  ): Promise<ModelResult<RecordingPlan>>;
  caseMemory?(projectId: string): Promise<ModelResult<RecordingCaseMemory>>;
  remember?(
    projectId: string,
    findings: RecordingCaseFinding[]
  ): Promise<ModelResult<number>>;
  rememberResearch?(
    projectId: string,
    authorities: RecordingCaseAuthority[]
  ): Promise<ModelResult<number>>;
  openPreview?(request: RecordingPreviewRequest): Promise<ModelResult<string>>;
  closePreview?(lease: string): Promise<void>;
  readPreview?(lease: string): Promise<
    ModelResult<{
      bytes: number[];
      mime: string;
      sample?: { at: number; seek: number; src: string };
    }>
  >;
  state(
    projectId: string,
    fileId: string,
    detail?: 'checks'
  ): Promise<ModelResult<RecordingState | null>>;
  inspect(
    projectId: string,
    fileId: string
  ): Promise<ModelResult<RecordingState>>;
  start(
    projectId: string,
    fileId: string,
    mode?: RecordingIndexMode
  ): Promise<ModelResult<RecordingState>>;
  stop(projectId: string, fileId: string): Promise<ModelResult<boolean>>;
}
export type RecordingPreviewRequest = {
  warm?: boolean;
  projectId: string;
  fileId: string;
  start: number;
  end?: number;
  frame?: boolean;
  /** Match an indexed timestamp strictly. A bookmark may fall between frames. */
  sampled?: boolean;
  audioOnly?: boolean;
  track?: number;
  seconds?: number;
};
declare global {
  interface Window {
    ordinRecordings?: RecordingBridge;
  }
}

// Standalone tools never accept a case id, renderer-supplied disk path or
// output path. Only the visible queue metadata crosses the bridge.
export type RecordingTool = 'audio' | 'video';
export type ToolJob = {
  needsSelection?: boolean;
  id: string;
  name: string;
  kind: RecordingTool;
  state: 'queued' | 'running' | 'paused' | 'failed' | 'ready';
  phase?: string;
  done?: number;
  total?: number;
  uncertain?: boolean;
};
export type ToolAction =
  | 'pause'
  | 'resume'
  | 'retry-uncertain'
  | 'remove'
  | 'save';
export interface RecordingToolsBridge {
  recovered(): Promise<boolean>;
  list(refresh?: boolean): Promise<ToolJob[]>;
  saveMany(
    ids: string[]
  ): Promise<{ saved: number; failed: number } | undefined>;
  choose(kind: RecordingTool): Promise<void>;
  add(kind: RecordingTool, files: File[]): Promise<void>;
  action(id: string, action: ToolAction): Promise<void>;
}
declare global {
  interface Window {
    ordinTools?: RecordingToolsBridge;
  }
}
