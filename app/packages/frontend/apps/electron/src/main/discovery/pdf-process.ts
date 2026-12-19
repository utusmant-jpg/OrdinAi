import { Worker } from 'node:worker_threads';

import type { DocumentJob, PdfWorkerReply } from './run-pdf-worker';

function handle(job: DocumentJob) {
  // Keep native decoding faults in the utility process, outside Electron main.
  const worker = new Worker(new URL('./pdf-worker.mjs', import.meta.url), {
    workerData: job,
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  let replied = false;
  const send = (message: PdfWorkerReply) => {
    if (replied) return;
    replied = !('activePage' in message);
    if (process.parentPort) process.parentPort.postMessage(message);
    else process.send?.(message);
  };
  worker.on('message', send);
  worker.once('error', () => send({ failed: true }));
  worker.once('exit', () => send({ failed: true }));
}

if (process.parentPort)
  process.parentPort.once('message', event => handle(event.data));
else process.once('message', handle);
