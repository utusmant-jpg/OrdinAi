import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

import { MATTER_LIMITS } from '../../shared/ordin-evidence';
import {
  emptyTally,
  modelPrice,
  tallyCost,
  type UsageTally,
} from '../../shared/ordin-pricing';
import type {
  UsageJob,
  UsageLine,
  UsageSummary,
} from '../../shared/ordin-usage';
import { passRequest } from '../models/pass-request';

/**
 * Counts the tokens and audio each provider reports back, per matter, kind of
 * work and model, so counsel can see what cloud work costs. Only counts are
 * kept: never prompts, replies, keys or file names.
 */
type Context = { projectId?: string; job: UsageJob };
const context = new AsyncLocalStorage<Context>();

/** Runs `operation` with its provider requests counted under this matter and job. */
export function withUsage<T>(value: Context, operation: () => T): T {
  return context.run(value, operation);
}
/** The kind of work the current provider request is for, if it is counted. */
export function currentUsageJob(): UsageJob | undefined {
  return context.getStore()?.job;
}

type Stored = {
  version: 1;
  preparationLimit?: number;
  since: string;
  reserved?: Record<string, { projectId: string; amount: number }>;
  /** projectId ('' for none) → job → "provider:model" → tally */
  projects: Record<
    string,
    Partial<Record<UsageJob, Record<string, UsageTally>>>
  >;
};

let file: string | undefined;
let stored: Stored | undefined;
let unreadable = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(projectId: string) => void>();

function fresh(): Stored {
  return { version: 1, since: new Date().toISOString(), projects: {} };
}
function validUsage(data: Stored) {
  const map = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  const count = (n: number) => Number.isFinite(n) && n >= 0;
  return (
    data?.version === 1 &&
    map(data.projects) &&
    (data.preparationLimit === undefined ||
      validLimit(data.preparationLimit)) &&
    (data.reserved === undefined ||
      (map(data.reserved) &&
        Object.values(data.reserved).every(
          hold => typeof hold?.projectId === 'string' && count(hold.amount)
        ))) &&
    Object.values(data.projects).every(
      jobs =>
        map(jobs) &&
        Object.values(jobs).every(
          models =>
            map(models) &&
            Object.values(models).every(
              t =>
                map(t) &&
                Object.keys(emptyTally()).every(field =>
                  count(t[field as keyof UsageTally] as number)
                ) &&
                Object.values(t).every(count)
            )
        )
    )
  );
}
function load(): Stored {
  if (stored) return stored;
  try {
    const value = file ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    unreadable = !!file && !validUsage(value);
    stored = unreadable || !value ? fresh() : (value as Stored);
  } catch (error) {
    unreadable = (error as NodeJS.ErrnoException).code !== 'ENOENT';
    stored = fresh();
  }
  return stored;
}
function persist() {
  if (!file || !stored) return true;
  if (unreadable) return false;
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(stored), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Where the counts live; call once at startup. Tests pass a temp file. */
export function configureUsage(path: string | undefined) {
  if (timer) clearTimeout(timer);
  timer = undefined;
  file = path;
  stored = undefined;
  unreadable = false;
}
export function onUsage(listener: (projectId: string) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function recordUsage(
  provider: string,
  model: string,
  counts: Partial<UsageTally>,
  at: Context | undefined = context.getStore()
) {
  if (!model) return;
  const projectId = at?.projectId ?? '';
  const job = at?.job ?? 'other';
  const data = load();
  if (Object.hasOwn(Object.prototype, projectId)) return;
  const jobs = (data.projects[projectId] ??= {});
  const models = (jobs[job] ??= {});
  const key = provider + ':' + model;
  const tally = (models[key] ??= emptyTally());
  // Settle each request separately. A single reported amount must never
  // replace estimates for earlier or later calls, even after a restart.
  const priorCost = tallyCost(provider, model, tally);
  const priorMissing =
    tally.unpriced ?? (priorCost === undefined ? tally.requests : 0);
  const delta = emptyTally();
  delta.requests = 1;
  tally.requests += 1;
  for (const field of [
    'input',
    'cachedInput',
    'cacheWrite',
    'cacheWriteHour',
    'output',
    'audioInput',
    'audioSeconds',
  ] as const) {
    const value = Number(counts[field] ?? 0);
    if (Number.isFinite(value) && value > 0) {
      delta[field] = value;
      tally[field] = (tally[field] ?? 0) + value;
    }
  }
  const reported = counts.reportedCost;
  // A zero cash charge on Token Pass does not establish zero credit use.
  if (
    typeof reported === 'number' &&
    Number.isFinite(reported) &&
    reported >= 0 &&
    (provider !== 'vercel-pass' || reported > 0)
  ) {
    delta.reportedCost = reported;
    tally.reportedCost = (tally.reportedCost ?? 0) + reported;
  }
  const cost = tallyCost(provider, model, delta);
  tally.pricedTotal = (priorCost ?? 0) + (cost ?? 0);
  tally.unpriced = priorMissing + Number(cost === undefined);
  if (!timer)
    timer = setTimeout(() => {
      timer = undefined;
      persist();
    }, 2000);
  for (const listener of listeners) listener(projectId);
}

export function flushUsage() {
  if (timer) clearTimeout(timer);
  timer = undefined;
  persist();
}

function lines(
  jobs: Partial<Record<UsageJob, Record<string, UsageTally>>>
): UsageLine[] {
  const result: UsageLine[] = [];
  for (const [job, models] of Object.entries(jobs) as [
    UsageJob,
    Record<string, UsageTally>,
  ][])
    for (const [key, tally] of Object.entries(models)) {
      const separator = key.indexOf(':');
      const provider = key.slice(0, separator);
      const model = key.slice(separator + 1);
      result.push({
        job,
        provider,
        model,
        requests: tally.requests,
        input: tally.input,
        cachedInput: tally.cachedInput,
        cacheWrite: tally.cacheWrite,
        output: tally.output,
        audioSeconds: tally.audioSeconds,
        unpriced: tally.unpriced,
        cost: tallyCost(provider, model, tally),
      });
    }
  return result;
}
function total(items: UsageLine[]) {
  let cost = 0;
  let unpriced = 0;
  for (const item of items) {
    unpriced += item.unpriced ?? (item.cost === undefined ? item.requests : 0);
    cost += item.cost ?? 0;
  }
  return { cost, unpriced };
}

/** Totals for one matter, or across every matter when projectId is omitted. */
export function usageSummary(projectId?: string): UsageSummary {
  const data = load();
  const items =
    projectId === undefined
      ? Object.values(data.projects).flatMap(lines)
      : lines(
          Object.hasOwn(data.projects, projectId)
            ? data.projects[projectId]
            : {}
        );
  const reserved = Object.values(data.reserved ?? {}).reduce(
    (sum, hold) =>
      projectId === undefined || projectId === hold.projectId
        ? sum + hold.amount
        : sum,
    0
  );
  return {
    since: data.since,
    ...(data.preparationLimit
      ? { preparationLimit: data.preparationLimit }
      : {}),
    ...(unreadable ? { unreadable: true } : {}),
    lines: items,
    ...total(items),
    ...(reserved ? { reserved } : {}),
  };
}

// Provider responses ------------------------------------------------------

function record(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, any>)
    : {};
}
function number(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Reads the counts an OpenAI-style or Gemini response reports. */
export function responseCounts(
  provider: string,
  body: unknown
): Partial<UsageTally> | undefined {
  const data = record(body);
  if (provider === 'gemini') {
    const usage = record(data.usageMetadata);
    if (!Object.keys(usage).length) return undefined;
    const audio = Array.isArray(usage.promptTokensDetails)
      ? usage.promptTokensDetails
          .filter((item: unknown) => record(item).modality === 'AUDIO')
          .reduce(
            (sum: number, item: unknown) =>
              sum + number(record(item).tokenCount),
            0
          )
      : 0;
    return {
      input: number(usage.promptTokenCount),
      cachedInput: number(usage.cachedContentTokenCount),
      output:
        number(usage.candidatesTokenCount) + number(usage.thoughtsTokenCount),
      audioInput: audio,
    };
  }
  const usage = record(data.usage);
  if (provider === 'anthropic') {
    if (!Object.keys(usage).length) return undefined;
    // Claude reports cache reads and writes apart from the other input.
    const cached = number(usage.cache_read_input_tokens);
    const creation = record(usage.cache_creation);
    const hour = number(creation.ephemeral_1h_input_tokens);
    const writes = Math.max(
      number(usage.cache_creation_input_tokens),
      hour + number(creation.ephemeral_5m_input_tokens)
    );
    return {
      input: number(usage.input_tokens) + cached + writes,
      cachedInput: cached,
      ...(writes ? { cacheWrite: writes } : {}),
      ...(hour ? { cacheWriteHour: hour } : {}),
      output: number(usage.output_tokens),
    };
  }
  if (Object.keys(usage).length) {
    if (usage.type === 'duration')
      return { audioSeconds: number(usage.seconds) };
    const input = number(usage.prompt_tokens ?? usage.input_tokens);
    const output = number(usage.completion_tokens ?? usage.output_tokens);
    const details = record(
      usage.prompt_tokens_details ??
        usage.input_tokens_details ??
        usage.input_token_details
    );
    return {
      input,
      output,
      cachedInput: number(
        details.cached_tokens ?? usage.prompt_cache_hit_tokens
      ),
      ...(number(details.cache_write_tokens)
        ? { cacheWrite: number(details.cache_write_tokens) }
        : {}),
      audioInput: number(details.audio_tokens),
      // OpenRouter's speech replies give the recording's length.
      ...(typeof usage.seconds === 'number'
        ? { audioSeconds: number(usage.seconds) }
        : {}),
      // OpenRouter reports what each request cost.
      ...(typeof usage.cost === 'number' && Number.isFinite(usage.cost)
        ? { reportedCost: usage.cost }
        : {}),
    };
  }
  // whisper-1 reports only the audio's length.
  if (typeof data.duration === 'number') return { audioSeconds: data.duration };
  // The gateway's transcription route does the same under another name.
  if (provider === 'vercel' && typeof data.durationInSeconds === 'number')
    return { audioSeconds: data.durationInSeconds };
  return undefined;
}

function validLimit(value: unknown): value is number {
  return (MATTER_LIMITS as readonly unknown[]).includes(value);
}

// This is an explicit local opt-in. Retired settings in old evidence profiles
// cannot activate a limit. Changing it never changes any sharing preferences.
export function setPreparationLimit(value: unknown) {
  if (!validLimit(value)) return false;
  const data = load();
  if (unreadable) return false;
  const prior = data.preparationLimit;
  data.preparationLimit = value;
  if (!persist()) {
    data.preparationLimit = prior;
    return false;
  }
  for (const listener of listeners) listener('');
  return true;
}

let readLimit: (() => number) | undefined;
const matterLimit = () => readLimit?.() ?? load().preparationLimit ?? 0;
/** Where the per-matter limit for automatic preparation is read from. */
export function configureMatterLimit(read?: () => number) {
  readLimit = read;
}
const limitedJobs = new Set<UsageJob>(['pictures', 'recordings', 'overview']);

/**
 * The provider a request goes to and the limit, in dollars, that its matter
 * has reached, when this is automatic preparation for a matter at or over
 * its limit. Chat and research are never limited: counsel asked for them.
 */
export function reachedMatterLimit(
  input: string
): { provider: string; limit: number } | undefined {
  const at = context.getStore();
  if (!at?.projectId || !limitedJobs.has(at.job)) return undefined;
  let provider: string | undefined;
  try {
    provider = providerHosts[new URL(input).host];
  } catch {
    return undefined;
  }
  if (!provider) return undefined;
  let limit = 0;
  try {
    limit = matterLimit();
  } catch {
    return undefined;
  }
  if (!(limit > 0)) return undefined;
  const summary = usageSummary(at.projectId);
  return unreadable || summary.cost + (summary.reserved ?? 0) >= limit
    ? { provider, limit }
    : undefined;
}

const providerHosts: Record<string, string> = {
  'api.openai.com': 'openai',
  'generativelanguage.googleapis.com': 'gemini',
  'api.groq.com': 'groq',
  'openrouter.ai': 'openrouter',
  'api.mistral.ai': 'mistral',
  'api.deepseek.com': 'deepseek',
  'api.anthropic.com': 'anthropic',
  // Both gateway lists use one key and one account, so they are counted
  // together.
  'ai-gateway.vercel.sh': 'vercel',
};

function requestModel(provider: string, url: URL, body: unknown) {
  if (provider === 'gemini') {
    const match = /\/models\/([^/:]+):/.exec(url.pathname);
    return match ? decodeURIComponent(match[1]) : '';
  }
  if (typeof body === 'string') {
    try {
      const model = JSON.parse(body)?.model;
      return typeof model === 'string' ? model : '';
    } catch {
      return '';
    }
  }
  if (body instanceof FormData) {
    const model = body.get('model');
    return typeof model === 'string' ? model : '';
  }
  return '';
}

/**
 * Counts a finished provider response without delaying it. Called by the
 * shared network function for every request; anything that is not a
 * provider's model response is ignored. `hostOverride` lets loopback tests
 * stand in for a provider.
 */
export function meterResponse(
  input: string,
  init: RequestInit | undefined,
  response: Response,
  hostOverride?: string
) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return;
  }
  const provider = hostOverride ?? providerHosts[url.host];
  if (!provider || !response.ok || (init?.method ?? 'GET') === 'GET') return;
  const model =
    requestModel(provider, url, init?.body) ||
    // The gateway's transcription route names its model in a header.
    (provider === 'vercel'
      ? (new Headers(init?.headers).get('ai-model-id') ?? '')
      : '');
  if (!model) return;
  const at = context.getStore();
  return response
    .clone()
    .json()
    .then(body => {
      const counts = responseCounts(provider, body);
      // Eligibility alone does not establish which route served the request.
      if (
        !counts ||
        (!counts.input &&
          !counts.output &&
          !counts.audioSeconds &&
          !counts.reportedCost)
      )
        return false;
      recordUsage(
        provider === 'vercel' && passRequest(init?.body)
          ? 'vercel-pass'
          : provider,
        model,
        counts,
        at
      );
      return true;
    })
    .catch(() => false);
}

// A conservative estimate for concurrent automatic work. A reservation is
// durable before any bytes leave the process. Provider usage replaces it
// after a response. Interrupted submissions retain their estimate separately.
export function reserveMatterBudget(input: string, init?: RequestInit) {
  const at = context.getStore();
  if (
    !at?.projectId ||
    !limitedJobs.has(at.job) ||
    init?.method?.toUpperCase() !== 'POST'
  )
    return;
  const url = new URL(input);
  const provider = providerHosts[url.host];
  if (!provider) return;
  const limit = matterLimit();
  if (unreadable)
    return {
      denied: { provider, limit },
      reason:
        'The usage history could not be read. Restore it before continuing automatic preparation.',
    };
  if (!(limit > 0)) return;
  const model =
    requestModel(provider, url, init.body) ||
    new Headers(init.headers).get('ai-model-id') ||
    '';
  const route =
    provider === 'vercel' && passRequest(init.body) ? 'vercel-pass' : provider;
  const price = modelPrice(route, model);
  const denied = { provider, limit };
  if (!price)
    return {
      denied,
      reason:
        'This model has no known price. Choose a priced model to stay within the matter limit.',
    };
  let amount: number;
  if (at.job === 'recordings' && price.perMinute) {
    const upload =
      init.body instanceof FormData ? init.body.get('file') : undefined;
    const minutes =
      upload instanceof Blob ? Math.ceil(upload.size / 32000) / 60 : 5;
    amount = minutes * price.perMinute;
  } else {
    let outputs = 8192,
      images = 0,
      text = 0;
    if (typeof init.body === 'string') {
      const request = JSON.parse(init.body);
      outputs = Number(
        request.max_tokens ??
          request.max_completion_tokens ??
          request.generationConfig?.maxOutputTokens ??
          outputs
      );
      // Only remove bytes on actual media fields. Long unbroken text can
      // look like base64, but still consumes text tokens.
      const compact = JSON.stringify(request, (key, value) => {
        if (
          typeof value === 'string' &&
          ((key === 'url' && value.startsWith('data:image/')) ||
            (key === 'data' &&
              value.length > 1024 &&
              /^[A-Za-z0-9+/=]+$/.test(value)))
        ) {
          images++;
          return '';
        }
        return value;
      });
      text = Buffer.byteLength(compact);
    }
    const tokens = text + images * 4096 + (at.job === 'recordings' ? 9600 : 0);
    const tier = modelPrice(route, model, tokens) ?? price;
    const writeRate =
      typeof init.body === 'string' && init.body.includes('"cache_control"')
        ? init.body.includes('"1h"')
          ? 2
          : 1.25
        : 1;
    amount =
      (tokens * Math.max(tier.input * writeRate, tier.audioInput ?? 0) +
        outputs * tier.output) /
      1e6;
  }
  const summary = usageSummary(at.projectId);
  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    summary.cost + (summary.reserved ?? 0) + amount > limit
  )
    return {
      denied,
      reason:
        'The next request could exceed the $' +
        limit +
        ' matter limit, including pending or interrupted requests. Check usage and resume when there is room.',
    };
  const holds = (load().reserved ??= {});
  const id = randomUUID();
  holds[id] = { projectId: at.projectId, amount };
  if (!persist()) {
    delete holds[id];
    return {
      denied,
      reason:
        'Could not save the spending estimate. Check disk space and profile access before resuming.',
    };
  }
  const projectId = at.projectId;
  for (const listener of listeners) listener(projectId);
  return {
    release: () => {
      delete holds[id];
      persist();
      for (const listener of listeners) listener(projectId);
    },
  };
}
