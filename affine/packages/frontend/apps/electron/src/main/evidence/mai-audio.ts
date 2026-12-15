import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import { mediaTool } from '../media-tool';
import type { SpeechWindow } from './mai';
import { RecordingDecodeError, recordingInput } from './recording-plan';

// Stream the packet log instead of retaining hundreds of MB of PCM and
// ffmpeg diagnostics. Preserve stereo (including opposite-phase channels).
export async function encodeMaiAudio(
  original: string,
  window: SpeechWindow,
  signal: AbortSignal
) {
  const { start, seconds, channels, stream } = window;
  const end = start + seconds;
  if (seconds <= 0 || seconds > 7200.001 || channels < 1 || channels > 2)
    throw new RecordingDecodeError('Unsupported MAI audio window.');
  signal.throwIfAborted();
  const child = spawn(
    mediaTool('ffmpeg'),
    [
      '-nostdin',
      '-v',
      'info',
      '-nostats',
      '-xerror',
      '-copyts',
      '-start_at_zero',
      ...recordingInput,
      '-threads',
      '2',
      ...(start > 15 ? ['-ss', String(start - 15)] : []),
      '-i',
      original,
      '-map',
      '0:' + stream,
      '-vn',
      '-af',
      `aresample=16000,atrim=start=${start}:end=${end},ashowinfo,asetpts=PTS-STARTPTS`,
      '-t',
      String(seconds),
      '-ar',
      '16000',
      '-ac',
      String(channels),
      '-c:a',
      'libmp3lame',
      '-b:a',
      '48k',
      '-f',
      'mp3',
      'pipe:1',
    ],
    { signal, timeout: 300000, windowsHide: true }
  );
  child.stdin.end();
  const chunks: Buffer[] = [];
  let size = 0,
    samples = 0,
    last = start * 16000,
    jump = 0,
    first: number | undefined;
  child.stdout.on('data', (b: Buffer) => {
    size += b.length;
    if (size > 44_000_000) child.kill();
    else chunks.push(b);
  });
  const lines = createInterface({ input: child.stderr });
  lines.on('line', line => {
    const match = /\bpts:(-?\d+)\b.*?\bnb_samples:(\d+)\b/.exec(line);
    if (!match) return;
    const at = Number(match[1]),
      count = Number(match[2]);
    first ??= at;
    jump = Math.max(jump, at - last);
    last = at + count;
    samples += count;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  signal.throwIfAborted();
  if (
    code !== 0 ||
    !size ||
    first === undefined ||
    Math.max(jump, end * 16000 - last, seconds * 16000 - samples) >= 4000
  )
    throw new RecordingDecodeError(
      'Cannot preserve timestamps across this track. Use individual intervals.'
    );
  return { audio: Buffer.concat(chunks), begin: first / 16000 };
}
