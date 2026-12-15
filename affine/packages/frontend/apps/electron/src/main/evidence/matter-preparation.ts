import type { DiscoveryFile } from '../../shared/ordin-discovery';
import {
  isRecordingName,
  type MatterPreparationStatus,
  type RecordingState,
  unfinishedChecks,
} from '../../shared/ordin-recordings';
import {
  type ModelAccessError,
  ProviderLimitError,
  requiresModelSetup,
} from '../models/provider';
import { UncertainBillingError } from './preparation-guard';

/**
 * Prepares every recording in a matter in the main process, so transcription
 * and frame review keep running when counsel leaves the Files page or switches
 * matters. Matters are processed one recording at a time because the recording
 * indexer has a single active job; manual indexing started from a recording's
 * page takes priority and the queue waits for it.
 */
export type MatterPreparationDeps = {
  list(projectId: string): Promise<DiscoveryFile[]>;
  inspect(projectId: string, fileId: string): Promise<RecordingState>;
  state(projectId: string, fileId: string): Promise<RecordingState | null>;
  start(
    projectId: string,
    fileId: string,
    retryBefore?: number
  ): Promise<RecordingState>;
  /**
   * Interrupt a recording that is being prepared, keeping what it finished,
   * so another matter can go first.
   */
  halt?(projectId: string, fileId: string): void;
  haltPictures?(projectId: string): void;
  estimate?(
    audioSeconds: number,
    frames: number,
    pictures: number
  ): number | undefined;
  busy(): boolean;
  /** How many recordings to prepare at once; defaults to one. */
  parallel?(): number;
  pictureWorkers?(): number;
  /** Whether another configured model can still prepare recordings. */
  otherModelAvailable?(): boolean;
  /** Plain-language reason cloud preparation cannot run, or undefined. */
  setupHint(): string | undefined;
  notify(status: MatterPreparationStatus): void;
  /**
   * Photo review: whether a photo still needs a machine description, and the
   * call that describes it and saves the result as a searchable passage.
   */
  photos?: {
    pending(projectId: string, file: DiscoveryFile): Promise<boolean>;
    describe(
      projectId: string,
      file: DiscoveryFile,
      retryBefore?: number
    ): Promise<void>;
  };
  /** All PDF pages awaiting a saved vision result. */
  pages?: {
    pending(projectId: string, files: DiscoveryFile[]): Promise<PdfPageTask[]>;
    describe(
      projectId: string,
      file: DiscoveryFile,
      page: number,
      retryBefore?: number
    ): Promise<void>;
  };
  /**
   * Matters whose preparation was started and has not finished, kept across
   * restarts so closing Ordin mid-way never leaves a matter half prepared.
   */
  unfinished?: {
    load(): string[];
    save(projectIds: string[]): void;
  };
  wait?(ms: number): Promise<void>;
  now?(): number;
  /** How long to wait before trying an exhausted account again. */
  accountRetryMs?: number;
  /** How often to look for PDFs with newly available page counts. */
  pictureRecheckMs?: number;
};

export type PdfPageTask = { file: DiscoveryFile; page: number };
/** The store removes a gap only after its AI observation is durable. */
export function pendingPdfPages(files: DiscoveryFile[]): PdfPageTask[] {
  return files.flatMap(file => {
    const coverage = file.pdfCoverage;
    if (!coverage || coverage.state === 'indexing') return [];
    const pages = new Set(coverage.failedPages ?? []);
    for (const [first, last] of coverage.gaps)
      for (let page = first; page <= last; page++) pages.add(page);
    return [...pages].sort((a, b) => a - b).map(page => ({ file, page }));
  });
}

type PictureTask = { file: DiscoveryFile; page?: number };

const pending = (state: RecordingState | null | undefined) =>
  state ? unfinishedChecks(state) : 0;

export class MatterPreparation {
  private readonly statuses = new Map<string, MatterPreparationStatus>();
  private readonly queue: string[] = [];
  private readonly retryBefore = new Map<string, number>();
  private worker: Promise<void> | undefined;
  private readonly stopped = new Set<string>();
  /** Matters that changed while being prepared; they run once more. */
  private refresh?: () => void;
  private readonly again = new Set<string>();
  private current: string | undefined;
  /** The running matter has been asked to step aside for another one. */
  private yielding: string | undefined;
  /** Recordings of the running matter that are being sent right now. */
  private readonly sending = new Set<string>();
  private readonly limitTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(private readonly deps: MatterPreparationDeps) {}

  /** Whether a matter's run should stop taking new work. */
  private held(projectId: string) {
    return this.stopped.has(projectId) || this.yielding === projectId;
  }
  /** Who a queued matter is waiting for, if another matter is running. */
  private waiting(projectId: string) {
    return this.current && this.current !== projectId
      ? this.current
      : undefined;
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private wait(ms: number) {
    return this.deps.wait
      ? this.deps.wait(ms)
      : new Promise<void>(resolve => setTimeout(resolve, ms));
  }

  status(projectId: string): MatterPreparationStatus {
    return (
      this.statuses.get(projectId) ?? {
        projectId,
        state: 'idle',
        recordings: 0,
        finishedRecordings: 0,
        checksDone: 0,
        checksTotal: 0,
        photos: 0,
        photosDone: 0,
        gaps: [],
        updatedAt: this.now(),
      }
    );
  }

  private readonly blocked = new Set<string>();
  modelBlocked(projectId: string, error: Error) {
    if (this.current !== projectId || this.held(projectId)) return;
    this.blocked.add(error.message);
    const status = this.status(projectId);
    if (status.state === 'running') this.publish(status);
  }
  private publish(next: MatterPreparationStatus) {
    const status = { ...next, updatedAt: this.now() };
    if (
      status.projectId === this.current &&
      this.blocked.size &&
      (status.state === 'running' || status.state === 'needs-setup')
    ) {
      status.setupHint = [...this.blocked].join(' ');
      delete status.etaSeconds;
    }
    if (status.state !== 'running') {
      delete status.activeReadings;
      delete status.etaSeconds;
      delete status.estimatedCostUsd;
    }
    if (status.state !== 'queued' || !status.waitingFor)
      delete status.waitingFor;
    this.statuses.set(status.projectId, status);
    this.deps.notify(status);
    return status;
  }

  private remember(projectId: string, keep: boolean) {
    const store = this.deps.unfinished;
    if (!store) return;
    try {
      const ids = store.load().filter(id => id !== projectId);
      store.save(keep ? [...ids, projectId] : ids);
    } catch {
      // Resuming after a restart is a convenience; the matter page still
      // starts preparation when it opens.
    }
  }

  /** Queue every matter that was still being prepared when Ordin closed. */
  resume() {
    let ids: string[] = [];
    try {
      ids = this.deps.unfinished?.load() ?? [];
    } catch {
      return [];
    }
    return ids.map(id => this.enqueueAutomatic(id));
  }

  /**
   * Settings changed (a higher limit, credit added, another model): matters
   * paused for a spending limit try again now instead of in ten minutes.
   */
  retryPaused() {
    const paused = [...this.limitTimers.keys()];
    for (const projectId of paused) {
      clearTimeout(this.limitTimers.get(projectId));
      this.limitTimers.delete(projectId);
      if (!this.stopped.has(projectId)) this.enqueue(projectId);
    }
    return paused;
  }

  /** Import timers and startup recovery must respect a pause or quota hold. */
  enqueueAutomatic(projectId: string) {
    if (this.stopped.has(projectId) || this.limitTimers.has(projectId))
      return this.status(projectId);
    return this.enqueue(projectId);
  }

  /** Queue a matter; returns its current status. Safe to call repeatedly. */
  enqueue(projectId: string, retryInterrupted = false) {
    this.stopped.delete(projectId);
    clearTimeout(this.limitTimers.get(projectId));
    this.limitTimers.delete(projectId);
    this.remember(projectId, true);
    const hint = this.deps.setupHint();
    if (hint)
      return this.publish({
        ...this.status(projectId),
        state: 'needs-setup',
        setupHint: hint,
      });
    // Files that arrive while their matter is being prepared are picked up
    // by one more run right after this one, instead of waiting for the next
    // import or a restart.
    if (retryInterrupted) this.retryBefore.set(projectId, Date.now());
    if (this.current === projectId) {
      this.again.add(projectId);
      this.refresh?.();
      // The scanner may still be draining after a pause. A resumed matter
      // owns that scanner again, even before the next plan is available.
      const status = this.status(projectId);
      if (status.state === 'paused')
        this.publish({ ...status, state: 'running' });
    }
    if (this.current !== projectId && !this.queue.includes(projectId)) {
      this.queue.push(projectId);
      const status = this.status(projectId);
      if (status.state !== 'running')
        this.publish({
          ...status,
          state: 'queued',
          setupHint: undefined,
          waitingFor: this.waiting(projectId),
        });
    }
    this.worker ??= this.run().finally(() => {
      this.worker = undefined;
    });
    return this.status(projectId);
  }

  /**
   * Counsel wants this matter prepared before the one that is running. It
   * moves to the front of the queue, and the running matter steps aside:
   * recordings being sent stop where they are (finished parts are kept),
   * and that matter goes back in line right after this one.
   */
  prepareFirst(projectId: string) {
    if (this.current === projectId) return this.status(projectId);
    const status = this.enqueue(projectId);
    if (status.state !== 'queued') return status;
    const index = this.queue.indexOf(projectId);
    if (index > 0) {
      this.queue.splice(index, 1);
      this.queue.unshift(projectId);
    }
    const running = this.current;
    if (running && this.yielding !== running) {
      this.yielding = running;
      for (const fileId of this.sending) this.deps.halt?.(running, fileId);
    }
    return this.status(projectId);
  }

  /**
   * Stop queued and future work for a matter (or every matter). Counsel's
   * pause forgets the matter; shutdown keeps it so the next launch resumes.
   */
  stop(projectId?: string, forget = true) {
    const targets = projectId
      ? [projectId]
      : [...new Set([...this.queue, ...(this.current ? [this.current] : [])])];
    if (!projectId) {
      for (const timer of this.limitTimers.values()) clearTimeout(timer);
      this.limitTimers.clear();
    }
    for (const id of targets) {
      this.retryBefore.delete(id);
      this.stopped.add(id);
      if (this.current === id) {
        for (const file of this.sending) this.deps.halt?.(id, file);
        this.deps.haltPictures?.(id);
      }
      this.again.delete(id);
      clearTimeout(this.limitTimers.get(id));
      this.limitTimers.delete(id);
      if (forget) this.remember(id, false);
      const index = this.queue.indexOf(id);
      if (index !== -1) this.queue.splice(index, 1);
      const status = this.statuses.get(id);
      if (status && status.state !== 'finished')
        this.publish({ ...status, state: 'paused', currentFileId: undefined });
    }
    return targets.includes(this.current ?? '');
  }

  private async run() {
    while (this.queue.length) {
      const projectId = this.queue.shift();
      if (projectId === undefined) break;
      this.current = projectId;
      this.blocked.clear();
      this.yielding = undefined;
      this.sending.clear();
      // The matters still in line now wait for this one.
      for (const id of this.queue) {
        const status = this.statuses.get(id);
        if (status?.state === 'queued')
          this.publish({ ...status, waitingFor: projectId });
      }
      try {
        await this.prepare(projectId);
        if (this.status(projectId).state === 'finished')
          this.remember(projectId, false);
      } catch {
        // A matter that cannot be listed stays retryable on the next request.
        this.publish({
          ...this.status(projectId),
          state: 'paused',
          currentFileId: undefined,
          currentName: undefined,
        });
      } finally {
        this.refresh = undefined;
        this.current = undefined;
        this.sending.clear();
      }
      if (this.yielding === projectId) {
        // Stepped aside for another matter: back in line right behind it,
        // and picked up again from where it stopped.
        this.yielding = undefined;
        this.again.delete(projectId);
        if (!this.stopped.has(projectId) && !this.queue.includes(projectId))
          this.queue.splice(1, 0, projectId);
        if (!this.stopped.has(projectId))
          this.publish({
            ...this.status(projectId),
            state: 'queued',
            currentFileId: undefined,
            currentName: undefined,
            waitingFor: this.queue[0],
          });
        continue;
      }
      if (
        this.again.delete(projectId) &&
        !this.stopped.has(projectId) &&
        !this.limitTimers.has(projectId) &&
        !this.queue.includes(projectId)
      )
        this.queue.push(projectId);
    }
  }

  private async prepare(projectId: string) {
    const retryBefore = this.retryBefore.get(projectId);
    this.retryBefore.delete(projectId);
    let listed = await this.deps.list(projectId);
    if (
      !this.held(projectId) &&
      !this.retryBefore.has(projectId) &&
      this.again.delete(projectId)
    )
      listed = await this.deps.list(projectId);
    const files = listed.filter(file => isRecordingName(file.name));
    const photoFiles = this.deps.photos
      ? listed.filter(file => isPhotoName(file.name))
      : [];
    const completedPages = this.deps.pages
      ? listed.reduce(
          (sum, file) => sum + (file.pdfCoverage?.searchable ?? 0),
          0
        )
      : 0;
    let photosDone = completedPages;
    let knownPictures = photoFiles.length + completedPages;
    let pictureTotal = knownPictures;
    let phase: MatterPreparationStatus['phase'] = 'recordings';
    // Recordings checked on this computer so far, while that is under way.
    let checking: number | undefined;
    const inventory = new Set(listed.map(file => file.id));
    const states = new Map<string, RecordingState | null>();
    const gaps: MatterPreparationStatus['gaps'] = [];
    const startedAt = this.now();
    let baseline: { time: number; done: number } | undefined;
    let incompleteInventory = listed.some(
      f => f.sourceFormat === 'pdf' && !f.pdfCoverage?.pages
    );
    // Live progress of each recording being indexed right now.
    const live = new Map<string, RecordingState>();
    const activePictures = new Set<PictureTask>();
    const totals = (running?: { id: string; state: RecordingState }) => {
      let done = 0,
        total = 0,
        finished = 0,
        audioSeconds = 0,
        frames = 0;
      for (const file of files) {
        const state =
          running?.id === file.id
            ? running.state
            : (live.get(file.id) ?? states.get(file.id));
        if (!state) continue;
        done += state.done;
        if (state.audioTotal) {
          const duration = state.plan.tracks
            .filter(t => t.kind === 'audio')
            .reduce((sum, t) => sum + t.end - t.start, 0);
          audioSeconds +=
            (state.audioTotal - state.audioDone) *
            (duration / state.audioTotal + (state.plan.audioOverlap ?? 0));
        }
        frames += state.visualTotal - state.visualDone;
        total += state.done + pending(state);
        if (!pending(state)) finished++;
      }
      return { done, total, finished, audioSeconds, frames };
    };
    const report = (
      state: MatterPreparationStatus['state'],
      current?: DiscoveryFile,
      running?: RecordingState
    ) => {
      if (this.held(projectId)) return this.status(projectId);
      const sum = totals(
        current && running ? { id: current.id, state: running } : undefined
      );
      const remaining = sum.total - sum.done + pictureTotal - photosDone;
      const done = sum.done + photosDone;
      let etaSeconds, estimatedCostUsd;
      if (
        state === 'running' &&
        checking === undefined &&
        states.size === files.length &&
        !incompleteInventory &&
        !gaps.length &&
        remaining > 0
      ) {
        baseline ??= { time: this.now(), done };
        const elapsed = (this.now() - baseline.time) / 1000,
          completed = done - baseline.done;
        if (elapsed >= 5 && completed >= 3) {
          const mean = (elapsed * remaining) / completed;
          etaSeconds = {
            min: Math.max(1, Math.floor(mean * 0.6)),
            max: Math.max(2, Math.ceil(mean * 1.8)),
          };
        }
        estimatedCostUsd = this.deps.estimate?.(
          sum.audioSeconds,
          sum.frames,
          pictureTotal - photosDone
        );
      }
      return this.publish({
        projectId,
        state,
        ...(etaSeconds ? { etaSeconds } : {}),
        ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
        recordings: files.length,
        finishedRecordings: sum.finished,
        checksTotal: checking === undefined ? sum.total : 0,
        checksDone: checking === undefined ? sum.done : 0,
        ...(checking === undefined ? {} : { recordingsChecked: checking }),
        photos: pictureTotal,
        photosDone,
        phase,
        activeReadings: [
          ...Array.from(this.sending, fileId => ({ fileId })),
          ...Array.from(activePictures, ({ file, page }) => ({
            fileId: file.id,
            page,
          })),
        ],
        currentFileId: current?.id,
        currentName: current?.name,
        interrupted:
          gaps.some(g => g.interrupted) ||
          [...states.values()].some(s => s?.uncertain),
        gaps: [...gaps],
        startedAt,
        updatedAt: this.now(),
      });
    };
    // Photos described in an earlier run count as done from the start.
    const photoTodo: PictureTask[] = [];
    for (const file of photoFiles) {
      if (this.held(projectId)) return;
      try {
        if (await this.deps.photos?.pending(projectId, file))
          photoTodo.push({ file });
        else photosDone++;
      } catch (error) {
        gaps.push({ fileId: file.id, name: file.name, gap: reason(error) });
      }
    }
    const seenPages = new Set<string>();
    const collectPages = async (files: DiscoveryFile[], final = false) => {
      if (!this.deps.pages) return;
      const pdfs = files.filter(file => file.sourceFormat === 'pdf');
      if (final)
        for (const file of pdfs) {
          const coverage = file.pdfCoverage;
          if (coverage?.state === 'stopped' && !coverage.pages)
            gaps.push({
              fileId: file.id,
              name: file.name,
              gap: 'Could not open this PDF to count pages. Check the original for damage or a password.',
            });
        }
      for (const task of await this.deps.pages.pending(projectId, pdfs)) {
        const key = task.file.id + '#' + task.page;
        if (seenPages.has(key)) continue;
        seenPages.add(key);
        photoTodo.push(task);
      }
      pictureTotal = knownPictures + seenPages.size;
    };
    await collectPages(listed);
    // Pictures go to the vision model while recordings are prepared, not
    // after them. Newly enumerated PDFs join the same queue.
    let recordingsDone = false;
    let wake = () => {};
    // A second import can arrive hours before a long recording finishes.
    // Incorporate it into the live counts and use any free recording slot.
    // Keep the final reconciliation pass for imports during shutdown.
    let feed: ((added: DiscoveryFile[]) => void) | undefined;
    let refreshing = false;
    let dirty = false;
    const refresh = () => {
      dirty = true;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        try {
          while (dirty && this.refresh === refresh && !this.held(projectId)) {
            dirty = false;
            const latest = await this.deps.list(projectId);
            if (this.refresh !== refresh || this.held(projectId)) return;
            const added = latest.filter(f => !inventory.has(f.id));
            for (const f of added) inventory.add(f.id);
            if (!added.length) continue;
            const recordings = added.filter(f => isRecordingName(f.name));
            files.push(...recordings);
            baseline = undefined;
            incompleteInventory = latest.some(
              f => f.sourceFormat === 'pdf' && !f.pdfCoverage?.pages
            );
            if (this.deps.pages) {
              const saved = added.reduce(
                (sum, f) => sum + (f.pdfCoverage?.searchable ?? 0),
                0
              );
              photosDone += saved;
              knownPictures += saved;
            }
            feed?.(recordings);
            for (const f of added) {
              if (!this.deps.photos || !isPhotoName(f.name)) continue;
              const needed = await this.deps.photos.pending(projectId, f);
              if (this.refresh !== refresh || this.held(projectId)) return;
              knownPictures++;
              if (needed) photoTodo.push({ file: f });
              else photosDone++;
            }
            pictureTotal = knownPictures + seenPages.size;
            report('running');
            wake();
          }
        } finally {
          refreshing = false;
        }
      })().catch(() => {
        /* the queued reconciliation will list the matter again */
      });
    };
    this.refresh = refresh;
    if (this.again.has(projectId)) refresh();
    const pictures = (async (): Promise<Error | undefined> => {
      for (;;) {
        const batch = photoTodo.splice(0);
        const limit = await this.preparePhotos(
          projectId,
          batch,
          gaps,
          async task => {
            const { file, page } = task;
            activePictures.add(task);
            report('running');
            try {
              if (page === undefined)
                await this.deps.photos?.describe(projectId, file, retryBefore);
              else
                await this.deps.pages?.describe(
                  projectId,
                  file,
                  page,
                  retryBefore
                );
              photosDone++;
            } finally {
              activePictures.delete(task);
              report('running');
            }
          }
        );
        if (limit || this.held(projectId)) return limit;
        if (!this.deps.pages && !this.deps.photos) return undefined;
        const finalCheck = recordingsDone;
        if (!finalCheck)
          await new Promise<void>(resolve => {
            const timer = setTimeout(
              resolve,
              this.deps.pictureRecheckMs ?? 15_000
            );
            (timer as { unref?: () => void }).unref?.();
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        if (this.held(projectId)) return undefined;
        try {
          await collectPages(await this.deps.list(projectId), finalCheck);
        } catch (error) {
          // A failed inventory refresh must never report complete coverage.
          return error instanceof Error
            ? error
            : new Error('Could not check PDF coverage.');
        }
        if (!photoTodo.length && finalCheck) return undefined;
        if (photoTodo.length) report('running');
      }
    })();
    const recordings = async (): Promise<
      'done' | 'held' | 'halted' | ProviderLimitError | ModelAccessError
    > => {
      // Keep inspecting up to four originals while ready files use the
      // existing provider slots. Never send a file before its own inspection.
      checking = 0;
      report('running');
      const ready: DiscoveryFile[] = [];
      let available = Promise.withResolvers<void>();
      let cursor = 0;
      const initialCount = files.length;
      const checkNext = async () => {
        for (;;) {
          if (cursor >= initialCount) return;
          const file = files[cursor++];
          if (!file || this.held(projectId)) return;
          try {
            states.set(file.id, await this.deps.inspect(projectId, file.id));
          } catch (error) {
            states.set(file.id, null);
            gaps.push({ fileId: file.id, name: file.name, gap: reason(error) });
          }
          if (pending(states.get(file.id))) {
            ready.push(file);
            available.resolve();
            available = Promise.withResolvers<void>();
          }
          checking = (checking ?? 0) + 1;
          report('running');
        }
      };
      const inspecting = Promise.all(
        Array.from({ length: Math.min(4, files.length) }, () => checkNext())
      ).finally(() => {
        // Only publish the overall check count once all lengths are known.
        checking = undefined;
        available.resolve();
        report('running');
      });
      // Two passes: the second retries intervals that failed transiently, such
      // as a rate limit or a dropped connection, without resending finished ones.
      // Several recordings run at once (as many as the indexer has slots), so
      // a matter of short calls and interviews does not wait on each in turn.
      const parallel = Math.max(1, Math.floor(this.deps.parallel?.() ?? 1));
      let limited: ProviderLimitError | ModelAccessError | undefined;
      const stopForLimit = () => limited && !this.deps.otherModelAvailable?.();
      let halted = false;
      for (let pass = 0; pass < 2; pass++) {
        const queue =
          pass === 0
            ? ready
            : files.filter(file => pending(states.get(file.id)));
        const retries = new Map<string, number>();
        let next = 0;
        const worker = async () => {
          while (
            (next < queue.length || checking !== undefined) &&
            !stopForLimit() &&
            !halted &&
            !this.held(projectId)
          ) {
            if (next >= queue.length) {
              await available.promise;
              continue;
            }
            if (this.deps.setupHint()) {
              halted = true;
              return;
            }
            while (this.deps.busy()) {
              if (this.held(projectId) || stopForLimit()) return;
              await this.wait(2000);
            }
            if (this.held(projectId) || stopForLimit() || halted) return;
            // A peer may have claimed the ready file while this slot waited.
            if (next >= queue.length) continue;
            const file = queue[next++];
            this.sending.add(file.id);
            report('running', file, states.get(file.id) ?? undefined);
            let poll = true;
            const watch = (async () => {
              while (poll) {
                await this.wait(2000);
                if (!poll) break;
                const state = await this.deps
                  .state(projectId, file.id)
                  .catch(() => null);
                if (poll && state?.running) {
                  live.set(file.id, state);
                  report('running', file);
                }
              }
            })();
            try {
              const result = await this.deps.start(
                projectId,
                file.id,
                pass === 0 ? retryBefore : undefined
              );
              states.set(file.id, result);
              const gap = gaps.findIndex(entry => entry.fileId === file.id);
              if (gap !== -1 && !pending(result)) gaps.splice(gap, 1);
            } catch (error) {
              if (this.held(projectId)) {
                // Paused or stepping aside: not a gap, and not retried here.
              } else if (requiresModelSetup(error)) {
                limited ??= error;
                this.modelBlocked(projectId, error);
              } else if (/already being indexed/i.test(reason(error))) {
                // Counsel is indexing this or another recording by hand, or the
                // slots filled meanwhile; come back to it shortly.
                const tries = (retries.get(file.id) ?? 0) + 1;
                retries.set(file.id, tries);
                await this.wait(2000);
                if (tries < 30) queue.push(file);
              } else if (pass === 1) {
                const gap = gaps.findIndex(entry => entry.fileId === file.id);
                const entry = {
                  fileId: file.id,
                  name: file.name,
                  gap: reason(error),
                };
                if (gap === -1) gaps.push(entry);
                else gaps[gap] = entry;
              }
              states.set(
                file.id,
                await this.deps.state(projectId, file.id).catch(() => null)
              );
            } finally {
              this.sending.delete(file.id);
              poll = false;
              await watch;
              live.delete(file.id);
            }
            report('running');
          }
        };
        const additions = new Set<Promise<void>>();
        let activeWorkers = 0;
        const runWorker = async () => {
          activeWorkers++;
          try {
            await worker();
          } finally {
            activeWorkers--;
          }
        };
        if (pass === 0)
          feed = added => {
            const inspect = async () => {
              for (const file of added) {
                if (this.held(projectId) || halted || stopForLimit()) return;
                try {
                  states.set(
                    file.id,
                    await this.deps.inspect(projectId, file.id)
                  );
                  if (pending(states.get(file.id))) {
                    queue.push(file);
                    available.resolve();
                    available = Promise.withResolvers<void>();
                    if (activeWorkers < parallel) additions.add(runWorker());
                  }
                } catch (error) {
                  states.set(file.id, null);
                  gaps.push({
                    fileId: file.id,
                    name: file.name,
                    gap: reason(error),
                  });
                }
                report('running');
              }
            };
            additions.add(inspect());
          };
        await Promise.all([
          inspecting,
          ...Array.from(
            {
              length: Math.min(
                parallel,
                pass === 0 ? initialCount : queue.length
              ),
            },
            () => runWorker()
          ),
        ]);
        while (additions.size) {
          const batch = [...additions];
          additions.clear();
          await Promise.all(batch);
        }
        feed = undefined;
        if (this.held(projectId)) return 'held';
        if (limited) return limited;
        if (halted) return 'halted';
        if (!files.some(file => pending(states.get(file.id)))) break;
      }
      // A completed worker may still have failed steps in its journal.
      for (const file of files) {
        const result = states.get(file.id);
        const missing = pending(result);
        if (!missing || gaps.some(gap => gap.fileId === file.id)) continue;
        gaps.push({
          fileId: file.id,
          name: file.name,
          gap:
            missing +
            (missing === 1 ? ' unfinished check. ' : ' unfinished checks. ') +
            (result?.firstIssue?.reason ?? 'Open the recording for details.'),
        });
      }
      return 'done';
    };
    const outcome = await recordings();
    recordingsDone = true;
    wake();
    if (outcome === 'done' && photosDone < pictureTotal) {
      phase = 'photos';
      report('running');
    }
    const photoLimit = await pictures;
    if (this.held(projectId) || outcome === 'held') return;
    if (outcome instanceof Error) {
      this.pauseForAccount(projectId, report, outcome);
      return;
    }
    if (outcome === 'halted') {
      this.publish({
        ...report('needs-setup'),
        setupHint: this.deps.setupHint(),
      });
      return;
    }
    if (photoLimit) {
      this.pauseForAccount(projectId, report, photoLimit);
      return;
    }
    if (this.again.has(projectId)) return;
    phase = 'photos';
    report('finished');
  }

  /**
   * The provider account is out of credit. Nothing more is sent and nothing
   * is marked as a gap; the matter waits with one plain sentence and tries
   * again every ten minutes, so it resumes once the account is topped up.
   */
  private pauseForAccount(
    projectId: string,
    report: (
      state: MatterPreparationStatus['state']
    ) => MatterPreparationStatus,
    error: Error
  ) {
    this.publish({ ...report('needs-setup'), setupHint: error.message });
    clearTimeout(this.limitTimers.get(projectId));
    const timer = setTimeout(
      () => {
        this.limitTimers.delete(projectId);
        if (!this.stopped.has(projectId)) this.enqueue(projectId);
      },
      this.deps.accountRetryMs ?? 10 * 60_000
    );
    (timer as { unref?: () => void }).unref?.();
    this.limitTimers.set(projectId, timer);
  }

  /** Describe each photo or picture page once, a few at a time. */
  private async preparePhotos(
    projectId: string,
    todo: PictureTask[],
    gaps: MatterPreparationStatus['gaps'],
    describe: (task: PictureTask) => Promise<void>
  ): Promise<Error | undefined> {
    if (!todo.length) return undefined;
    let next = 0;
    let limited: Error | undefined;
    const worker = async () => {
      while (next < todo.length && !limited && !this.held(projectId)) {
        const task = todo[next++];
        const { file, page } = task;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (this.held(projectId) || limited) return;
          try {
            await describe(task);
            break;
          } catch (error) {
            if (this.held(projectId)) return;
            if (requiresModelSetup(error)) {
              limited = error;
              this.modelBlocked(projectId, error);
              return;
            }
            if (attempt === 1 || error instanceof UncertainBillingError) {
              gaps.push({
                fileId: file.id,
                name:
                  page === undefined ? file.name : file.name + ', page ' + page,
                gap: reason(error),
                ...(error instanceof UncertainBillingError
                  ? { interrupted: true }
                  : {}),
              });
              break;
            } else
              await this.wait(
                error instanceof ProviderLimitError
                  ? Math.max(2000, error.retryAfterMs)
                  : 2000
              );
          }
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(this.deps.pictureWorkers?.() ?? 8, todo.length) },
        () => worker()
      )
    );
    return limited;
  }
}

const isPhotoName = (name: string) => /\.(?:jpe?g|png|webp)$/i.test(name);

function reason(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : 'This file could not be prepared.';
}
