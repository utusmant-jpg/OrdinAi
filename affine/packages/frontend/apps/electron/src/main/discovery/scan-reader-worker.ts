// Single-read pipeline coordinator: reads the original ONCE in order,
// frames encoding-safe chunks with byte-level boundary rules identical to
// the serial scan, hashes every byte in order, and hands the exact same
// bytes (zero-copy transfer) to the decode/scan worker. Bytes are never
// duplicated into a second read stream: the scanned bytes ARE the hashed
// bytes, preserving the single-read verification invariant.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const scanChunkBytes = 1024 * 1024;

function readAt(
  fd: number,
  buffer: Buffer,
  length: number,
  position: number
): Promise<number> {
  return new Promise((resolve, reject) => {
    fs.read(fd, buffer, 0, length, position, (error, bytesRead) => {
      if (error) reject(error);
      else resolve(bytesRead);
    });
  });
}

async function run() {
  const { fd, size } = workerData as { fd: number; size: number };
  const hash = createHash('sha256');
  // encoding detection identical to sourceEncoding()
  const head = Buffer.allocUnsafe(3);
  await readAt(fd, head, Math.min(size, 3), 0);
  let encoding: 'utf-8' | 'utf-16le' | 'utf-16be' = 'utf-8';
  let byte = 0;
  if (head[0] === 0xff && head[1] === 0xfe) {
    encoding = 'utf-16le';
    byte = 2;
  } else if (head[0] === 0xfe && head[1] === 0xff) {
    encoding = 'utf-16be';
    byte = 2;
  } else if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    byte = 3;
  }
  if (byte) hash.update(head.subarray(0, byte));
  parentPort?.postMessage({ type: 'start', encoding, byte });
  const unit = encoding === 'utf-8' ? 1 : 2;
  const window_ = Buffer.allocUnsafe(scanChunkBytes + 2);
  let inFlight = 0;
  let done = false;
  parentPort?.on('message', message => {
    if (message?.type === 'chunk-done') inFlight--;
    if (message?.type === 'cancel') done = true;
  });
  while (byte < size && !done) {
    // bounded memory: at most a few chunks may be queued for the scan worker
    while (inFlight >= 4 && !done) {
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    if (done) break;
    const remaining = size - byte;
    let count = Math.min(scanChunkBytes - (scanChunkBytes % unit), remaining);
    await readAt(fd, window_, Math.min(window_.length, remaining), byte);
    if (count < remaining) {
      if (encoding === 'utf-8') {
        while (count > scanChunkBytes - 4 && (window_[count] & 0xc0) === 0x80)
          count--;
      } else {
        const unit2 =
          encoding === 'utf-16le'
            ? window_.readUInt16LE(count - 2)
            : window_.readUInt16BE(count - 2);
        if (unit2 >= 0xd800 && unit2 <= 0xdbff) count -= 2;
      }
    }
    // byte-level CRLF rule identical to the serial scan: a trailing CR is
    // held back so a CRLF pair split across chunks is counted once
    if (count < remaining) {
      const endsCR =
        encoding === 'utf-8'
          ? window_[count - 1] === 0x0d
          : encoding === 'utf-16le'
            ? window_[count - 2] === 0x0d && window_[count - 1] === 0x00
            : window_[count - 2] === 0x00 && window_[count - 1] === 0x0d;
      if (endsCR) count -= encoding === 'utf-8' ? 1 : 2;
    }
    // allocUnsafeSlow: pooled buffers cannot be transferred to the scan worker
    const chunk = Buffer.allocUnsafeSlow(count);
    window_.copy(chunk, 0, 0, count);
    hash.update(chunk);
    inFlight++;
    parentPort?.postMessage(
      { type: 'chunk', bytes: chunk.buffer, byteLength: count },
      [chunk.buffer]
    );
    byte += count;
  }
  if (done) return;
  // wait for the scan side to consume before publishing the digest: no
  // result can complete until verification of every scanned byte completes
  while (inFlight > 0) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  parentPort?.postMessage({ type: 'done', digest: hash.digest('hex') });
}

void run().catch(error =>
  parentPort?.postMessage({
    type: 'error',
    error: error instanceof Error ? error.message : String(error),
  })
);
