import type { Bot, WorkspaceState } from '../workspace-state';

export const RESEARCH_AGENT = 'research-agent';
export const researchAgent: Bot = {
  id: RESEARCH_AGENT,
  kind: 'research',
  name: 'Research',
  instructions:
    'Find primary authority, check contrary decisions and separate court records from commentary. Explain what remains unverified.',
};
export const EVIDENCE_AGENT = 'evidence-analyst';
export const evidenceAgent: Bot = {
  id: EVIDENCE_AGENT,
  kind: 'agent',
  name: 'Evidence analyst',
  instructions:
    'Analyze the supplied files and case record. Connect observations to the original pages and timestamps. Distinguish statements from observations. Do not look up or invent outside authorities.',
};
export function sourceBot(id: string) {
  return ['general', 'lexis', 'westlaw'].includes(id);
}
export function visibleAgents(
  state: Pick<WorkspaceState, 'bots' | 'researchOff'>
) {
  return [
    evidenceAgent,
    ...state.bots.filter(
      b =>
        !sourceBot(b.id) &&
        !isResearchAgent(b) &&
        b.id !== EVIDENCE_AGENT &&
        !b.off
    ),
  ];
}
export function isResearchAgent(bot: Bot) {
  return bot.id === RESEARCH_AGENT || bot.kind !== 'agent';
}
export function agentNameError(
  name: string,
  state: WorkspaceState,
  id?: string
) {
  const key = name.trim().normalize('NFKC').toLocaleLowerCase();
  if (!key) return 'Give this agent a name.';
  if (key.length > 64 || /[\r\n]/.test(key))
    return 'Use a single line of up to 64 characters.';
  if (
    key === 'assistant' ||
    key === 'research' ||
    key === evidenceAgent.name.toLowerCase() ||
    state.bots.some(
      b =>
        b.id !== id &&
        b.name.trim().normalize('NFKC').toLocaleLowerCase() === key
    )
  )
    return 'Choose a different name. This one is already in use.';
  return undefined;
}

// Keep the original bot ID on retained threads so they can never be
// mistaken for a matter chat or inherited by a new agent with the same name.
export function isDeletedAgent(
  state: Pick<WorkspaceState, 'bots'>,
  id?: string
) {
  return (
    !!id &&
    id !== EVIDENCE_AGENT &&
    (sourceBot(id) || !state.bots.some(b => b.id === id && !isResearchAgent(b)))
  );
}

export function removeCustomAgent(
  state: WorkspaceState,
  id: string
): WorkspaceState {
  if (!id || id === EVIDENCE_AGENT || sourceBot(id) || id === RESEARCH_AGENT)
    return state;
  return { ...state, bots: state.bots.filter(b => b.id !== id) };
}
