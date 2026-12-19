import { spawn } from 'node:child_process';
import { setImmediate as yieldTurn } from 'node:timers/promises';

import type { SoundAlignment } from '../../shared/ordin-recordings';
import { mediaTool } from '../media-tool';
import { ModelError } from '../models/provider';
import { probeRecording, recordingInput } from './recording-plan';

// The transient envelope has one value per 20 ms of *elapsed* time. Retain
// neither raw samples nor a persistent fingerprint. Centered correlation is
// insensitive to gain changes between microphones.
const hz = 50;
const pcmHz = 8000;
const windowSeconds = 6;
const windowSize = hz * windowSeconds;
const minSpan = 18;

export async function readSoundEnvelope(path: string, signal: AbortSignal) {
  const plan = await probeRecording(path, signal);
  const audio = plan.tracks.find(t => t.kind === 'audio');
  if (!audio)
    throw new ModelError(
      'One recording has no audio track. Choose a shared visual moment instead.'
    );
  signal.throwIfAborted();
  return new Promise<Float32Array>((resolve, reject) => {
    const proc = spawn(
      mediaTool('ffmpeg'),
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        ...recordingInput,
        '-threads',
        '2',
        '-copyts',
        '-i',
        path,
        '-map',
        '0:' + audio.index,
        '-vn',
        '-af',
        `asetpts=(PTS*TB-(${plan.origin}))/TB,aresample=${pcmHz}:async=1:first_pts=0,highpass=f=100`,
        '-ac',
        '1',
        '-f',
        's16le',
        'pipe:1',
      ],
      {
        signal,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 600000,
      }
    );
    let data = new Float32Array(8192);
    let count = 0,
      energy = 0,
      used = 0,
      carry = -1;
    const sample = (value: number) => {
      energy += value * value;
      if (++used === pcmHz / hz) {
        if (count === data.length) {
          const more = new Float32Array(data.length * 2);
          more.set(data);
          data = more;
        }
        data[count++] = Math.log(1 + Math.sqrt(energy / used) / 16);
        used = 0;
        energy = 0;
      }
    };
    proc.stdout.on('data', (chunk: Buffer) => {
      // A corrupt timestamp can make the resampler emit unbounded padding.
      if (count >= 16_000_000) {
        proc.kill();
        reject(
          new ModelError(
            'The recording timeline is too long for sound matching. Choose a shared moment manually.'
          )
        );
        return;
      }
      let i = 0;
      if (carry !== -1 && chunk.length) {
        sample(((carry | (chunk[i++] << 8)) << 16) >> 16);
        carry = -1;
      }
      for (; i + 1 < chunk.length; i += 2) sample(chunk.readInt16LE(i));
      if (i < chunk.length) carry = chunk[i];
    });
    const fail = () =>
      reject(
        new ModelError(
          signal.aborted
            ? 'Sound matching stopped.'
            : 'Could not read both soundtracks. Check the original recordings or choose a shared moment manually.'
        )
      );
    proc.once('error', fail);
    proc.stdout.once('error', fail);
    proc.once('close', code => {
      if (code !== 0 || carry !== -1 || signal.aborted || !count) return fail();
      resolve(data.subarray(0, count));
    });
  });
}

function coarse(input: Float32Array) {
  const output = new Float32Array(Math.floor(input.length / 5));
  for (let i = 0; i < output.length; i++) {
    const a = i * 5;
    output[i] =
      (input[a] + input[a + 1] + input[a + 2] + input[a + 3] + input[a + 4]) /
      5;
  }
  return output;
}

// Search the entire other recording for each independent probe. Keep a
// runner-up outside the peak's immediate neighborhood to reject loops.
function peak(
  input: Float32Array,
  at: number,
  width: number,
  other: Float32Array,
  from: number,
  to: number
) {
  const pattern = input.slice(at, at + width);
  const mean = pattern.reduce((a, b) => a + b, 0) / width;
  let norm = 0;
  for (let i = 0; i < width; i++) {
    pattern[i] -= mean;
    norm += pattern[i] * pattern[i];
  }
  if (norm < width * 0.015) return;
  const first = Math.max(0, from),
    last = Math.min(other.length - width, to);
  if (last < first) return;
  let sum = 0,
    sum2 = 0;
  for (let j = first; j < first + width; j++) {
    sum += other[j];
    sum2 += other[j] * other[j];
  }
  let best = -1,
    bestAt = first;
  const scores = new Float32Array(last - first + 1);
  for (let i = first; i <= last; i++) {
    if (i > first) {
      const out = other[i - 1],
        add = other[i + width - 1];
      sum += add - out;
      sum2 += add * add - out * out;
    }
    const variance = sum2 - (sum * sum) / width;
    if (variance < width * 0.015) continue;
    let dot = 0;
    for (let k = 0; k < width; k++) dot += pattern[k] * other[i + k];
    const score = dot / Math.sqrt(variance * norm);
    scores[i - first] = score;
    if (score > best) {
      best = score;
      bestAt = i;
    }
  }
  let next = 0;
  for (let i = 0; i < scores.length; i++)
    if (Math.abs(i + first - bestAt) > width / 6)
      next = Math.max(next, scores[i]);
  return { best, bestAt, next };
}

type Point = { a: number; b: number };
function line(points: Point[]) {
  const middle = points.reduce((s, p) => s + p.a, 0) / points.length;
  const peer = points.reduce((s, p) => s + p.b, 0) / points.length;
  let square = 0,
    covariance = 0;
  for (const { a, b } of points) {
    square += (a - middle) ** 2;
    covariance += (a - middle) * (b - peer);
  }
  const scale = covariance / square;
  if (!Number.isFinite(scale) || Math.abs(scale - 1) > 0.005) return;
  const translate = (a: number) => peer + (a - middle) * scale;
  const residual = Math.max(...points.map(p => Math.abs(translate(p.a) - p.b)));
  // Discontinuous edits cannot safely share a single clock.
  if (residual > 0.08) return;
  return { scale, translate, residual };
}

export async function estimateSounds(
  primary: Float32Array,
  peer: Float32Array,
  signal: AbortSignal
): Promise<SoundAlignment | null> {
  signal.throwIfAborted();
  const reverse = primary.length > peer.length;
  const first = reverse ? peer : primary,
    second = reverse ? primary : peer;
  const probes = Math.min(24, Math.floor(first.length / windowSize));
  if (probes < 4) return null;
  const small = coarse(first),
    large = coarse(second);
  const matches: Point[] = [];
  for (let i = 0; i < probes; i++) {
    // Yield between scans so a long source cannot starve playback or Stop.
    await yieldTurn();
    signal.throwIfAborted();
    const at = Math.floor((i * (first.length - windowSize)) / (probes - 1) / 5);
    const match = peak(small, at, windowSize / 5, large, 0, large.length);
    if (!match || match.best < 0.69 || match.best - match.next < 0.09) continue;
    const exact = peak(
      first,
      at * 5,
      windowSize,
      second,
      match.bestAt * 5 - 10,
      match.bestAt * 5 + 10
    );
    if (!exact || exact.best < 0.61) continue;
    const a = (at * 5 + windowSize / 2) / hz,
      b = (exact.bestAt + windowSize / 2) / hz;
    matches.push(reverse ? { a: b, b: a } : { a, b });
  }
  if (matches.length < 4) return null;
  const fit = line(matches);
  if (!fit) return null;
  const start = matches[0].a,
    end = matches[matches.length - 1].a;
  if (end - start < minSpan) return null;
  // Check inside the overlap as well as at the ends. Reject an apparent
  // shift there instead of bridging separate cuts or dropped sections.
  for (let offset = 15; offset < end - start - 3; offset += 15) {
    if (offset % 150 === 0) await yieldTurn();
    const at = start + offset;
    signal.throwIfAborted();
    const target = Math.round(fit.translate(at) * hz) - windowSize / 2;
    const check = peak(
      primary,
      Math.round(at * hz) - windowSize / 2,
      windowSize,
      peer,
      target - hz,
      target + hz
    );
    if (check && check.best > 0.7 && Math.abs(check.bestAt - target) > 5)
      return null;
  }
  return {
    start,
    end,
    anchorA: start,
    anchorB: fit.translate(start),
    driftSecondsPerHour: (fit.scale - 1) * 3600,
    maxResidual: fit.residual,
    matches: matches.length,
  };
}
