import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import { basename, join, parse } from 'node:path';

import type { RecordingTool, ToolJob } from '../../shared/ordin-recordings';
import { recordingKind } from '../../shared/ordin-recordings';
import { ModelError } from '../models/model-error';
import { type RecordingSelection } from './tool-storage';

export function reportName(job: ToolJob) {
  let stem = parse(job.name).name;
  while (Buffer.byteLength(stem) > 210) stem = stem.slice(0, -1);
  return stem + (job.kind === 'audio' ? ' - Transcript' : ' - Video analysis');
}

// Never overwrite an existing document or another report with the same stem.
export async function saveReports(
  jobs: ToolJob[],
  directory: string,
  output: (id: string) => string,
  validate?: (id: string, destination: string) => Promise<void>
) {
  let saved = 0;
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const stem = reportName(job);
    let n = counts.get(stem) ?? 0;
    for (;;) {
      n++;
      const name = stem + (n > 1 ? ' (' + n + ')' : '') + '.pdf';
      try {
        await copyFile(
          output(job.id),
          join(directory, name),
          constants.COPYFILE_EXCL
        );
        if (validate) {
          const destination = join(directory, name);
          try {
            await validate(job.id, destination);
          } catch {
            await rm(destination, { force: true });
            break;
          }
        }
        counts.set(stem, n);
        saved++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      }
      break;
    }
  }
  return { saved, failed: jobs.length - saved };
}

export type SavedJob = ToolJob & {
  path: string;
  fileId?: string;
  selection?: RecordingSelection;
  reportDigest?: string;
  reprintDigest?: string;
};
const diskError = 'Could not save the queue. Check free disk space and resume.';
export class ToolQueue {
  private active?: AbortController;
  private jobs: SavedJob[];
  constructor(
    restored: SavedJob[],
    private readonly persist: (jobs: SavedJob[]) => void,
    private readonly run: (
      job: SavedJob,
      signal: AbortSignal,
      retryBefore?: number
    ) => Promise<void>,
    private readonly discard: (id: string) => Promise<void>
  ) {
    this.jobs = restored.map(j =>
      j.state === 'running' || j.state === 'queued'
        ? { ...j, state: 'paused', phase: 'Resume when ready' }
        : j
    );
  }
  private readonly retries = new Map<string, number>();
  list(): ToolJob[] {
    return this.jobs.map(
      ({
        id,
        kind,
        name,
        state,
        phase,
        total,
        done,
        uncertain,
        needsSelection,
      }) => ({
        id,
        kind,
        name,
        state,
        phase,
        total,
        done,
        uncertain,
        needsSelection,
      })
    );
  }
  // Preserve the running object's identity while committing a proposed edit.
  private commit(next: SavedJob[]) {
    this.persist(next);
    this.jobs = next;
  }
  add(
    kind: RecordingTool,
    paths: string[],
    selections?: (RecordingSelection | undefined)[]
  ) {
    const batch = paths.map((path, i): SavedJob => {
      const name = basename(path);
      const valid = recordingKind(name) === kind;
      const selection = selections?.[i];
      const unavailable = !!selections && !selection;
      return {
        id: randomUUID(),
        kind,
        name,
        path,
        selection,
        state: valid && !unavailable ? 'queued' : 'failed',
        ...(!valid
          ? { phase: 'Choose a supported ' + kind + ' file.' }
          : unavailable
            ? {
                phase: 'Could not read the recording. Add it again.',
                needsSelection: true,
              }
            : {}),
      };
    });
    this.commit(this.jobs.concat(batch));
    this.pump();
  }
  save() {
    this.persist(this.jobs);
  }
  private hold(phase: string) {
    this.retries.clear();
    for (const j of this.jobs)
      if (j.state === 'queued') {
        j.state = 'paused';
        j.phase = phase;
      }
  }
  stop() {
    this.active?.abort();
    this.hold('Paused');
    try {
      this.save();
    } catch {
      /* Persisted queued/running jobs reopen paused. */
    }
  }
  reportDigest(id: string) {
    return this.jobs.find(j => j.id === id && j.state === 'ready')
      ?.reportDigest;
  }
  async checkReports(check: (job: SavedJob) => Promise<boolean>) {
    const invalid = new Set<SavedJob>();
    for (const job of this.jobs) {
      if (job.state === 'ready' && !(await check(job))) invalid.add(job);
    }
    if (invalid.size) {
      for (const job of this.jobs)
        if (invalid.has(job) && job.state === 'ready') {
          job.state = 'failed';
          job.phase = job.reprintDigest
            ? 'PDF missing or changed. Retry to rebuild it locally.'
            : 'PDF unavailable. Retry to rebuild it.';
        }
      this.save();
    }
  }
  async change(id: string, action: string) {
    const job = this.jobs.find(j => j.id === id);
    if (!job) return;
    const replace = (next: SavedJob) =>
      this.commit(this.jobs.map(j => (j === job ? next : j)));
    if (action === 'pause') {
      if (job.state === 'running') {
        this.active?.abort();
        job.phase = 'Stopping…';
      }
      if (job.state === 'queued') {
        replace({ ...job, state: 'paused', phase: 'Paused' });
        this.retries.delete(id);
      }
    } else if (action === 'remove' && job.state !== 'running') {
      const index = this.jobs.indexOf(job);
      this.commit(this.jobs.filter(j => j !== job));
      this.retries.delete(id);
      try {
        await this.discard(id);
      } catch (error) {
        const next = this.jobs.slice();
        next.splice(
          index,
          0,
          job.state === 'queued'
            ? { ...job, state: 'paused', phase: 'Paused' }
            : job
        );
        this.commit(next);
        throw error;
      }
    } else if (
      (action === 'resume' || action === 'retry-uncertain') &&
      (job.state === 'failed' || job.state === 'paused') &&
      !job.needsSelection &&
      recordingKind(job.name) === job.kind
    ) {
      if (job.uncertain && action !== 'retry-uncertain') return;
      replace({ ...job, state: 'queued', phase: undefined });
      if (job.uncertain) this.retries.set(id, Date.now());
    }
    this.pump();
  }
  private pump() {
    if (this.active) return;
    const job = this.jobs.find(j => j.state === 'queued');
    if (!job) return;
    const controller = (this.active = new AbortController());
    const retry = this.retries.get(job.id);
    this.retries.delete(job.id);
    job.state = 'running';
    job.phase = 'Opening recording';
    delete job.done;
    delete job.total;
    const work = async () => {
      try {
        this.save();
        await this.run(job, controller.signal, retry);
        controller.signal.throwIfAborted();
        delete job.uncertain;
        job.state = 'ready';
        job.phase = 'PDF ready';
      } catch (error) {
        job.state = controller.signal.aborted ? 'paused' : 'failed';
        job.phase = controller.signal.aborted
          ? 'Paused'
          : error instanceof ModelError
            ? error.message
            : 'Could not finish this recording. Check the original and Settings → Reading your files.';
      } finally {
        this.active = undefined;
        this.save();
        this.pump();
      }
    };
    void work().catch(() => {
      job.state = 'failed';
      job.phase = diskError;
      this.hold(diskError);
    });
  }
}
