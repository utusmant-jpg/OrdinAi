import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';

import { writeTextIndex, writeTextRowIndex } from './text-index';

type BuildRequest = {
  kind: 'text' | 'rows';
  fd: number;
  size: number;
  destination: string;
  delimiter?: string;
};

async function build() {
  const request = workerData as BuildRequest;
  const handle = {
    read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: number
    ): Promise<{ bytesRead: number; buffer: Buffer }> {
      return new Promise((resolve, reject) => {
        fs.read(
          request.fd,
          buffer,
          offset,
          length,
          position,
          (error, bytesRead, readBuffer) => {
            if (error) reject(error);
            else resolve({ bytesRead, buffer: readBuffer });
          }
        );
      });
    },
  } as unknown as FileHandle;
  try {
    const count =
      request.kind === 'rows'
        ? await writeTextRowIndex(
            handle,
            request.size,
            request.destination,
            request.delimiter ?? ','
          )
        : await writeTextIndex(handle, request.size, request.destination);
    parentPort?.postMessage({ count });
  } catch (error) {
    parentPort?.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

build().catch(error => {
  parentPort?.postMessage({
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
