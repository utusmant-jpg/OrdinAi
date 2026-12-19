import { z } from 'zod';

export const appSchemes = z.enum([
  'ordin',
  'ordin-canary',
  'ordin-beta',
  'ordin-internal',
  'ordin-dev',
]);

export type Scheme = z.infer<typeof appSchemes>;
export type Channel = 'stable' | 'canary' | 'beta' | 'internal';

export const schemeToChannel = {
  ordin: 'stable',
  'ordin-canary': 'canary',
  'ordin-beta': 'beta',
  'ordin-internal': 'internal',
  'ordin-dev': 'canary', // dev does not have a dedicated app. use canary as the placeholder.
} as Record<Scheme, Channel>;

export const channelToScheme = {
  stable: 'ordin',
  canary: BUILD_CONFIG.debug ? 'ordin-dev' : 'ordin-canary',
  beta: 'ordin-beta',
  internal: 'ordin-internal',
} as Record<Channel, Scheme>;

export const appIconMap = {
  stable: '/imgs/app-icon-stable.ico',
  canary: '/imgs/app-icon-canary.ico',
  beta: '/imgs/app-icon-beta.ico',
  internal: '/imgs/app-icon-internal.ico',
} satisfies Record<Channel, string>;

export const appNames = {
  stable: 'Ordin',
  canary: 'Ordin Canary',
  beta: 'Ordin Beta',
  internal: 'Ordin Internal',
} satisfies Record<Channel, string>;

export const appSchemaUrl = z.custom<string>(
  (url: string) => {
    try {
      return appSchemes.safeParse(new URL(url).protocol.replace(':', ''))
        .success;
    } catch {
      return false;
    }
  },
  { message: 'Invalid URL or protocol' }
);
