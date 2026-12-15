import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type {
  OverviewPage,
  OverviewRequest,
} from '../../shared/ordin-case-brain';

const bundle = path.join(__dirname, 'review-worker.js');
export const hasReviewWorker = existsSync(bundle);
// One persistent reader per active snapshot. Retire it when a write begins,
// the user changes case or the window closes. A late message cannot restore
// an outdated reading or the previous matter's selections.
export class BackgroundReview {
  private readonly worker: Worker;
  private readonly requests = new Map<number, (page?: OverviewPage) => void>();
  private next = 0;
  private stopped = false;
  constructor(
    readonly projectId: string,
    directory: string
  ) {
    const worker = (this.worker = new Worker(bundle, {
      workerData: { projectId, directory },
    }));
    worker.on(
      'message',
      ({ id, page }: { id: number; page?: OverviewPage }) => {
        this.requests.get(id)?.(
          page?.data.projectId === projectId ? page : undefined
        );
        this.requests.delete(id);
        if (!this.requests.size) worker.unref();
      }
    );
    worker.once('error', () => this.close());
    worker.once('exit', () => this.close());
    worker.unref();
  }
  page(request: OverviewRequest) {
    if (this.stopped) return;
    return new Promise<OverviewPage | undefined>(resolve => {
      const id = ++this.next;
      this.requests.set(id, resolve);
      this.worker.ref();
      this.worker.postMessage({ id, request });
    });
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    for (const resolve of this.requests.values()) resolve();
    this.requests.clear();
    void this.worker.terminate().catch(() => {});
  }
}
