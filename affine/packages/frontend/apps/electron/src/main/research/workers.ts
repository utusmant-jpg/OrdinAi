import type { ResearchProvider } from '../../shared/ordin-research';

export type ResearchLane = ResearchProvider | 'statutes';
export class ResearchError extends Error {}

type Job = {
  lane: ResearchLane;
  controller: AbortController;
  start: () => void;
  reject: (error: unknown) => void;
};

export const stopped = () => new ResearchError('Research stopped.');

// Some browser operations, notably isolated-world reads, can stay pending
// after the window was destroyed. Discard their results on cancellation.
export async function interruptible<T>(
  signal: AbortSignal,
  read: () => Promise<T>
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([read(), interrupted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Independent providers never wait for one another. Within a provider,
// navigation, verification and manual sign-in recovery share one FIFO.
export class ResearchWorkers {
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Set<ResearchLane>();
  private readonly paused = new Map<ResearchLane, number>();
  private closed = false;

  has(id: string) {
    return this.jobs.has(id);
  }

  private next(lane: ResearchLane) {
    if (this.closed || this.running.has(lane)) return;
    for (const job of this.jobs.values()) {
      if (job.lane !== lane) continue;
      this.running.add(lane);
      job.start();
      return;
    }
  }

  async run<T>(
    lane: ResearchLane,
    id: string,
    work: (signal: AbortSignal) => Promise<T>
  ) {
    if (this.closed) throw stopped();
    if (
      typeof id !== 'string' ||
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
      this.has(id)
    )
      throw new ResearchError('Choose a unique research request.');
    if ((this.paused.get(lane) ?? 0) > Date.now())
      throw new ResearchError(
        'This source recently limited access. Check access before retrying later.'
      );
    if ([...this.jobs.values()].filter(job => job.lane === lane).length >= 8)
      throw new ResearchError(
        'This source already has eight requests. Wait for a request to finish.'
      );
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const start = () => {
        interruptible(controller.signal, () => work(controller.signal))
          .then(resolve, reject)
          .finally(() => {
            if (this.jobs.get(id)?.controller === controller)
              this.jobs.delete(id);
            this.running.delete(lane);
            this.next(lane);
          });
      };
      this.jobs.set(id, { lane, controller, reject, start });
      this.next(lane);
    });
  }

  cancel(id: string, error = stopped()) {
    const job = this.jobs.get(id);
    if (!job) return false;
    this.jobs.delete(id);
    job.controller.abort(error);
    job.reject(error);
    return true;
  }

  stop(lane: ResearchLane) {
    for (const [id, job] of this.jobs) if (job.lane === lane) this.cancel(id);
  }

  // A refusal ends already queued requests too. Never rotate sessions or
  // automatically resubmit requests after a challenge or rate limit.
  pause(lane: ResearchLane, current: string) {
    this.paused.set(lane, Date.now() + 60000);
    this.skipWaiting(
      lane,
      current,
      'This source limited access. The queued request was skipped.'
    );
  }

  skipWaiting(lane: ResearchLane, current: string, message: string) {
    for (const [id, job] of this.jobs)
      if (job.lane === lane && id !== current)
        this.cancel(id, new ResearchError(message));
  }

  cancelAll() {
    for (const id of this.jobs.keys()) this.cancel(id);
  }

  close() {
    this.closed = true;
    this.cancelAll();
  }
}
