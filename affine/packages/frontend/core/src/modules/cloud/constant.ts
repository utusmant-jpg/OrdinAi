import { ServerDeploymentType, ServerFeature } from '@affine/graphql';

import { DEFAULT_SELF_HOSTED_SERVER_NAME } from './server-name';
import type { ServerConfig, ServerMetadata } from './types';

export const isOfflineDesktop =
  BUILD_CONFIG.isElectron && !BUILD_CONFIG.ordinServerUrl;

export const BUILD_IN_SERVERS: (ServerMetadata & { config: ServerConfig })[] = [
  {
    // Existing workspace records refer to this stable server ID.
    id: 'affine-cloud',
    baseUrl: BUILD_CONFIG.ordinServerUrl || location.origin,
    config: {
      serverName: DEFAULT_SELF_HOSTED_SERVER_NAME,
      type: ServerDeploymentType.Selfhosted,
      features: [ServerFeature.LocalWorkspace],
      oauthProviders: [],
      credentialsRequirement: { password: { minLength: 8, maxLength: 32 } },
    },
  },
];
