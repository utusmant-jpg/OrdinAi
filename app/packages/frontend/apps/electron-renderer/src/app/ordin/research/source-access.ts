import type { ResearchProvider } from '@affine/electron/ordin-research';

import type { WorkspaceState } from '../workspace-state';

// Only these reserved entries grant source access. A custom agent's preferred
// provider must never re-enable a source the user has turned off or removed.
export const researchSources = [
  { id: 'general', provider: 'courtlistener' },
  { id: 'westlaw', provider: 'westlaw' },
  { id: 'lexis', provider: 'lexis' },
] as const;

export function enabledResearchSources(
  state: Pick<WorkspaceState, 'bots' | 'researchOff'>
): ResearchProvider[] {
  if (state.researchOff) return [];
  return researchSources
    .filter(({ id, provider }) =>
      state.bots.some(
        bot =>
          bot.id === id &&
          !bot.kind &&
          !bot.off &&
          (!bot.provider || bot.provider === provider)
      )
    )
    .map(({ provider }) => provider);
}
