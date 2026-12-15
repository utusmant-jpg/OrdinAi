// Vercel AI Gateway: one key and an OpenAI-format chat endpoint for models
// from many makers, plus a transcription endpoint. The gateway lists every
// model it serves; whether a model has a zero-data-retention route comes from
// its per-model endpoint list. Ordin shows the full list as one provider and
// the zero-data-retention models as a second one that uses the same key.
import { isTokenPassModel } from '../../shared/ordin-models';
import { compatibleSpeech } from '../evidence/catalog';
import { ModelError, type Transport } from './model-error';

const gatewayOrigin = 'https://ai-gateway.vercel.sh/';
export function gatewayUrl(path: string) {
  return gatewayOrigin + path;
}

// Gateway model IDs are creator/model, for example anthropic/claude-sonnet-5.
// Team virtual models use the vmc/ creator.
export function validGatewayModelId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length <= 200 &&
    /^[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(id)
  );
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}
function entries(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function strings(value: unknown) {
  return entries(value).filter(
    (item): item is string => typeof item === 'string'
  );
}

// The gateway's error body is { error: { type } } on the OpenAI-format routes
// and { error, type } elsewhere. Only the type is read, never the text.
async function errorType(response: Response) {
  const body = record(
    await response
      .clone()
      .json()
      .catch(() => null)
  );
  const error = record(body.error);
  const type = typeof error.type === 'string' ? error.type : body.type;
  return typeof type === 'string' ? type : '';
}

/**
 * The error for a request the gateway refused because no provider with a
 * zero-data-retention agreement serves the model; undefined for any other
 * refusal.
 */
export async function noZdrRoute(response: Response) {
  return (await errorType(response)) === 'no_zdr_providers_available'
    ? new ModelError(
        'No zero-data-retention route is available for this model right now. Choose another model from the Vercel AI Gateway (ZDR) list.'
      )
    : undefined;
}

async function gatewayError(response: Response) {
  if (response.status === 401 || response.status === 403)
    return new ModelError(
      'Vercel AI Gateway rejected this key or its permissions. Check the key in the Vercel dashboard.'
    );
  if (response.status === 402)
    return new ModelError(
      'Your Vercel AI Gateway credits or budget are used up. Add credits or raise the budget in Vercel, then try again.'
    );
  if (response.status === 429)
    return new ModelError(
      'Vercel AI Gateway reached a rate limit. Try again in a moment.'
    );
  if (response.status >= 500)
    return new ModelError(
      'Vercel AI Gateway is temporarily unavailable. Try again later.'
    );
  return new ModelError(
    'Vercel AI Gateway could not list its models. Try again later.'
  );
}

async function gatewayGet(
  transport: Transport,
  path: string,
  key: string,
  signal: AbortSignal
) {
  try {
    const response = await transport(gatewayUrl(path), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + key },
      signal,
      redirect: 'error',
    });
    if (!response.ok) throw await gatewayError(response);
    return record(await response.json());
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (signal.aborted)
      throw new ModelError(
        'Vercel AI Gateway took too long to respond. Try again.'
      );
    throw new ModelError(
      'Could not reach Vercel AI Gateway or read its response. Check your connection and try again.'
    );
  }
}

export type GatewayCatalog = {
  /** Chat models, sorted. */
  models: string[];
  /** Chat models that accept images. */
  vision: string[];
  /** Speech-to-text models served by the transcription endpoint. */
  transcription: string[];
  /** Models with at least one zero-data-retention route. */
  zdr: string[];
};

function chatModel(item: Record<string, unknown>, id: string) {
  const type = item.type;
  if (type !== 'language' && type !== 'virtual') return false;
  // Batch variants are billed for deferred processing, not interactive use.
  if (id.endsWith('-batch')) return false;
  const output = strings(record(item.modalities).output);
  return !output.length || output.includes('text');
}
function transcriptionModel(item: Record<string, unknown>, id: string) {
  // Live and realtime variants stream over WebSockets only.
  return item.type === 'transcription' && !/(realtime|live|stream)/.test(id);
}

async function hasZdrRoute(
  transport: Transport,
  key: string,
  id: string,
  signal: AbortSignal
) {
  const [creator, model] = id.split('/');
  try {
    const response = await transport(
      gatewayUrl(
        'v1/models/' +
          encodeURIComponent(creator) +
          '/' +
          encodeURIComponent(model) +
          '/endpoints'
      ),
      {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + key },
        signal,
        redirect: 'error',
      }
    );
    if (!response.ok) return false;
    const body = record(await response.json());
    const endpoints = entries(record(body.data).endpoints ?? body.endpoints);
    return endpoints.some(endpoint => record(endpoint).has_zdr === true);
  } catch {
    return false;
  }
}

export async function discoverGatewayModels(
  transport: Transport,
  key: string
): Promise<GatewayCatalog> {
  const signal = AbortSignal.timeout(20000);
  // The credits route is free and confirms the key before the public list.
  await gatewayGet(transport, 'v1/credits', key, signal);
  const data = await gatewayGet(transport, 'v1/models', key, signal);
  const models: string[] = [];
  const vision: string[] = [];
  const transcription: string[] = [];
  for (const value of entries(data.data)) {
    const item = record(value);
    const id = item.id;
    if (!validGatewayModelId(id)) continue;
    if (transcriptionModel(item, id)) {
      transcription.push(id);
      continue;
    }
    if (!chatModel(item, id)) continue;
    models.push(id);
    const input = strings(record(item.modalities).input);
    if (input.includes('image') || strings(item.tags).includes('vision'))
      vision.push(id);
  }
  if (!models.length)
    throw new ModelError(
      'Vercel AI Gateway listed no chat models for this key. Try again later.'
    );
  // Team virtual models carry their own routing rules, so only public models
  // are checked for a zero-data-retention route.
  const candidates = [...models, ...transcription].filter(
    id => !id.startsWith('vmc/')
  );
  const zdr: string[] = [];
  const lookups = AbortSignal.timeout(60000);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(16, candidates.length) }, async () => {
      while (next < candidates.length && !lookups.aborted) {
        const id = candidates[next++];
        if (await hasZdrRoute(transport, key, id, lookups)) zdr.push(id);
      }
    })
  );
  return {
    models: models.sort(),
    vision: vision.sort(),
    transcription: transcription.sort(),
    zdr: zdr.sort(),
  };
}

/**
 * The chat models and the picture and speech models of one of the two
 * gateway lists: everything, or only models with a zero-data-retention route.
 */
export function gatewayLists(
  catalog: GatewayCatalog,
  list: boolean | 'zdr' | 'pass'
) {
  const zdr = new Set(catalog.zdr);
  const keep = (ids: string[]) =>
    list === true || list === 'zdr'
      ? ids.filter(id => zdr.has(id))
      : list === 'pass'
        ? ids.filter(isTokenPassModel)
        : ids;
  return {
    models: keep(catalog.models),
    // Evidence settings tell a speech model from a picture model by its name,
    // so only speech models with a recognizable name are offered.
    mediaModels: keep([
      ...catalog.vision.filter(id => !compatibleSpeech.test(id)),
      ...catalog.transcription.filter(id => compatibleSpeech.test(id)),
    ]),
  };
}

function newest(models: string[], pattern: RegExp) {
  return models
    .filter(id => pattern.test(id))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
}
/** The gateway speech model Ordin starts with: prefer timed speaker turns. */
export function preferredGatewayTranscription(models: string[]) {
  for (const pattern of [
    /^microsoft\/mai-transcribe-2\.5$/,
    /^mistral\/voxtral-small-transcribe/,
    /^mistral\/voxtral-mini-transcribe/,
    /^openai\/gpt-[\w.-]*transcribe/,
    /^openai\/whisper/,
  ]) {
    const found = newest(models, pattern);
    if (found) return found;
  }
  return '';
}

/**
 * Body fields the gateway reads on a request. Requests from the ZDR list may
 * only be routed to providers with a zero-data-retention agreement.
 * `caching: 'auto'` lets the gateway mark the
 * repeated start of a request (instructions, case packet, earlier steps) as
 * cached, so a case answer that looks again several times pays about a tenth
 * of the price for what it already sent. Media requests (one picture or one
 * stretch of audio each) have nothing repeated to cache and leave it out.
 */
export function gatewayOptions(provider: string, { cache = true } = {}) {
  if (
    provider !== 'vercel' &&
    provider !== 'vercel-zdr' &&
    provider !== 'vercel-pass'
  )
    return {};
  if (!cache && provider === 'vercel') return {};
  return {
    providerOptions: {
      gateway: {
        ...(provider === 'vercel-pass' ? { only: ['token-pass'] } : {}),
        ...(cache ? { caching: 'auto' as const } : {}),
        ...(provider === 'vercel-zdr' ? { zeroDataRetention: true } : {}),
      },
    },
  };
}
