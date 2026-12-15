import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { type FileHandle, open, stat } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

export class OriginalError extends Error {
  constructor(
    readonly state: 'changed' | 'unavailable',
    message?: string
  ) {
    super(
      message ??
        (state === 'changed'
          ? 'The original file changed since import. Use the original version or add the changed file as a new exhibit.'
          : 'The original file is unavailable. Restore it to its original location and try again.')
    );
  }
}

function fingerprint(info: BigIntStats) {
  return [
    info.dev,
    info.ino,
    info.size,
    info.mtimeNs,
    info.ctimeNs,
    info.birthtimeNs,
  ].join(':');
}

export async function openOriginalFile(filename: string) {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const handle = await open(filename, flags).catch(() => {
    throw new OriginalError('unavailable');
  });
  try {
    const info = await handle.stat({ bigint: true });
    const size = Number(info.size);
    if (!info.isFile() || !Number.isSafeInteger(size))
      throw new OriginalError('unavailable');
    const key = fingerprint(info);
    const check = async () => {
      const current = await stat(filename, { bigint: true }).catch(() => {
        throw new OriginalError('unavailable');
      });
      if (
        fingerprint(current) !== key ||
        fingerprint(await handle.stat({ bigint: true })) !== key
      )
        throw new OriginalError('changed');
    };
    // A query may reuse a digest only when the file was already stable
    // before this open. Exclude missing IDs, coarse clocks, and the current
    // timestamp tick, where a same-size edit could preserve the fingerprint.
    const stableForQuery =
      info.ino !== 0n &&
      info.ctimeNs > 0n &&
      info.ctimeNs % 1_000_000_000n !== 0n &&
      info.ctimeNs < BigInt(Date.now() - 2_000) * 1_000_000n;
    return { handle, size, check, fingerprint: key, stableForQuery };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

const hashWorkerSource = String.raw`
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');
try {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
  const size = fs.fstatSync(workerData.fd).size;
  for (let offset = 0; offset < size;) {
    const bytesRead = fs.readSync(
      workerData.fd,
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset
    );
    if (!bytesRead) throw new Error('Original truncated during verification');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
    if (workerData.progress) parentPort.postMessage({ progress: offset });
  }
  parentPort.postMessage({ digest: hash.digest('hex') });
} catch (error) {
  parentPort.postMessage({ error: String(error && error.message || error) });
}
`;

/** Receives the number of bytes read so far while an original is hashed. */
export type HashProgress = (bytesRead: number) => void;

function hashOriginalInWorker(handle: FileHandle, onProgress?: HashProgress) {
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(hashWorkerSource, {
      eval: true,
      workerData: { fd: handle.fd, progress: !!onProgress },
    });
    let settled = false;
    const finish = (error?: Error, digest?: string) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else if (digest !== undefined) resolve(digest);
      else reject(new Error('Could not verify original'));
      worker.terminate().catch(() => {});
    };
    worker.on(
      'message',
      (result: { digest?: string; error?: string; progress?: number }) => {
        if (result.progress !== undefined) {
          if (!settled) onProgress?.(result.progress);
          return;
        }
        if (result.digest) finish(undefined, result.digest);
        else finish(new Error(result.error || 'Could not verify original'));
      }
    );
    worker.once('error', error => finish(error));
    worker.once('exit', () => {
      finish(new Error('Original verification worker stopped'));
    });
  });
}

export async function hashOriginal(
  handle: FileHandle,
  onProgress?: HashProgress
) {
  const { size } = await handle.stat();
  if (size >= 16 * 1024 * 1024) return hashOriginalInWorker(handle, onProgress);
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
  for (let offset = 0; offset < size; ) {
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(size - offset, buffer.length),
      offset
    );
    if (!bytesRead) throw new OriginalError('changed');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
    onProgress?.(offset);
  }
  return hash.digest('hex');
}
