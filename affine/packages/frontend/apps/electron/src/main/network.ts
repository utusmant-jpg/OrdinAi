import type { ProviderId } from '../shared/ordin-models';
import { checkPassCredit, passRequest } from './models/pass-request';
import { ModelAccessError } from './models/provider';
import { MatterLimitError } from './usage/matter-limit';
import {
  meterResponse,
  reachedMatterLimit,
  reserveMatterBudget,
} from './usage/meter';

/**
 * Outbound requests for providers and public research sources.
 *
 * Electron's `net.fetch` uses Chromium's network stack, so it follows the
 * computer's proxy settings (including PAC files) and trusts certificates the
 * firm installed in the system store. Node's built-in `fetch` ignores both,
 * which made connections fail behind firm proxies with a generic error.
 *
 * Electron is loaded on first use so modules that only receive this as a
 * default transport stay importable in tests.
 */
export const systemFetch: typeof fetch = async (input, init) => {
  const url =
    input instanceof URL
      ? input.toString()
      : typeof input === 'string'
        ? input
        : input.url;
  const reached = reachedMatterLimit(url);
  if (reached)
    throw new MatterLimitError(reached.provider as ProviderId, reached.limit);
  init?.signal?.throwIfAborted();
  if (
    url.startsWith('https://ai-gateway.vercel.sh/') &&
    passRequest(init?.body)
  ) {
    const { net } = await import('electron');
    const reason = await checkPassCredit(
      new Headers(init?.headers).get('authorization'),
      net.fetch.bind(net)
    );
    init?.signal?.throwIfAborted();
    if (reason) throw new ModelAccessError(reason);
  }
  const reservation = reserveMatterBudget(url, init);
  if (reservation?.denied) {
    const error = new MatterLimitError(
      reservation.denied.provider as ProviderId,
      reservation.denied.limit
    );
    if (reservation.reason) error.message = reservation.reason;
    throw error;
  }
  const { net } = await import('electron');
  try {
    const response = await net.fetch(
      input instanceof URL ? url : (input as string | Request),
      init
    );
    const metered = meterResponse(url, init, response);
    if (reservation && (!response.ok || (await metered)))
      reservation.release?.();
    return response;
  } catch (error) {
    // Keep a support trail without headers, keys or request bodies.
    if (!init?.signal?.aborted) {
      const { logger } = await import('./logger');
      let host = 'unknown host';
      try {
        host = new URL(url).host;
      } catch {}
      logger.warn(
        '[network] request to ' + host + ' failed:',
        error instanceof Error ? error.message : String(error)
      );
    }
    throw error;
  }
};
