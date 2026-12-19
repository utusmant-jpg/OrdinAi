import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';

import { createTextScanner, findText, textCandidates } from './text-index';

async function scan() {
  const request = workerData;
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
    if (request.kind === 'find-stream') {
      // Decode/scan side of the single-read pipeline: chunks arrive in order
      // from the reader worker — the exact bytes already fed to the digest —
      // and are decoded and scanned here in parallel with further hashing.
      const scanner = createTextScanner(request.query, request.mode);
      let decode: TextDecoder | undefined;
      const newline = /\r\n|\r|\n/g;
      const surrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;
      const advanceText = (
        point: { line: number; column: number },
        text: string
      ) => {
        let last = -1;
        let line = point.line;
        for (const match of text.matchAll(newline)) {
          line++;
          last = match.index + match[0].length;
        }
        const tail = last < 0 ? text : text.slice(last);
        return {
          line,
          column:
            (last < 0 ? point.column : 1) +
            tail.length -
            (tail.match(surrogatePair)?.length ?? 0),
        };
      };
      let point = { byte: 0, line: 1, column: 1 };
      let prior:
        | { point: typeof point; next: typeof point; text: string }
        | undefined;
      const tail = scanner?.tail ?? 0;
      const onChunk = (bytes: ArrayBuffer, byteLength: number) => {
        if (!decode)
          throw new Error('Scan stream started before encoding was set');
        const text = decode.decode(Buffer.from(bytes, 0, byteLength));
        if (text.includes('\0')) throw new Error('Unrecognized text encoding');
        const blockPoint = point;
        const next = {
          ...advanceText({ line: point.line, column: point.column }, text),
          byte: point.byte + byteLength,
        };
        const block = { point: blockPoint, next, text };
        point = next;
        if (scanner && !scanner.limited && prior)
          scanner.scan(prior, block.text.slice(0, tail));
        prior = block;
        parentPort?.postMessage({ type: 'chunk-done' });
      };
      const listener = (message: {
        type?: string;
        encoding?: 'utf-8' | 'utf-16le' | 'utf-16be';
        byte?: number;
        bytes?: ArrayBuffer;
        byteLength?: number;
      }) => {
        if (message?.type === 'start') {
          decode = new TextDecoder(message.encoding ?? 'utf-8', {
            fatal: true,
            ignoreBOM: true,
          });
          point = { byte: message.byte ?? 0, line: 1, column: 1 };
        } else if (message?.type === 'chunk' && message.bytes) {
          try {
            onChunk(message.bytes, message.byteLength ?? 0);
          } catch (error) {
            parentPort?.postMessage({
              type: 'error',
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } else if (message?.type === 'eof') {
          if (scanner && !scanner.limited && prior) scanner.scan(prior, '');
          parentPort?.postMessage({
            type: 'scan-done',
            scan: {
              kind: 'find',
              result: scanner?.result() ?? { matches: [], limited: false },
            },
          });
        }
      };
      parentPort?.on('message', listener);
      return;
    }
    const hash = createHash('sha256');
    const scan =
      request.kind === 'find'
        ? {
            kind: 'find' as const,
            result: await findText(
              handle,
              request.size,
              request.query,
              undefined,
              request.mode,
              hash
            ),
          }
        : {
            kind: 'candidates' as const,
            passages: await textCandidates(
              handle,
              request.size,
              request.terms,
              request.exactTerms,
              hash
            ),
          };
    parentPort?.postMessage({ digest: hash.digest('hex'), scan });
  } catch (error) {
    parentPort?.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

void scan().catch(error =>
  parentPort?.postMessage({
    error: error instanceof Error ? error.message : String(error),
  })
);
