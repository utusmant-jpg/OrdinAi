import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { SourceFormat } from '../../shared/ordin-discovery';
import type { ExtractedSource } from './limits';

export function extractLocalFile(
  format: SourceFormat,
  filename: string,
  signal?: AbortSignal,
  stagedOffice = false
) {
  if (format === 'image' || format === 'pdf')
    return Promise.resolve<ExtractedSource>({
      sourceStatus: 'no-text',
      passages: [],
    });
  return runWorker<ExtractedSource>(format, filename, signal, stagedOffice);
}
async function runWorker<T>(
  format: SourceFormat,
  filename: string,
  signal?: AbortSignal,
  stagedOffice = false
): Promise<T> {
  const officePath =
    stagedOffice && (format === 'docx' || format === 'spreadsheet')
      ? filename
      : undefined;
  const reportPath =
    format === 'container' && /\.ufdr$/i.test(filename) ? filename : undefined;
  const [entry, bytes] = await Promise.all([
    readFile(path.join(__dirname, 'discovery-worker.js'), 'utf8'),
    reportPath || officePath ? undefined : readFile(filename, { signal }),
  ]);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      eval: true,
      workerData: {
        format,
        bytes,
        officePath,
        reportPath,
        name: path.basename(filename),
      },
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const fail = () => reject(new Error('Local extraction unavailable'));
    const timer = setTimeout(() => {
      fail();
      worker.terminate().catch(fail);
    }, 45000);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
      worker.terminate().catch(fail);
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('error', () => {
      clearTimeout(timer);
      fail();
    });
    worker.once('message', (result: T | null) => {
      clearTimeout(timer);
      if (result) resolve(result);
      else fail();
      worker.terminate().catch(fail);
    });
    worker.once('exit', () => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      fail();
    });
  });
}
