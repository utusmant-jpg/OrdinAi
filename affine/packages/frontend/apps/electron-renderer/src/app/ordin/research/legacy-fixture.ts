import type { Bot } from '../workspace-state';
export function legacyBots(): Bot[] {
  return [
    { id: 'westlaw', name: 'Westlaw' },
    { id: 'lexis', name: 'Lexis+', provider: 'lexis' },
    { id: 'general', name: 'General' },
  ];
}
