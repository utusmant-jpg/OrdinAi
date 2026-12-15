import type { ModelResult } from '@affine/electron/ordin-models';
import type { ResearchReport } from '@affine/electron/ordin-research';

import type { EngineDeps } from './engine';

/** Bridge calls are cancellable individually. A blocked portal must not
 * prevent unrelated public searches, web reads or a Stop action. */
export function researchJobs(input: EngineDeps) {
  const stopped = new AbortController();
  const notices = new Set<string>();
  const pending = new Map<string, Promise<ModelResult<ResearchReport>>>();
  const queue = new Map<string, Set<Promise<void>>>();
  const cancel = () => stopped.abort();
  const deadline = setTimeout(() => {
    notices.add(
      'Research reached its time limit. Completed results were kept. Narrow the question to finish outstanding checks.'
    );
    cancel();
  }, input.timeoutMs ?? 600000);
  if (input.signal?.aborted) cancel();
  input.signal?.addEventListener('abort', cancel, { once: true });
  const active = () => !stopped.signal.aborted && input.isActive();
  const poll = setInterval(() => {
    if (!active()) cancel();
  }, 150);
  const failed = (error: string) => ({ ok: false as const, error });
  async function run<T>(
    lane: string,
    id: string,
    start: () => Promise<ModelResult<T>>,
    cancelCall: (id: string) => unknown,
    limit: number
  ): Promise<ModelResult<T>> {
    const slots = queue.get(lane) ?? new Set<Promise<void>>();
    queue.set(lane, slots);
    const capacity = lane === 'web' ? 3 : 1;
    while (slots.size >= capacity && active()) await Promise.race(slots);
    if (!active()) return failed('Research stopped.');
    let done!: () => void;
    const slot = new Promise<void>(resolve => {
      done = resolve;
    });
    slots.add(slot);
    try {
      return await new Promise<ModelResult<T>>(resolve => {
        let finished = false;
        const finish = (result: ModelResult<T>, abort = false) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          stopped.signal.removeEventListener('abort', abortRequest);
          resolve(result);
          if (abort) {
            Promise.resolve()
              .then(() => cancelCall(id))
              .catch(() => {});
          }
        };
        const abortRequest = () => finish(failed('Research stopped.'), true);
        const timer = setTimeout(() => {
          const notice =
            lane === 'model'
              ? 'The research model did not respond in time.'
              : 'A research request timed out. Completed results were kept.';
          notices.add(notice);
          finish(failed(notice), true);
        }, input.requestTimeoutMs ?? limit);
        stopped.signal.addEventListener('abort', abortRequest, { once: true });
        try {
          Promise.resolve(start()).then(
            result => finish(result ?? failed('The source did not respond.')),
            () => finish(failed('The source could not complete this request.'))
          );
        } catch {
          finish(failed('The source could not complete this request.'));
        }
      });
    } finally {
      slots.delete(slot);
      done();
    }
  }
  const bridge = input.research;
  const { verify, webSearch, webRead } = bridge;
  const stopSource = (id: string) => bridge.cancel?.(id);
  const research: EngineDeps['research'] = {
    search(bot, query, id, archive, deep) {
      const key = JSON.stringify([bot, query, archive, deep]);
      let result = pending.get(key);
      if (!result) {
        result = run(
          bot.federalStatute ? 'statutes' : (bot.provider ?? 'public'),
          id,
          () => bridge.search(bot, query, id, archive, deep),
          stopSource,
          120000
        );
        pending.set(key, result);
      }
      return result;
    },
    verify: verify
      ? (provider, url, id, issue) =>
          run(
            provider,
            id,
            () => verify(provider, url, id, issue),
            stopSource,
            90000
          )
      : undefined,
    webSearch: webSearch
      ? (query, id, scope) =>
          run('web', id, () => webSearch(query, id, scope), stopSource, 40000)
      : undefined,
    webRead: webRead
      ? (url, id) => run('web', id, () => webRead(url, id), stopSource, 40000)
      : undefined,
  };
  const selected = input.model;
  const model: EngineDeps['model'] = selected
    ? {
        selection: selected.selection,
        bridge: {
          send: (selection, messages, id = crypto.randomUUID(), options) =>
            run(
              'model',
              id,
              () =>
                selected.bridge.send(selection, messages, id, {
                  ...options,
                  ...(input.projectId ? { projectId: input.projectId } : {}),
                }),
              requestId => selected.bridge.cancel?.(requestId),
              120000
            ),
        },
      }
    : undefined;
  return {
    deps: { ...input, research, model, isActive: active },
    notices,
    close() {
      clearTimeout(deadline);
      clearInterval(poll);
      input.signal?.removeEventListener('abort', cancel);
      cancel();
    },
  };
}
