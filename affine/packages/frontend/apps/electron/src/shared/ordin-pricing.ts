/**
 * Published list prices, in US dollars, used only to estimate what Ordin's
 * cloud work costs. The provider's own bill is final: prices change, and a
 * model missing here is shown as "not estimated" rather than guessed.
 */
export type ModelPrice = {
  /** Per million input tokens (text, images and video frames). */
  input: number;
  /** Per million input tokens served from the provider's prompt cache. */
  cachedInput?: number;
  /** Per million output tokens, reasoning included. */
  output: number;
  /** Per million audio input tokens, where the provider prices audio apart. */
  audioInput?: number;
  /** Per minute of audio, for speech models billed by duration. */
  perMinute?: number;
};

/** Token and duration counts read from provider responses. */
export type UsageTally = {
  requests: number;
  input: number;
  cachedInput: number;
  /** Cache writes are included in input. The one-hour subset has its own rate. */
  cacheWrite?: number;
  cacheWriteHour?: number;
  /** Running estimates priced per request, before aggregating different tiers. */
  pricedTotal?: number;
  unpriced?: number;
  output: number;
  audioInput: number;
  audioSeconds: number;
  /** US dollars the provider itself reported (OpenRouter does). */
  reportedCost?: number;
};

export function emptyTally(): UsageTally {
  return {
    requests: 0,
    input: 0,
    cachedInput: 0,
    output: 0,
    audioInput: 0,
    audioSeconds: 0,
  };
}

const openAi: [RegExp, ModelPrice][] = [
  [/^gpt-6\.2-astra$/, { input: 8, cachedInput: 0.4, output: 40 }],
  [/^gpt-6\.2-sol$/, { input: 2, cachedInput: 0.1, output: 10 }],
  [/^gpt-6\.1-sol$/, { input: 2, cachedInput: 0.2, output: 10 }],
  [/^gpt-6\.1-terra$/, { input: 1, cachedInput: 0.1, output: 5 }],
  [/^gpt-6-luna$/, { input: 0.1, cachedInput: 0.01, output: 0.5 }],
  [/^o3$/, { input: 2, cachedInput: 0.5, output: 8 }],
  [/^gpt-5\.6-sol$/, { input: 5, cachedInput: 0.5, output: 30 }],
  [/^gpt-5\.6-terra$/, { input: 2, cachedInput: 0.2, output: 12 }],
  [/^gpt-5\.6-luna$/, { input: 0.2, cachedInput: 0.02, output: 1.2 }],
  [/^gpt-5\.5$/, { input: 5, cachedInput: 0.5, output: 30 }],
  [/^gpt-5\.4$/, { input: 2.5, cachedInput: 0.25, output: 15 }],
  [/^gpt-5\.4-mini$/, { input: 0.75, cachedInput: 0.075, output: 4.5 }],
  [/^gpt-5\.4-nano$/, { input: 0.2, cachedInput: 0.02, output: 1.25 }],
  [/^gpt-5\.2$/, { input: 1.75, cachedInput: 0.175, output: 14 }],
  [/^gpt-5(?:\.1)?$/, { input: 1.25, cachedInput: 0.125, output: 10 }],
  [/^gpt-5-mini$/, { input: 0.25, cachedInput: 0.025, output: 2 }],
  [/^gpt-5-nano$/, { input: 0.05, cachedInput: 0.005, output: 0.4 }],
  [/^gpt-4\.1$/, { input: 2, cachedInput: 0.5, output: 8 }],
  [/^gpt-4\.1-mini$/, { input: 0.4, cachedInput: 0.1, output: 1.6 }],
  [/^gpt-4\.1-nano$/, { input: 0.1, cachedInput: 0.025, output: 0.4 }],
  [/^gpt-4o$/, { input: 2.5, cachedInput: 1.25, output: 10 }],
  [/^gpt-4o-mini$/, { input: 0.15, cachedInput: 0.075, output: 0.6 }],
  [/^whisper-1$/, { input: 0, output: 0, perMinute: 0.006 }],
  [
    /^gpt-4o-transcribe$/,
    { input: 2.5, audioInput: 6, output: 10, perMinute: 0.006 },
  ],
  [
    /^gpt-4o-mini-transcribe$/,
    { input: 1.25, audioInput: 3, output: 5, perMinute: 0.003 },
  ],
];
const others: Record<string, [RegExp, ModelPrice][]> = {
  // Claude: Haiku 5.5's price is for prompts up to 100,000 tokens, which
  // covers frames, photos, pages and overview batches.
  anthropic: [
    [/^claude-haiku-5-5$/, { input: 0.1, cachedInput: 0.01, output: 0.5 }],
    [/^claude-haiku-4-5$/, { input: 1, cachedInput: 0.1, output: 5 }],
    [/^claude-sonnet-5-5$/, { input: 2, cachedInput: 0.1, output: 10 }],
    [/^claude-sonnet-5$/, { input: 2, cachedInput: 0.2, output: 10 }],
    [/^claude-sonnet-4-[56]$/, { input: 3, cachedInput: 0.3, output: 15 }],
    [/^claude-opus-5-5$/, { input: 4, cachedInput: 0.2, output: 20 }],
    [/^claude-opus-(?:5|4-[5-8])$/, { input: 5, cachedInput: 0.5, output: 25 }],
    [/^claude-fable-5-2$/, { input: 8, cachedInput: 0.2, output: 40 }],
    [/^claude-fable-5-1$/, { input: 10, cachedInput: 0.25, output: 50 }],
    [/^claude-fable-5$/, { input: 10, cachedInput: 1, output: 50 }],
  ],
  groq: [
    [/^whisper-large-v3-turbo$/, { input: 0, output: 0, perMinute: 0.04 / 60 }],
    [/^whisper-large-v3$/, { input: 0, output: 0, perMinute: 0.111 / 60 }],
  ],
  mistral: [
    [
      /^voxtral-mini-(?:latest|transcribe)/,
      { input: 0, output: 0, perMinute: 0.001 },
    ],
  ],
  // OpenRouter's own speech prices; its other models cost what their maker
  // charges, so they are looked up in that maker's table.
  openrouter: [
    [
      /^openai\/whisper-large-v3-turbo$/,
      { input: 0, output: 0, perMinute: 0.012 / 60 },
    ],
    [
      /^openai\/whisper-large-v3$/,
      { input: 0, output: 0, perMinute: 0.027 / 60 },
    ],
    [/^openai\/whisper-1$/, { input: 0, output: 0, perMinute: 0.006 }],
    [
      /^mistralai\/voxtral-mini-transcribe-3/,
      { input: 0, output: 0, perMinute: 0.0035 },
    ],
    [
      /^mistralai\/voxtral-mini-transcribe$/,
      { input: 0, output: 0, perMinute: 0.003 },
    ],
  ],
};

/**
 * "openai/gpt-6-luna" on OpenRouter or Vercel AI Gateway → OpenAI's
 * "gpt-6-luna".
 */
function openRouterMaker(model: string) {
  const id = model.replace(/^~/, '').replace(/:[\w-]+$/, '');
  const slash = id.indexOf('/');
  if (slash < 0) return undefined;
  const maker = id.slice(0, slash);
  const name = id.slice(slash + 1);
  if (maker === 'openai') return { provider: 'openai', model: name };
  if (maker === 'google') return { provider: 'gemini', model: name };
  if (maker === 'anthropic')
    return { provider: 'anthropic', model: name.replace(/\./g, '-') };
  return undefined;
}
const gemini: [RegExp, ModelPrice][] = [
  [
    /^gemini-2\.5-flash-lite$/,
    { input: 0.1, cachedInput: 0.025, output: 0.4, audioInput: 0.3 },
  ],
  [
    /^gemini-2\.5-flash$/,
    { input: 0.3, cachedInput: 0.075, output: 2.5, audioInput: 1 },
  ],
  [/^gemini-2\.5-pro$/, { input: 1.25, cachedInput: 0.31, output: 10 }],
];

/** Strips a dated snapshot suffix: a snapshot costs what its family costs. */
function family(model: string) {
  return model
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/-\d{3,4}$/, '');
}

// AI Gateway standard rates per million tokens, 15 December 2026.
// Pass usage consumes credit at a dollar value. Never show it as free.
// An amount returned for the actual route supersedes the list estimate.
const gatewayRates = new Map<string, ModelPrice>([
  ['moonshotai/kimi-k3', { input: 3, cachedInput: 0.3, output: 15 }],
  ['moonshotai/kimi-k3.1-pro', { input: 2, cachedInput: 0.2, output: 10 }],
  ['zai/glm-5.3', { input: 1.4, cachedInput: 0.14, output: 4.4 }],
  ['zai/glm-5.3-flash', { input: 0.15, cachedInput: 0.03, output: 0.5 }],
  [
    'deepseek/deepseek-v4.1-flash',
    { input: 0.3, cachedInput: 0.007, output: 1.2 },
  ],
  ['amazon/ergo-1.0', { input: 1, cachedInput: 0.03, output: 3 }],
]);

export function modelPrice(
  provider: string,
  model: string,
  requestInput = 0
): ModelPrice | undefined {
  if (
    provider === 'vercel-pass' ||
    provider === 'vercel' ||
    provider === 'vercel-zdr'
  ) {
    const rate = gatewayRates.get(model);
    if (rate || provider === 'vercel-pass') return rate;
  }
  if (
    provider === 'anthropic' &&
    family(model) === 'claude-haiku-5-5' &&
    requestInput > 100_000
  )
    return { input: 0.5, cachedInput: 0.05, output: 2.5 };
  if (
    (provider === 'vercel' || provider === 'vercel-zdr') &&
    model === 'microsoft/mai-transcribe-2.5'
  )
    return { input: 0, output: 0, perMinute: 0.00002778 * 60 };
  const table =
    provider === 'openai'
      ? openAi
      : provider === 'gemini'
        ? gemini
        : (others[provider] ?? []);
  const id = family(model);
  const found = table.find(([pattern]) => pattern.test(id))?.[1];
  if (
    found ||
    (provider !== 'openrouter' &&
      provider !== 'vercel' &&
      provider !== 'vercel-zdr')
  )
    return found;
  const maker = openRouterMaker(model);
  return maker
    ? modelPrice(maker.provider, maker.model, requestInput)
    : undefined;
}

/** Estimated US dollars for a tally, or undefined when the price is unknown. */
export function tallyCost(
  provider: string,
  model: string,
  tally: UsageTally
): number | undefined {
  if (!tally.requests) return 0;
  if (tally.pricedTotal !== undefined)
    return tally.unpriced === tally.requests ? undefined : tally.pricedTotal;
  if (tally.reportedCost !== undefined) return tally.reportedCost;
  // Old aggregate rows lack per-request input lengths. They cannot establish
  // that any request was above the long-context threshold.
  const price = modelPrice(
    provider,
    model,
    tally.requests === 1 ? tally.input : 0
  );
  if (!price) return undefined;
  if (price.perMinute !== undefined && !tally.input && !tally.output)
    return (tally.audioSeconds / 60) * price.perMinute;
  const cached = Math.min(tally.cachedInput, tally.input);
  const audio = Math.min(tally.audioInput, tally.input - cached);
  const text = tally.input - cached - audio;
  const writes = Math.min(tally.cacheWrite ?? 0, text);
  const hour = Math.min(tally.cacheWriteHour ?? 0, writes);
  return (
    ((text + (writes - hour) * 0.25 + hour) * price.input +
      cached * (price.cachedInput ?? price.input) +
      audio * (price.audioInput ?? price.input) +
      tally.output * price.output) /
    1e6
  );
}

/** "$0.42", "under $0.01", for plain-language cost lines. */
export function formatCost(dollars: number) {
  if (dollars <= 0) return '$0.00';
  if (dollars < 0.01) return 'under $0.01';
  return '$' + (dollars < 100 ? dollars.toFixed(2) : Math.round(dollars));
}

/**
 * Rough cost per unit of work, for the hints beside each model choice. The
 * token counts come from measured requests on a real matter: one sampled
 * video frame or photo is about 1,800 input and 150 output tokens; one
 * overview batch is about 4,000 input and 2,300 output tokens and holds about
 * four pages of text, so 1,000 pages take about 250 batches.
 */
export function workEstimate(
  provider: string,
  model: string,
  work: 'frames' | 'overview' | 'audio-hour' | 'file'
): number | undefined {
  const price = modelPrice(provider, model);
  if (!price) return undefined;
  if (work === 'audio-hour')
    return price.perMinute !== undefined
      ? price.perMinute * 60
      : // Gemini bills audio at 32 tokens a second; a transcript is short.
        (3600 * 32 * (price.audioInput ?? price.input)) / 1e6 +
          (12000 * price.output) / 1e6;
  // A file read on its own: a recording's transcript and frame notes or a
  // report's text, about 20,000 tokens, and a cited summary back.
  const [input, output, count] =
    work === 'frames'
      ? [1800, 150, 1000]
      : work === 'file'
        ? [20000, 1200, 100]
        : [4000, 2300, 250];
  return ((input * price.input + output * price.output) / 1e6) * count;
}

/**
 * Estimated dollars to read files of these sizes (characters of saved text)
 * on their own; undefined when the model's price is unknown.
 */
export function fileReadEstimate(
  provider: string,
  model: string,
  characters: number[]
): number | undefined {
  const price = modelPrice(provider, model);
  if (!price) return undefined;
  let dollars = 0;
  for (const size of characters) {
    const parts = Math.max(1, Math.ceil(size / FILE_READ_PART_CHARACTERS));
    const input = size / 4 + parts * 900;
    const output = parts * 1200;
    dollars += (input * price.input + output * price.output) / 1e6;
  }
  return dollars;
}
/** Characters of one file's saved text sent in one request. */
export const FILE_READ_PART_CHARACTERS = 240000;
