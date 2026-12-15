import { ModelAccessError, ProviderLimitError } from '../models/provider';
import { UncertainBillingError } from './preparation-guard';
import type { RecordingStep } from './recording-plan';

type Waiter<T> = {
  step: RecordingStep;
  resolve(value: T): void;
  reject(error: unknown): void;
  single(): Promise<T>;
  signal: AbortSignal;
};

/**
 * Collects frame requests that the recording indexer's workers issue at
 * about the same time for the same original and sends them as one batch.
 * Every frame still gets its own observation. A frame the batch does not
 * cover, or a batch that fails, falls back to the frame's own request, so
 * batching can only change speed, never coverage.
 */
export class FrameBatcher<T> {
  private readonly pending = new Map<
    string,
    { waiters: Waiter<T>[]; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly send: (
      key: string,
      steps: RecordingStep[],
      signal: AbortSignal
    ) => Promise<(T | undefined)[]>,
    private readonly size = 6,
    private readonly windowMs = 120
  ) {}

  add(
    key: string,
    step: RecordingStep,
    signal: AbortSignal,
    single: () => Promise<T>
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let group = this.pending.get(key);
      if (!group) {
        group = {
          waiters: [],
          timer: setTimeout(() => this.flush(key), this.windowMs),
        };
        this.pending.set(key, group);
      }
      group.waiters.push({ step, resolve, reject, single, signal });
      if (group.waiters.length >= this.size) this.flush(key);
    });
  }

  private flush(key: string) {
    const group = this.pending.get(key);
    if (!group) return;
    this.pending.delete(key);
    clearTimeout(group.timer);
    const waiters = group.waiters.filter(waiter => {
      if (!waiter.signal.aborted) return true;
      waiter.reject(waiter.signal.reason);
      return false;
    });
    if (!waiters.length) return;
    const fallback = (waiter: Waiter<T>) => {
      if (waiter.signal.aborted) {
        waiter.reject(waiter.signal.reason);
        return;
      }
      Promise.resolve()
        .then(() => {
          waiter.signal.throwIfAborted();
          return waiter.single();
        })
        .then(waiter.resolve, waiter.reject);
    };
    if (waiters.length === 1) {
      fallback(waiters[0]);
      return;
    }
    const steps = [...waiters]
      .sort((a, b) => a.step.start - b.step.start)
      .map(waiter => waiter.step);
    const order = new Map(steps.map((step, index) => [step, index]));
    const signal = AbortSignal.any(waiters.map(waiter => waiter.signal));
    Promise.resolve()
      .then(() => this.send(key, steps, signal))
      .then(
        results => {
          for (const waiter of waiters) {
            const index = order.get(waiter.step);
            const result = index === undefined ? undefined : results[index];
            if (waiter.signal.aborted) waiter.reject(waiter.signal.reason);
            else if (result !== undefined) waiter.resolve(result);
            else fallback(waiter);
          }
        },
        error => {
          // A rejected batch must not fan out into six more requests when
          // the provider or matter has already reached a limit.
          for (const waiter of waiters)
            if (
              error instanceof UncertainBillingError ||
              error instanceof ModelAccessError ||
              error instanceof ProviderLimitError
            )
              waiter.reject(error);
            else if (waiter.signal.aborted) waiter.reject(waiter.signal.reason);
            else fallback(waiter);
        }
      );
  }
}
