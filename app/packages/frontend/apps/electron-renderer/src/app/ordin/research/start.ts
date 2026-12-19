import type { WorkspaceState } from '../workspace-state';
import { type EngineDeps, memoRefs, runResearch, writeMemo } from './engine';
import { saveRun, withLibrary } from './library';
import { researchJobs } from './research-jobs';
import {
  activeResearchFor,
  setActiveResearch,
  updateActiveResearch,
} from './run-store';
import type {
  Authority,
  ResearchPlan,
  ResearchRun,
  ResearchStep,
} from './types';

type Update = (change: (state: WorkspaceState) => WorkspaceState) => void;

/** Research stays tied to its originating matter even after navigation.
 * Stop aborts pending calls while retaining completed work for review. */
export async function startResearch(args: {
  projectId: string;
  plan: ResearchPlan;
  update: Update;
  model?: EngineDeps['model'];
}) {
  const research = window.ordinResearch;
  if (!research || activeResearchFor(args.projectId)) return;
  const runId = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const steps: ResearchStep[] = [];
  const onStep = (step: ResearchStep) => {
    const at = steps.findIndex(item => item.id === step.id);
    if (at >= 0) steps[at] = step;
    else steps.push(step);
    updateActiveResearch(args.projectId, value =>
      value.runId !== runId
        ? value
        : {
            ...value,
            steps: [...steps],
          }
    );
  };
  setActiveResearch(args.projectId, {
    runId,
    plan: args.plan,
    steps: [],
    found: 0,
    stop: () => {
      if (signal.aborted) return;
      controller.abort();
      onStep({ id: 'stop', label: 'Stopping…', status: 'running' });
    },
  });
  let run: ResearchRun = {
    id: runId,
    createdAt: Date.now(),
    plan: args.plan,
    steps,
    found: [],
    gaps: [],
    status: 'failed',
  };
  let authorities: Authority[] = [];
  const deps: EngineDeps = {
    research,
    model: args.model,
    projectId: args.projectId,
    signal,
    isActive: () => !signal.aborted,
    onStep,
    onFound: found =>
      updateActiveResearch(args.projectId, value =>
        value.runId === runId ? { ...value, found } : value
      ),
    onAuthorities: list => {
      authorities = list;
    },
  };
  try {
    const result = await runResearch(args.plan, deps);
    authorities = result.authorities;
    run.gaps = result.gaps;
    if (result.background.length) run.background = result.background;
    const timedOut = result.gaps.some(note =>
      note.startsWith('Research reached its time limit')
    );
    if (authorities.length && !signal.aborted && !timedOut) {
      const id = 'memo';
      onStep({ id, label: 'Writing the memo', status: 'running' });
      const memoJobs = researchJobs(deps);
      try {
        const written = await writeMemo(
          args.plan,
          authorities,
          result.gaps,
          memoJobs.deps.model,
          result.background
        );
        run.gaps.push(...memoJobs.notices);
        if (!signal.aborted) {
          run.memo = written.memo;
          const refs = memoRefs(authorities);
          for (const item of authorities) {
            const use = written.uses.get(refs.get(item.key) ?? '');
            if (use?.posture) item.posture = use.posture;
            if (use?.use) item.use = use.use;
          }
          onStep({ id, label: 'Writing the memo', status: 'done' });
        }
      } finally {
        memoJobs.close();
      }
    }
    const failed =
      !authorities.length &&
      !result.background.some(page => page.used) &&
      (timedOut ||
        steps.some(step => step.status === 'failed') ||
        !steps.length);
    run.status = failed ? 'failed' : 'done';
    if (failed)
      run.error =
        'Research could not retrieve a usable source. Check the gaps and retry.';
  } catch {
    run.status = 'failed';
    run.error = 'Research stopped unexpectedly. Completed results were kept.';
  } finally {
    if (signal.aborted) {
      run.status = 'stopped';
      delete run.error;
    }
    run.steps = steps
      .filter(step => step.id !== 'stop')
      .map(step =>
        step.status === 'running' ? { ...step, status: 'skipped' } : step
      );
    run.found = authorities.map(item => item.key);
    try {
      args.update(state =>
        withLibrary(state, args.projectId, library =>
          saveRun(library, run, authorities)
        )
      );
    } finally {
      if (activeResearchFor(args.projectId)?.runId === runId)
        setActiveResearch(args.projectId);
    }
  }
  return run;
}
