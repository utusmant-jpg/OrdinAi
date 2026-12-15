import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type {
  DiscoveryPassage,
  TextFindResult,
} from '../../shared/ordin-discovery';
import { findText, textCandidates } from './text-index';

type ScanRequest = {
  fd: number;
  filename: string;
  size: number;
} & (
  | {
      kind: 'candidates';
      terms: string[];
      exactTerms: string[];
    }
  | {
      kind: 'find';
      query: string;
      mode?: 'identifier';
    }
);
type ScanResult =
  | { kind: 'candidates'; passages: DiscoveryPassage[] }
  | { kind: 'find'; result: TextFindResult };
type ScanResponse = { digest: string; scan: ScanResult };
const workerFile = path.join(__dirname, 'text-scan-worker.js');

function runWorker(request: ScanRequest): Promise<ScanResponse> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: request });
    let settled = false;
    const finish = (error?: Error, response?: ScanResponse) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else if (response) resolve(response);
      else reject(new Error('Indexed text scan unavailable'));
      worker.terminate().catch(() => {});
    };
    worker.once(
      'message',
      (message: ScanResponse | { error: string } | null) => {
        if (message && 'digest' in message) finish(undefined, message);
        else
          finish(
            new Error(
              (message && 'error' in message && message.error) ||
                'Indexed text scan unavailable'
            )
          );
      }
    );
    worker.once('error', error => finish(error));
    worker.once('exit', code => {
      if (code) finish(new Error('Indexed text scan worker stopped'));
    });
  });
}

// Single-read pipeline: the reader worker reads the original once in
// order, hashes every byte in order, and hands the exact same bytes —
// zero-copy, never re-read — to the scan worker, which decodes and scans in
// parallel with further hashing. The digest therefore covers the precise
// bytes the matches were found in, and no result is produced until both the
// scan and the full verification of those bytes complete. Cancellation
// terminates both workers instead of falling back to the serial path.
function runPipeline(
  request: Extract<ScanRequest, { kind: 'find' }>,
  signal?: AbortSignal
): Promise<ScanResponse> {
  return new Promise((resolve, reject) => {
    const readerFile = path.join(__dirname, 'scan-reader-worker.js');
    const reader = new Worker(readerFile, {
      workerData: { fd: request.fd, size: request.size },
    });
    const scanner = new Worker(workerFile, {
      workerData: {
        kind: 'find-stream',
        fd: request.fd,
        filename: request.filename,
        size: request.size,
        query: request.query,
        mode: request.mode,
      },
    });
    let digest = '';
    let scanResult: ScanResult | undefined;
    let failed = false;
    const cleanup = () => {
      reader.terminate().catch(() => {});
      scanner.terminate().catch(() => {});
    };
    const fail = (error: Error) => {
      if (failed) return;
      failed = true;
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      reader.postMessage({ type: 'cancel' });
      fail(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error('The text search was canceled.')
      );
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const maybeFinish = () => {
      if (failed || !digest || !scanResult) return;
      signal?.removeEventListener('abort', onAbort);
      cleanup();
      resolve({ digest, scan: scanResult });
    };
    reader.on(
      'message',
      (message: {
        type?: string;
        encoding?: string;
        byte?: number;
        bytes?: ArrayBuffer;
        byteLength?: number;
        digest?: string;
        error?: string;
      }) => {
        if (failed) return;
        if (message.type === 'start') {
          scanner.postMessage({
            type: 'start',
            encoding: message.encoding,
            byte: message.byte,
          });
        } else if (message.type === 'chunk' && message.bytes) {
          scanner.postMessage(
            {
              type: 'chunk',
              bytes: message.bytes,
              byteLength: message.byteLength,
            },
            [message.bytes]
          );
        } else if (message.type === 'done' && message.digest) {
          scanner.postMessage({ type: 'eof' });
          digest = message.digest;
          maybeFinish();
        } else if (message.type === 'error') {
          fail(new Error(message.error ?? 'Indexed text read failed'));
        }
      }
    );
    scanner.on(
      'message',
      (message: { type?: string; scan?: ScanResult; error?: string }) => {
        if (failed) return;
        if (message.type === 'chunk-done') {
          reader.postMessage({ type: 'chunk-done' });
        } else if (message.type === 'scan-done' && message.scan) {
          scanResult = message.scan;
          maybeFinish();
        } else if (message.type === 'error') {
          fail(new Error(message.error ?? 'Indexed text scan failed'));
        }
      }
    );
    reader.once('error', error => fail(error));
    scanner.once('error', error => fail(error));
    reader.once('exit', code => {
      if (code && !failed) fail(new Error('Indexed text read worker stopped'));
    });
    scanner.once('exit', code => {
      if (code && !failed) fail(new Error('Indexed text scan worker stopped'));
    });
  });
}

async function scanOrFallback(
  request: ScanRequest,
  fallback: () => Promise<ScanResponse>
) {
  if (!existsSync(workerFile)) return fallback();
  return runWorker(request);
}

export async function scanTextCandidates(
  handle: FileHandle,
  filename: string,
  size: number,
  terms: string[],
  exactTerms: string[]
): Promise<{ digest: string; passages: DiscoveryPassage[] }> {
  const response = await scanOrFallback(
    { kind: 'candidates', fd: handle.fd, filename, size, terms, exactTerms },
    async () => {
      const hash = createHash('sha256');
      const passages = await textCandidates(
        handle,
        size,
        terms,
        exactTerms,
        hash
      );
      return {
        digest: hash.digest('hex'),
        scan: { kind: 'candidates' as const, passages },
      };
    }
  );
  if (response.scan.kind !== 'candidates')
    throw new Error('Unexpected indexed text scan');
  return { digest: response.digest, passages: response.scan.passages };
}

export async function scanFindText(
  handle: FileHandle,
  filename: string,
  size: number,
  query: string,
  signal: AbortSignal | undefined,
  mode?: 'identifier'
): Promise<{ digest: string; result: TextFindResult }> {
  const fallback = async () => {
    const hash = createHash('sha256');
    const result = await findText(handle, size, query, signal, mode, hash);
    return {
      digest: hash.digest('hex'),
      scan: { kind: 'find' as const, result },
    };
  };
  const usePipeline =
    existsSync(workerFile) &&
    existsSync(path.join(__dirname, 'scan-reader-worker.js'));
  const response = usePipeline
    ? await runPipeline(
        { kind: 'find', fd: handle.fd, filename, size, query, mode },
        signal
      )
    : signal
      ? await fallback()
      : await scanOrFallback(
          { kind: 'find', fd: handle.fd, filename, size, query, mode },
          fallback
        );
  if (response.scan.kind !== 'find') throw new Error('Unexpected text search');
  return { digest: response.digest, result: response.scan.result };
}
