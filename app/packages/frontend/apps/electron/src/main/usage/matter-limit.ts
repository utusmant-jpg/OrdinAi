import type { ProviderId } from '../../shared/ordin-models';
import { ProviderLimitError } from '../models/provider';

/**
 * A matter reached the cloud AI limit counsel set for automatic preparation.
 * It is a spending limit like the provider's own, so preparation and the
 * case overview pause with this sentence instead of marking gaps, and look
 * again later.
 */
export class MatterLimitError extends ProviderLimitError {
  constructor(provider: ProviderId, limit: number) {
    super(provider, true, 0);
    this.message =
      'This matter reached the $' +
      limit +
      ' cloud AI limit set in Settings. Automatic reading is paused. Raise or turn off the limit in Settings › Costs and usage to continue. Chat still works.';
  }
}
