import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import type { EvidenceSettings } from '../../shared/ordin-evidence';
import {
  ModelAccessError,
  ModelError,
  ProviderLimitError,
  retryDelay,
} from '../models/provider';
import { publish, readJson } from './recording-journal';
import { processingSelection } from './settings';

export class UncertainBillingError extends ModelError {
  constructor() {
    super(
      'The provider did not confirm this reading. Retrying may incur a second charge.'
    );
  }
}

const version = 1;
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const directory = (project: string) => path.join(project, 'preparation-v1');
const active = new Map<string, Promise<unknown>>();

// Only public provider/model selections are persisted. Never cache a key.
export function pinPreparation(
  project: string,
  settings: EvidenceSettings,
  confirm = false,
  audio?: boolean
) {
  const { visualModel, transcriptionModel, cloudEnabled } =
    settings.preferences;
  if (!cloudEnabled || !settings.connected)
    throw new ModelError(
      'Enable evidence processing before preparing this matter.'
    );
  const current = { version, visualModel, transcriptionModel };
  const dir = directory(project);
  const file = path.join(dir, 'models.json');
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (saved.version !== version)
      throw new ModelError(
        'Unrecognized preparation policy. Update Ordin before resuming.'
      );
    if (
      saved.visualModel === visualModel &&
      saved.transcriptionModel === transcriptionModel
    )
      return;
    if (!confirm) {
      // A changed transcription assignment must not invalidate the existing
      // approval for pages or frames using the same visual model.
      if (audio === true && saved.transcriptionModel === transcriptionModel)
        return;
      if (audio === false && saved.visualModel === visualModel) return;
      const field = audio ? 'Transcription' : 'Documents & images';
      const selected = audio ? transcriptionModel : visualModel;
      throw new ModelAccessError(
        field +
          ' changed to ' +
          selected +
          '. Resume preparation to use this model for this matter.'
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(current), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function pinnedSelection(
  project: string,
  read: () => EvidenceSettings,
  audio: boolean
) {
  const settings = read();
  const selection = processingSelection(settings, audio);
  pinPreparation(project, settings, false, audio);
  const check = () => {
    const live = processingSelection(read(), audio);
    if (live.provider !== selection.provider || live.model !== selection.model)
      throw new ModelAccessError(
        (audio ? 'Transcription' : 'Documents & images') +
          ' changed to ' +
          live.model +
          '. Resume preparation to use this model for this matter.'
      );
  };
  return { settings: () => settings, selection, check };
}

// A result can be installed in its source index after a restart, even if the
// app was closed between receiving the result and publishing the index.
export async function prepareOnce<T>(
  project: string,
  identity: { projectId: string; sha256: string; model: string; unit: unknown },
  retryUncertain: boolean | number,
  perform: () => Promise<T>,
  reusable: (value: T) => boolean = () => true
): Promise<T> {
  const dir = directory(project);
  const key = hash({ version, ...identity });
  const name = key + '.json';
  const file = path.join(dir, name);
  const current = active.get(file);
  if (current) return current as Promise<T>;
  const run = async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const prior = await readJson<{
      state: string;
      startedAt?: number;
      checksum?: string;
      result?: T;
    }>(file);
    if (prior?.state === 'complete' && prior.result !== undefined) {
      if (hash([key, prior.result]) !== prior.checksum)
        throw new ModelError(
          'A saved reading failed its integrity check. Restore the matter before resuming.'
        );
      if (reusable(prior.result)) return prior.result;
    }
    // A deliberate retry only covers submissions made before that click.
    // A new interruption during the retry must not be submitted twice.
    if (
      prior &&
      !(prior.state === 'complete' && prior.result !== undefined) &&
      retryUncertain !== true &&
      !(
        typeof retryUncertain === 'number' &&
        prior.state === 'submitted' &&
        typeof prior.startedAt === 'number' &&
        prior.startedAt < retryUncertain
      )
    )
      throw new UncertainBillingError();
    // A crash after this write is conservatively treated as uncertain.
    const proof = { version, ...identity, startedAt: Date.now() };
    await publish(dir, name, { ...proof, state: 'submitted' });
    let result: T;
    try {
      result = await perform();
    } catch (error) {
      // A definitive rejection or a local failure can be retried safely.
      if (!(error instanceof UncertainBillingError))
        await rm(file, { force: true });
      throw error;
    }
    try {
      await publish(dir, name, {
        ...proof,
        state: 'complete',
        completedAt: Date.now(),
        result,
        checksum: hash([key, result]),
      });
    } catch {
      throw new UncertainBillingError();
    }
    return result;
  };
  const operation = run().finally(() => active.delete(file));
  active.set(file, operation);
  return operation;
}

// Automatic reading shares provider capacity across all worker pools. Manual
// reads, chat and playback do not wait for these background slots.
type Pool = {
  active: number;
  capacity: number;
  successes: number;
  resumeAt: number;
  timer?: ReturnType<typeof setTimeout>;
  waiters: Set<() => void>;
};
const slots = new Map<string, Pool>();
export async function providerSlot<T>(
  provider: string,
  signal: AbortSignal,
  operation: () => Promise<T>
): Promise<T> {
  const initial = provider === 'anthropic' ? 6 : 8;
  // Let the gateway earn additional parallelism after sustained success.
  const max = provider.startsWith('vercel') ? 12 : initial;
  const pool: Pool = slots.get(provider) ?? {
    active: 0,
    capacity: initial,
    successes: 0,
    resumeAt: 0,
    waiters: new Set(),
  };
  slots.set(provider, pool);
  function drain() {
    if (!pool.waiters.size) return;
    const delay = pool.resumeAt - Date.now();
    if (delay > 0) {
      pool.timer ??= setTimeout(() => {
        pool.timer = undefined;
        drain();
      }, delay);
      return;
    }
    while (pool.active < pool.capacity && pool.waiters.size) {
      const first = pool.waiters.values().next().value;
      if (!first) break;
      pool.waiters.delete(first);
      pool.active++;
      first();
    }
  }
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const grant = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      pool.waiters.delete(grant);
      if (!pool.waiters.size) {
        clearTimeout(pool.timer);
        pool.timer = undefined;
      }
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    pool.waiters.add(grant);
    drain();
  });
  try {
    signal.throwIfAborted();
    const result = await operation();
    if (result instanceof Response) {
      const now = Date.now();
      if (result.status === 429) {
        // One throttle response slows every worker on this route, without
        // blocking other providers or treating a 402 as a retryable request.
        if (now >= pool.resumeAt)
          pool.capacity = Math.max(1, Math.floor(pool.capacity / 2));
        pool.successes = 0;
        pool.resumeAt = Math.max(
          pool.resumeAt,
          now + (retryDelay(result.headers, now) || 1500)
        );
      } else if (
        result.ok &&
        now >= pool.resumeAt &&
        pool.capacity < max &&
        ++pool.successes >= pool.capacity * 2
      ) {
        pool.capacity++;
        pool.successes = 0;
      }
    }
    return result;
  } finally {
    pool.active--;
    drain();
  }
}

// A transport rejection after dispatch (including cancellation) cannot prove
// that the provider did not receive the request. Do not fall back or resubmit.
export async function guardedDispatch(send: () => Promise<Response>) {
  try {
    return await send();
  } catch (error) {
    if (error instanceof ProviderLimitError || error instanceof ModelError)
      throw error;
    throw new UncertainBillingError();
  }
}

// Calls can be queued longer than the request timeout. Start the network
// timer on dispatch and preserve cancellation throughout the queue.
export function dispatchEvidence(
  transport: typeof fetch,
  args: Parameters<typeof fetch>,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  return guardedDispatch(() =>
    transport(args[0], {
      ...args[1],
      signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
    })
  );
}
