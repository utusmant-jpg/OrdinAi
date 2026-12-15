import { z } from 'zod';

export const supportedClient = z.enum([
  'web',
  'ordin',
  'ordin-canary',
  'ordin-beta',
  'ordin-internal',
  ...(BUILD_CONFIG.debug ? ['ordin-dev'] : []),
]);
