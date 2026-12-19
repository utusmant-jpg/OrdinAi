import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';

import {
  type RecordingPlan,
  type RecordingTrack,
} from '../../shared/ordin-recordings';
import { mediaTool } from '../media-tool';
import { ModelError } from '../models/provider';
export const audioSeconds = 240,
  legacyAudioSeconds = 60,
  legacyFrameSpacing = 30,
  denseFrameSpacing = 5,
  sceneChangeThreshold = 5;
// Only self-contained recording containers, never playlist or concat demuxers.
export const recordingInput = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'aac,aiff,asf,avi,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,nistsphere,ogg,w64,wav,mpegts,mpeg,mxf,flv,dhav',
];

export function timecode(value: number) {
  const ms = Math.round(Math.abs(value) * 1000);
  const s = Math.floor(ms / 1000);
  const clock = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(n => String(n).padStart(2, '0'))
    .join(':');
  return (
    (value < 0 ? '-' : '') +
    clock +
    (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
  );
}
// Frames can begin between milliseconds. Keep the decoder's microsecond
// clock in the durable locator, including through a carry to the next second.
export function frameTimecode(value: number) {
  const us = Math.round(value * 1_000_000);
  if (us % 1000 === 0) return timecode(us / 1_000_000);
  return (
    timecode(Math.floor(us / 1_000_000)) +
    '.' +
    String(us % 1_000_000).padStart(6, '0')
  );
}
const exec = promisify(execFile);
export class RecordingDecodeError extends ModelError {}
type Stream = {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  duration?: string;
  start_time?: string;
  channels?: number;
  channel_layout?: string;
  tags?: { language?: string };
  time_base?: string;
  disposition?: { attached_pic?: number };
};
type Probe = {
  format?: { duration?: string; start_time?: string; format_name?: string };
  streams?: Stream[];
};
export function planRecording(probe: Probe): RecordingPlan {
  const streams = Array.isArray(probe.streams)
    ? probe.streams.filter(
        (s): s is Stream & { index: number } =>
          s != null &&
          typeof s.index === 'number' &&
          Number.isSafeInteger(s.index) &&
          s.index >= 0
      )
    : [];
  const media = streams.filter(
    s =>
      s.codec_type === 'audio' ||
      (s.codec_type === 'video' && !s.disposition?.attached_pic)
  );
  if (
    media.length &&
    media.every(s => !s.codec_name || s.codec_name === 'unknown')
  )
    throw new ModelError(
      'This recording’s encoding may be unsupported by the installed FFmpeg. No track had an identifiable encoding for indexing.'
    );
  if (new Set(media.map(s => s.index)).size !== media.length)
    throw new ModelError(
      'Duplicate media track numbers. Verify this export before processing.'
    );
  const origin = finite(probe.format?.start_time) ?? 0;
  const formatDuration = finite(probe.format?.duration);
  const hasSegmentTimeline = probe.format?.format_name
    ?.split(',')
    .some(name => name === 'matroska' || name === 'webm');
  const formatEnd =
    hasSegmentTimeline &&
    origin > 0 &&
    formatDuration &&
    formatDuration > origin
      ? formatDuration - origin
      : formatDuration;
  const timed = media.map(s => {
    const start = Math.max(0, (finite(s.start_time) ?? origin) - origin);
    const duration = finite(s.duration);
    return {
      stream: s,
      start,
      end: duration && duration > 0 ? start + duration : undefined,
    };
  });
  // Prefer track lengths. Matroska's segment timeline starts at zero even
  // when the first packet has a positive timestamp and tracks omit durations.
  let duration = timed.every(t => t.end !== undefined) ? 0 : (formatEnd ?? 0);
  for (const t of timed) duration = Math.max(duration, t.end ?? 0);
  // Keep endpoint comparisons at ffprobe's microsecond precision.
  duration = Number(duration.toFixed(6));
  if (
    !Number.isSafeInteger(Math.ceil(duration)) ||
    duration <= 0 ||
    !media.length
  )
    throw new ModelError(
      'This recording has no readable duration or playable tracks.'
    );
  // Reject implausible headers before allocating per-interval arrays or
  // launching a decoder per stream. The original remains linked.
  if (media.length > 64 || duration > 31 * 24 * 3600)
    throw new ModelError(
      'This recording exceeds the supported 64 tracks or 31 days per file. Check its duration or use a shorter export.'
    );
  const tracks: RecordingTrack[] = timed.map(({ stream, start, end }) => ({
    index: stream.index,
    kind: stream.codec_type === 'audio' ? 'audio' : 'video',
    start,
    end: Math.max(start, end ?? duration),
    ...(stream.channels ? { channels: stream.channels } : {}),
    ...(stream.codec_name ? { codec: stream.codec_name } : {}),
    ...(stream.channel_layout ? { channelLayout: stream.channel_layout } : {}),
    ...(/^[a-z]{2,3}$/i.test(stream.tags?.language ?? '')
      ? { language: stream.tags?.language }
      : {}),
    // Leave room for boundary context inside a 25 MB PCM upload.
    ...(stream.codec_type === 'audio' &&
    stream.channels &&
    stream.channels > 3 &&
    stream.channels <= 8
      ? {
          audioChunkSeconds:
            Math.floor((22 * 1024 * 1024) / (32000 * stream.channels)) - 2,
        }
      : {}),
    ...(stream.time_base ? { timeBase: stream.time_base } : {}),
  }));
  return { duration, origin, tracks, audioSeconds, audioOverlap: 1.5 };
}
function finite(value?: string) {
  const number = Number(value);
  return value && Number.isFinite(number) ? number : undefined;
}
type PacketSpan = { first: number; last: number; end: number };
const packetCache = new Map<string, Map<number, PacketSpan>>();

// A variable-bitrate ADTS header can omit most of the recording. Matroska
// can report the container's absolute end as the length of every track.
// Walk packet headers without decoding pictures or accumulating a packet list.
async function packetSpans(filename: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const file = await stat(filename, { bigint: true });
  const key = JSON.stringify([
    filename,
    String(file.dev),
    String(file.ino),
    String(file.size),
    String(file.mtimeNs),
    String(file.ctimeNs),
  ]);
  const prior = packetCache.get(key);
  if (prior) return prior;
  const spans = new Map<number, PacketSpan>();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      mediaTool('ffprobe'),
      [
        '-v',
        'error',
        ...recordingInput,
        '-show_packets',
        '-show_entries',
        'packet=stream_index,pts_time,duration_time',
        '-of',
        'csv=p=0',
        filename,
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        signal,
        timeout: 120000,
      }
    );
    let rest = '';
    const consume = (line: string) => {
      const row = /^(\d+),(-?\d+(?:\.\d+)?),(N\/A|\d+(?:\.\d+)?)(?:,|$)/.exec(
        line.trim()
      );
      if (!row) return;
      const index = Number(row[1]),
        at = Number(row[2]),
        length = Number(row[3]) || 0;
      const span = spans.get(index) ?? { first: at, last: at, end: at };
      span.first = Math.min(at, span.first);
      span.last = Math.max(at, span.last);
      span.end = Math.max(span.end, at + length);
      spans.set(index, span);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data: string) => {
      const lines = (rest + data).split('\n');
      rest = lines.pop() ?? '';
      if (rest.length > 16384) {
        child.kill();
        return;
      }
      for (const line of lines) consume(line);
    });
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0)
        reject(
          new ModelError(
            'Could not verify packet timing. Check this recording for damage before preparing it.'
          )
        );
      else {
        consume(rest);
        resolve();
      }
    });
  });
  signal?.throwIfAborted();
  if (packetCache.size >= 24) {
    const oldest = packetCache.keys().next();
    if (!oldest.done) packetCache.delete(oldest.value);
  }
  packetCache.set(key, spans);
  return spans;
}
async function usePacketTiming(
  probe: Probe,
  filename: string,
  signal?: AbortSignal
) {
  const formats = probe.format?.format_name?.split(',') ?? [];
  const media =
    probe.streams?.filter(
      s =>
        s.codec_type === 'audio' ||
        (s.codec_type === 'video' && !s.disposition?.attached_pic)
    ) ?? [];
  if (
    !formats.includes('aac') &&
    !(formats.includes('matroska') && media.length > 1)
  )
    return;
  const spans = await packetSpans(filename, signal);
  for (const stream of media) {
    const span =
      stream.index === undefined ? undefined : spans.get(stream.index);
    if (!span || span.end <= span.last) continue;
    stream.start_time = span.first.toFixed(6);
    stream.duration = (span.end - span.first).toFixed(6);
  }
}

export async function probeRecording(filename: string, signal?: AbortSignal) {
  try {
    mediaTool('ffmpeg');
    const { stdout } = await exec(
      mediaTool('ffprobe'),
      [
        '-v',
        'error',
        ...recordingInput,
        '-show_entries',
        'format=duration,start_time,format_name:stream=index,codec_type,codec_name,start_time,duration,channels,channel_layout,time_base:stream_tags=language:stream_disposition=attached_pic',
        '-of',
        'json',
        filename,
      ],
      { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 30000, signal }
    );
    const probe: Probe = JSON.parse(stdout);
    await usePacketTiming(probe, filename, signal);
    return planRecording(probe);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ModelError) throw error;
    throw new ModelError(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'Install FFmpeg with ffprobe to index a recording.'
        : 'Could not inspect this recording. Its encoding may be unsupported by the installed FFmpeg, or the file may be damaged.'
    );
  }
}
export type RecordingStep = {
  mode: 'audio' | 'frame';
  start: number;
  seconds: number;
  stream: number;
  channels?: number;
  contextAfter?: number;
  frameKind?: 'regular' | 'scene-change';
};
export function plannedFrameSpacing(_track: RecordingTrack) {
  return denseFrameSpacing;
}
function effectiveFrameSpacing(track: RecordingTrack) {
  const spacing = track.frameSpacing;
  return Number.isFinite(spacing) &&
    spacing !== undefined &&
    spacing >= 1 &&
    spacing <= 3600
    ? spacing
    : legacyFrameSpacing;
}
function validSceneChanges(track: RecordingTrack) {
  if (!Array.isArray(track.sceneChanges)) return [];
  const seen = new Set<number>();
  return track.sceneChanges
    .filter(
      at => Number.isFinite(at) && at >= track.start && at < track.end - 0.001
    )
    .map(at => Number(at.toFixed(6)))
    .sort((a, b) => a - b)
    .filter(at => {
      if (seen.has(at)) return false;
      seen.add(at);
      return true;
    });
}
function audioTrackSteps(
  track: RecordingTrack,
  chunkSeconds: number
): RecordingStep[] {
  chunkSeconds = Math.min(
    track.audioChunkSeconds ?? chunkSeconds,
    chunkSeconds
  );
  if (!Number.isFinite(chunkSeconds) || chunkSeconds < 1)
    throw new ModelError('Invalid saved audio plan.');
  const count = Math.ceil((track.end - track.start) / chunkSeconds);
  const total =
    count > 0 && track.start + (count - 1) * chunkSeconds >= track.end
      ? count - 1
      : count;
  return Array.from({ length: Math.max(0, total) }, (_, index) => {
    const start = track.start + index * chunkSeconds;
    return {
      mode: 'audio',
      start,
      seconds: Math.min(chunkSeconds, track.end - start),
      stream: track.index,
      ...(track.channels ? { channels: track.channels } : {}),
    };
  });
}
function frameTrackSteps(track: RecordingTrack): RecordingStep[] {
  const spacing = effectiveFrameSpacing(track);
  const count = Math.ceil((track.end - track.start) / spacing);
  const total =
    count > 0 && track.start + (count - 1) * spacing >= track.end
      ? count - 1
      : count;
  const regular: RecordingStep[] = Array.from(
    { length: Math.max(0, total) },
    (_, index) => {
      const start = track.start + index * spacing;
      return {
        mode: 'frame' as const,
        start,
        seconds: Math.min(60, spacing, track.end - start),
        stream: track.index,
      };
    }
  );

  // Drop only scene changes that identify essentially the same frame as a
  // regular sample. A wider tolerance would skip distinct frames at scene
  // boundaries — exactly where the visible content changes.
  const scene = validSceneChanges(track)
    .filter(at => {
      const adjacent = regular[Math.round((at - track.start) / spacing)];
      return !adjacent || Math.abs(adjacent.start - at) > 0.001;
    })
    .map(at => ({
      mode: 'frame' as const,
      frameKind: 'scene-change' as const,
      start: at,
      seconds: Math.max(0.001, Math.min(1, track.end - at)),
      stream: track.index,
    }));
  return [...regular, ...scene].sort(
    (a, b) => a.start - b.start || (a.frameKind ? 1 : 0) - (b.frameKind ? 1 : 0)
  );
}
function trackSteps(track: RecordingTrack, chunkSeconds: number) {
  return track.kind === 'audio'
    ? audioTrackSteps(track, chunkSeconds)
    : frameTrackSteps(track);
}
export function stepCount(track: RecordingTrack, chunkSeconds = audioSeconds) {
  return trackSteps(track, chunkSeconds).length;
}
export function* recordingSteps(plan: RecordingPlan) {
  const chunkSeconds = plan.audioSeconds ?? legacyAudioSeconds;
  const steps = plan.tracks
    .flatMap(track =>
      trackSteps(track, chunkSeconds).map(step => {
        if (step.mode === 'audio' && plan.audioOverlap) {
          const extra = Math.min(
            plan.audioOverlap,
            track.end - (step.start + step.seconds)
          );
          if (extra > 0.001) step.contextAfter = extra;
        }
        return step;
      })
    )
    .sort(
      (a, b) =>
        a.start - b.start ||
        a.stream - b.stream ||
        (a.mode === b.mode ? 0 : a.mode === 'audio' ? -1 : 1) ||
        (a.frameKind ? 1 : 0) - (b.frameKind ? 1 : 0)
    );
  yield* steps;
}
async function scanSceneChanges(
  filename: string,
  track: RecordingTrack,
  signal?: AbortSignal
) {
  // Detect full cuts and small local changes in one sequential decode.
  // The second branch measures the brightest changed tile on a mostly
  // stable frame. Only candidate timestamps cross the process boundary.
  const filter = [
    'scale=160:96',
    'format=yuv420p',
    'scdet=threshold=' + sceneChangeThreshold,
    'metadata=mode=print:key=lavfi.scd.time:file=-:direct=1',
    'tblend=all_mode=difference',
    'scale=20:12:flags=area',
    'signalstats',
    'metadata=mode=select:key=lavfi.signalstats.YAVG:value=8:function=less',
    'metadata=mode=select:key=lavfi.signalstats.YMAX:value=48:function=greater',
    'metadata=mode=print:key=lavfi.signalstats.YMAX:file=-:direct=1',
  ].join(',');
  const cuts = new Set<number>();
  const local = new Set<number>();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      mediaTool('ffmpeg'),
      [
        '-nostdin',
        '-hide_banner',
        '-v',
        'error',
        '-nostats',
        '-xerror',
        ...recordingInput,
        '-threads',
        '2',
        '-filter_threads',
        '1',
        '-i',
        filename,
        '-map',
        '0:' + track.index,
        '-an',
        '-vf',
        filter,
        '-f',
        'null',
        '-',
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        signal,
        timeout: Math.min(
          2_000_000_000,
          120000 + Math.ceil(track.end - track.start) * 1000
        ),
      }
    );
    let tail = '';
    let at = NaN;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (tail + chunk).split(/\r?\n/);
      tail = lines.pop() ?? '';
      if (tail.length > 4096) child.kill();
      for (const line of lines) {
        if (line.startsWith('frame:')) {
          const ticks = /\bpts:\s*(-?\d+)/.exec(line);
          const base = /^(\d+)\/(\d+)$/.exec(track.timeBase ?? '');
          at =
            ticks && base
              ? (Number(ticks[1]) * Number(base[1])) / Number(base[2])
              : Number(line.split('pts_time:')[1]);
        } else if (Number.isFinite(at)) {
          if (line.startsWith('lavfi.scd.time=')) cuts.add(at);
          if (line.startsWith('lavfi.signalstats.YMAX=')) local.add(at);
        }
      }
    });
    child.once('error', reject);
    child.once('close', code =>
      code === 0 ? resolve() : reject(new Error('Scene scan incomplete'))
    );
  });
  // Keep both sides of a flash. For sustained activity, take a context
  // sample each second plus the last change, avoiding a request per frame.
  let last = -Infinity,
    included = -Infinity;
  const regional: number[] = [];
  for (const at of local) {
    if (at - last > 0.35) {
      if (last > included) regional.push(last);
      included = -Infinity;
    }
    if (at - included >= 1) {
      regional.push(at);
      included = at;
    }
    last = at;
  }
  if (last > included) regional.push(last);
  return { times: [...cuts, ...regional], regional: regional.length };
}

export async function denseRecordingPlan(
  filename: string,
  plan: RecordingPlan,
  signal?: AbortSignal
): Promise<RecordingPlan> {
  const inspect = async (track: RecordingTrack): Promise<RecordingTrack> => {
    if (track.kind !== 'video') return track;
    const planned = {
      ...track,
      frameSpacing: plannedFrameSpacing(track),
    };
    try {
      const scan = await scanSceneChanges(filename, track, signal);
      const all = validSceneChanges({ ...planned, sceneChanges: scan.times });
      const detected = all.filter(at => {
        const regular =
          track.start +
          Math.round((at - track.start) / planned.frameSpacing) *
            planned.frameSpacing;
        return regular >= track.end || Math.abs(at - regular) > 0.001;
      });
      return {
        ...planned,
        sceneChanges: detected,
        sceneScan: {
          status: 'complete' as const,
          threshold: sceneChangeThreshold,
          detected: all.length,
          included: detected.length,
          regional: scan.regional,
        },
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return {
        ...planned,
        sceneChanges: [],
        sceneScan: {
          status: 'unavailable' as const,
          threshold: sceneChangeThreshold,
          detected: 0,
          included: 0,
          reason:
            'Scene-change scan unavailable; only the regular frame cadence is planned.',
        },
      };
    }
  };
  // The outer queue already inspects several recordings in parallel. Keep
  // each multi-camera recording to one scene decoder at a time.
  const tracks: RecordingTrack[] = [];
  for (const track of plan.tracks) {
    signal?.throwIfAborted();
    tracks.push(await inspect(track));
  }
  return { ...plan, tracks };
}
