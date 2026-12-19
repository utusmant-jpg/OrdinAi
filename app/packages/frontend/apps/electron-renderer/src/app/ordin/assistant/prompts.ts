import { starterPrompt } from '@affine/electron/ordin-starter-prompts';

export function quickActionPrompt(label: string): string {
  return starterPrompt(label);
}
