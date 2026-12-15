import { useSyncExternalStore } from 'react';

import type { ResearchPlan, ResearchStep } from './types';

/**
 * A research run in progress for a matter. It lives outside the page so
 * counsel can move around the app while it works.
 */
export type ActiveResearch = {
  runId: string;
  plan: ResearchPlan;
  steps: ResearchStep[];
  found: number;
  stop: () => void;
};
const active = new Map<string, ActiveResearch>();
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
export function setActiveResearch(projectId: string, value?: ActiveResearch) {
  if (value) active.set(projectId, value);
  else active.delete(projectId);
  notify();
}
export function updateActiveResearch(
  projectId: string,
  change: (value: ActiveResearch) => ActiveResearch
) {
  const value = active.get(projectId);
  if (!value) return;
  active.set(projectId, change(value));
  notify();
}
export function useActiveResearch(projectId: string | undefined) {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (projectId ? active.get(projectId) : undefined)
  );
}

/** The synchronous guard also covers two clicks before React renders. */
export function activeResearchFor(projectId: string) {
  return active.get(projectId);
}
