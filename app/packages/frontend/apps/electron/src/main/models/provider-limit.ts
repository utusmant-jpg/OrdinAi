import { type ProviderId, providerName } from '../../shared/ordin-models';
import { currentUsageJob } from '../usage/meter';
import { ModelError } from './model-error';

/** What each kind of work is called, and where counsel changes its model. */
const limitedWork: Record<string, { work: string; setting: string }> = {
  chat: { work: 'Chat', setting: 'the chat model' },
  research: { work: 'Legal research', setting: 'the chat model' },
  pictures: {
    work: 'Reading photos, video frames and scanned pages',
    setting: 'the Pictures and video model',
  },
  recordings: {
    work: 'Transcribing recordings',
    setting: 'the Recordings model',
  },
  overview: {
    work: 'The case overview',
    setting: 'the Case overview model',
  },
  files: {
    work: 'Reading each file',
    setting: 'the Reading each file model',
  },
};
/**
 * The sentence for a provider limit, naming the work that stopped, the
 * account and the model, so counsel knows which key or setting to fix.
 */
export function providerLimitMessage(
  provider: ProviderId,
  quota: boolean,
  model?: string,
  job = currentUsageJob()
) {
  const name = providerName(provider);
  const where = job ? limitedWork[job] : undefined;
  if (quota && (job === 'recordings' || job === 'pictures')) {
    const field = job === 'recordings' ? 'Transcription' : 'Documents & images';
    const cause =
      provider === 'vercel-pass'
        ? 'Token Pass credit is used up.'
        : 'Check the account balance or spending limit.';
    return (
      field +
      ' paused for ' +
      (model ? model + ' on ' : '') +
      name +
      '. ' +
      cause +
      ' To switch models, open Settings › Evidence › ' +
      field +
      '.'
    );
  }
  const which = model ? ' (model ' + model + ')' : '';
  if (!quota)
    return (
      name +
      ' asked Ordin to slow down' +
      (where ? ' while ' + where.work.toLowerCase() : '') +
      which +
      '. Try again later.'
    );
  const account =
    provider === 'vercel-pass'
      ? 'Your Vercel Token Pass credit is used up'
      : 'Your ' + name + ' account is out of credit or over its spending limit';
  return (
    (where ? where.work + ' stopped. ' : '') +
    account +
    which +
    '. ' +
    (provider === 'vercel-pass'
      ? 'Wait for the pass to reset, add AI Gateway credit in Vercel'
      : 'Add credit or raise the limit in your ' + name + ' account') +
    (where
      ? ', or choose another provider for ' +
        where.setting +
        ' in Settings › Models'
      : '') +
    '. Ordin continues where it stopped.'
  );
}

/**
 * A provider answered 429 or 402. `quota` means the account is out of credit or
 * over its spending limit, which only counsel's account owner can change;
 * otherwise it asked for requests to slow down for `retryAfterMs`.
 */
export class ProviderLimitError extends ModelError {
  constructor(
    readonly provider: ProviderId,
    readonly quota: boolean,
    readonly retryAfterMs: number,
    readonly model?: string,
    job = currentUsageJob()
  ) {
    super(providerLimitMessage(provider, quota, model, job));
  }
}
/** Retry-After may be seconds or an HTTP date. Some APIs send milliseconds. */
export function retryDelay(headers: Headers, now = Date.now()) {
  const raw = headers.get('retry-after');
  const ms = Number(headers.get('retry-after-ms'));
  const seconds = Number(raw);
  const delay =
    raw && !Number.isFinite(seconds) ? Date.parse(raw) - now : seconds * 1000;
  return Math.min(
    2_147_483_647,
    Math.max(
      0,
      Number.isFinite(ms) ? ms : 0,
      Number.isFinite(delay) ? delay : 0
    )
  );
}

export async function providerLimit(
  provider: ProviderId,
  response: Response,
  model?: string,
  job = currentUsageJob()
): Promise<ProviderLimitError> {
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  const error = body && typeof body === 'object' ? (body as any).error : null;
  const detail = [error?.type, error?.code, error?.status, error?.message]
    .filter(value => typeof value === 'string')
    .join(' ');
  // 402 Payment Required: out of credit (OpenRouter answers this way).
  const quota =
    response.status === 402 ||
    (/insufficient_quota|spend_limit|billing|quota exceeded|exceeded your current quota|credit/i.test(
      detail
    ) &&
      !/per minute|rate limit|requests per/i.test(detail));
  const retryAfterMs = retryDelay(response.headers);
  return new ProviderLimitError(provider, quota, retryAfterMs, model, job);
}
