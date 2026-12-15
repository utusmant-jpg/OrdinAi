import { existsSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { writeTextIndex, writeTextRowIndex } from './text-index';

type BuildRequest = {
  kind: 'text' | 'rows';
  fd: number;
  size: number;
  destination: string;
  delimiter?: string;
};

const workerFile = path.join(__dirname, 'text-index-worker.js');

function runBuildWorker(request: BuildRequest): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, {
      workerData: request,
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
      },
    });
    let settled = false;
    const finish = (error?: Error, count?: number) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else if (count !== undefined) resolve(count);
      else reject(new Error('Text indexing worker stopped'));
      worker.terminate().catch(() => {});
    };
    worker.once('message', (message: { count?: number; error?: string }) => {
      if (typeof message.count === 'number') finish(undefined, message.count);
      else finish(new Error(message.error || 'Text indexing failed'));
    });
    worker.once('error', error => finish(error));
    worker.once('exit', code => {
      if (code) finish(new Error('Text indexing worker stopped'));
    });
  });
}

// Indexing large dense delimited files allocates substantial transient string
// data even though the persisted sidecars are small. The packaged application
// performs those passes in bounded worker threads so peak memory is isolated
// from the long-lived Electron main heap and released when the worker exits.
// Source-tree tests fall back to the same in-process implementation because
// the compiled worker entry exists only after the Electron TypeScript build.
export async function buildTextIndexFile(
  handle: FileHandle,
  size: number,
  destination: string
) {
  if (existsSync(workerFile))
    return runBuildWorker({ kind: 'text', fd: handle.fd, size, destination });
  return writeTextIndex(handle, size, destination);
}

export async function buildTextRowIndexFile(
  handle: FileHandle,
  size: number,
  destination: string,
  delimiter: string
) {
  if (existsSync(workerFile))
    return runBuildWorker({
      kind: 'rows',
      fd: handle.fd,
      size,
      destination,
      delimiter,
    });
  return writeTextRowIndex(handle, size, destination, delimiter);
}
