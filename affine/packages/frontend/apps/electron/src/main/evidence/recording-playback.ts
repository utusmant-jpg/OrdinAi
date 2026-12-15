import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  recordingKind,
  recordingPreviewSeconds,
} from '../../shared/ordin-recordings';
import { mediaTool, previewCodec, webmVideo } from '../media-tool';
import { probeRecording, recordingInput } from './recording-plan';

const exec = promisify(execFile);

// Recover a sampled frame from the clock printed by the index. Older indexes
// rounded to milliseconds, including when a cut was just *after* that clock.
// Decode in the indexer's zero-based time domain. Observe two timestamps but
// send only the first picture to the PNG encoder, even for variable-rate video.
export async function originalFrame(
  filename: string,
  start: number,
  duration: number,
  track: number,
  signal: AbortSignal,
  sampled: boolean,
  transform = "scale=w='min(1600,iw)':h=-2"
) {
  const us = Math.round(start * 1_000_000);
  const scale = us % 1000 === 0 ? 1000 : 1_000_000;
  const requested = Math.round(start * scale);
  const directory = await mkdtemp(path.join(tmpdir(), 'ordin-frame-'));
  const output = path.join(directory, 'frame.png');
  try {
    const { stderr } = await exec(
      mediaTool('ffmpeg'),
      [
        '-nostdin',
        '-hide_banner',
        '-xerror',
        '-v',
        'info',
        '-nostats',
        ...recordingInput,
        '-threads',
        '2',
        '-copyts',
        '-start_at_zero',
        '-ss',
        Math.max(0, start - 2).toFixed(6),
        '-t',
        '4',
        '-i',
        filename,
        '-map',
        '0:' + track,
        '-vf',
        "select='gte(pts*TB*" +
          scale +
          ',' +
          (requested - 0.5) +
          ")',trim=end_frame=2,showinfo,select='eq(n,0)'," +
          transform,
        '-fps_mode',
        'passthrough',
        '-c:v',
        'png',
        output,
      ],
      { windowsHide: true, signal, timeout: 20000, maxBuffer: 1024 * 1024 }
    );
    const base = /\bconfig in time_base:\s*(\d+)\/(\d+)/.exec(stderr);
    const seconds = (pts: string) =>
      (Number(pts) * Number(base?.[1])) / Number(base?.[2]);
    const frames = Array.from(
      stderr.matchAll(/\bn:\s*\d+\s+pts:\s*(-?\d+)\b[^\r\n]*/g)
    );
    const at = seconds(frames[0]?.[1]);
    const next = seconds(frames[1]?.[1]);
    const ticks = /\bduration:\s*(\d+)/.exec(frames[0]?.[0] ?? '');
    const span = ticks ? seconds(ticks[1]) : 0;
    const matches = Math.round(at * scale) === requested;
    if (
      !Number.isFinite(at) ||
      at < 0 ||
      at >= start + Math.min(duration, 1) ||
      (sampled && !matches) ||
      Math.round(next * scale) === requested
    )
      throw new Error('The sampled frame could not be identified uniquely.');
    const end = Math.min(
      next > at ? next : Infinity,
      span > 0 ? at + span : Infinity
    );
    const seek = Number.isFinite(end) ? at + (end - at) / 2 : at;
    const { size } = await stat(output);
    if (!size || size > 8 * 1024 * 1024)
      throw new Error('The frame could not be decoded.');
    return {
      bytes: new Uint8Array(await readFile(output)),
      mime: 'image/png',
      frame: { at, seek },
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function recordingPreview(
  filename: string,
  originalName: string,
  start: number,
  signal: AbortSignal,
  stream?: number,
  seconds?: number,
  end?: number,
  frame = false,
  audioOnly = false,
  sampled = false
) {
  const kind = recordingKind(originalName);
  if (
    !kind ||
    !Number.isFinite(start) ||
    start < 0 ||
    (stream !== undefined && (!Number.isSafeInteger(stream) || stream < 0)) ||
    (seconds !== undefined &&
      (!Number.isFinite(seconds) ||
        seconds <= 0 ||
        seconds > recordingPreviewSeconds))
  )
    throw new Error('Invalid recording preview.');
  const plan = await probeRecording(filename, signal);
  if (start >= plan.duration && !(frame && start < plan.duration + 0.0005))
    throw new Error('The preview starts after the recording.');
  if (end !== undefined && (!Number.isFinite(end) || end <= start))
    throw new Error('The presentation interval is invalid.');
  if (end !== undefined && end > plan.duration + 0.001)
    throw new Error('The presentation interval ends after the recording.');
  const duration =
    end === undefined ? (seconds ?? recordingPreviewSeconds) : end - start;
  if (duration <= 0 || duration > recordingPreviewSeconds)
    throw new Error('The presentation interval is too long.');
  const minimumAudio = Math.min(duration, plan.duration - start);
  const sourceStart = start + plan.origin;
  const sourceEnd = sourceStart + duration;
  const sourceTime = (value: number) => value.toFixed(9).replace(/\.?0+$/, '');
  const sourceStartText = sourceTime(sourceStart);
  const sourceEndText = sourceTime(sourceEnd);
  const exactTick = (seconds: number, timeBase?: string) => {
    const match = /^(\d+)\/(\d+)$/.exec(timeBase ?? '');
    if (!match) return undefined;
    const microseconds = BigInt(Math.round(seconds * 1_000_000));
    const timeBaseNumerator = BigInt(match[1]);
    const timeBaseDenominator = BigInt(match[2]);
    const divisor = 1_000_000n * timeBaseNumerator;
    const dividend = microseconds * timeBaseDenominator;
    return ((dividend + divisor - 1n) / divisor).toString();
  };
  const chosen =
    stream === undefined
      ? undefined
      : plan.tracks.find(t => t.index === stream);
  if (
    (stream !== undefined && !chosen) ||
    (frame && chosen?.kind === 'audio') ||
    (audioOnly && chosen?.kind === 'video')
  )
    throw new Error('Recording track unavailable for the requested preview.');
  const from = (kind: 'audio' | 'video') =>
    chosen?.kind === kind ? chosen : plan.tracks.find(t => t.kind === kind);
  const a = from('audio'),
    v = audioOnly ? undefined : from('video');
  if (!a && !v) throw new Error('No playable tracks.');
  if (frame) {
    if (!v) throw new Error('No video frame is available at this citation.');
    return originalFrame(filename, start, duration, v.index, signal, sampled);
  }
  const videoStartTick = v ? exactTick(sourceStart, v.timeBase) : undefined;
  const videoEndTick = v ? exactTick(sourceEnd, v.timeBase) : undefined;
  // A no-op setpts discards frame durations on FFmpeg 7. For a shifted
  // clip round once in the original stream time base before encoding.
  const rebase =
    sourceStart === 0 ? '' : `,setpts=round(PTS-${sourceStartText}/TB)`;
  const videoBounds =
    videoStartTick && videoEndTick
      ? `gte(pts\\,${videoStartTick})*lt(pts\\,${videoEndTick})`
      : `gte(pts\\,${sourceStartText}/TB)*lt(pts\\,${sourceEndText}/TB)`;
  // Check for decoded samples before padding can turn missing audio into silence.
  const expectAudio =
    !v && !!a && start < a.end && a.start < start + minimumAudio;
  const directory = await mkdtemp(path.join(tmpdir(), 'ordin-preview-'));
  const output = path.join(directory, v ? 'preview.webm' : 'preview.wav');
  try {
    const { stderr, stdout } = await exec(
      mediaTool('ffmpeg'),
      [
        '-nostdin',
        '-hide_banner',
        '-xerror',
        '-v',
        expectAudio ? 'info' : 'error',
        '-nostats',
        '-progress',
        'pipe:1',
        ...recordingInput,
        '-threads',
        '2',
        '-copyts',
        '-ss',
        start.toFixed(6),
        '-t',
        String(duration + 1),
        '-i',
        filename,
        ...(v
          ? [
              '-map',
              '0:' + v.index,
              ...webmVideo(
                'preview',
                `select='${videoBounds}'${rebase},scale=w='min(640,iw)':h=-2`
              ),
            ]
          : []),
        ...(a
          ? [
              '-map',
              '0:' + a.index,
              '-af',
              `atrim=start=${sourceStartText}:end=${sourceEndText}` +
                (expectAudio ? ',ashowinfo' : '') +
                `,asetpts=(PTS*TB-${sourceStartText})/TB` +
                ',aresample=async=1:first_pts=0' +
                (v ? '' : `,apad=whole_dur=${minimumAudio}`),
              '-c:a',
              v ? 'libvorbis' : 'pcm_s16le',
              '-ac',
              '2',
              '-ar',
              '48000',
            ]
          : []),
        // Excerpts may be used in the offline audience folder. Strip
        // original titles, comments, track tags and chapter names.
        '-map_metadata',
        '-1',
        '-map_metadata:s',
        '-1',
        '-map_chapters',
        '-1',
        '-avoid_negative_ts',
        'disabled',
        '-fs',
        String(24 * 1024 * 1024),
        output,
      ],
      { windowsHide: true, signal, timeout: 45000, maxBuffer: 4 * 1024 * 1024 }
    );
    if (
      v &&
      !/^frame=\s*[1-9]\d*\s*$/m.test(stdout) &&
      (chosen?.kind === 'video' || !/^out_time_us=[1-9]\d*\s*$/m.test(stdout))
    )
      throw new Error('No frames were decoded in this preview interval.');
    if (expectAudio && !/\bnb_samples:[1-9]\d*\b/.test(stderr))
      throw new Error('No audio samples were decoded in this preview.');
    const { size } = await stat(output);
    if (!size || size > 25 * 1024 * 1024)
      throw new Error('The preview could not be decoded.');
    return {
      bytes: new Uint8Array(await readFile(output)),
      mime: v ? 'video/webm' : 'audio/wav',
      ...(v ? { codecs: previewCodec() + (a ? ', vorbis' : '') } : {}),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
