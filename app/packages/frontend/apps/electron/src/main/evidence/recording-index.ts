import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import type {
  DiscoveryFile,
  DiscoveryPassage,
} from '../../shared/ordin-discovery';
import {
  isRecordingName,
  type RecordingIndexMode,
  recordingInspectionErrorLocator,
  type RecordingPlan,
  type RecordingState,
} from '../../shared/ordin-recordings';
import { MAX_PASSAGE_TEXT } from '../discovery/limits';
import { OriginalError } from '../discovery/original';
import type { DiscoveryStore } from '../discovery/store';
import { ModelError, requiresModelSetup } from '../models/provider';
import { updateCaseMemory, type WeakSegment } from './case-memory';
import { type SpeechWindow, speechWindows } from './mai';
import { UncertainBillingError } from './preparation-guard';
import {
  intervalIssue,
  Journal,
  journalPath,
  type Observation,
  prepareVoices,
  publish,
  readJson,
  readRecordingSummary,
  RecordingCoverage,
  recordingCoverageNote,
  type Result,
  resultPassages,
  savedPlan,
} from './recording-journal';
import {
  denseRecordingPlan,
  legacyAudioSeconds,
  probeRecording,
  RecordingDecodeError,
  type RecordingStep,
  recordingSteps,
} from './recording-plan';

type ProcessStep = (
  original: string,
  name: string,
  step: RecordingStep,
  project: string,
  id: string,
  signal: AbortSignal,
  verify: () => Promise<void>,
  sha256: string,
  retryUncertain: boolean | number,
  window?: SpeechWindow
) => Promise<Observation>;

function checkDetails(
  plan: RecordingPlan,
  journal: Journal
): RecordingState['checks'] {
  return Array.from(
    recordingSteps(plan),
    ({ mode, start, stream, seconds }, i) => {
      const saved = journal.get(i);
      return {
        mode,
        start,
        stream,
        seconds,
        result:
          saved?.observation?.kind ??
          (saved?.uncertain
            ? 'uncertain'
            : saved?.issue
              ? 'failed'
              : 'pending'),
        reason: saved?.issue?.reason,
      };
    }
  );
}

export class RecordingIndexer {
  private voiceBackfill = Promise.resolve();
  private readonly voiceChecks = new Set<string>();
  private readonly jobs = new Map<
    string,
    {
      project: string;
      id: string;
      controller: AbortController;
      progress?: (detail?: boolean) => RecordingState;
      ended?: Promise<void>;
    }
  >();
  /**
   * Recordings indexed at the same time. Short calls and interviews use only
   * a few request slots each, so several run together; one recording is
   * never indexed twice at once.
   */
  maxJobs = 1;
  private readonly preparing = new Map<string, Promise<RecordingState>>();
  /** Called after saved recording passages change (e.g. the case brain). */
  onCheckpoint?: (file: DiscoveryFile) => void;
  constructor(
    private readonly store: DiscoveryStore,
    private readonly processStep: ProcessStep,
    private readonly authorize: (plan: RecordingPlan) => void,
    private readonly inspect: typeof probeRecording = async (
      filename,
      signal
    ) =>
      denseRecordingPlan(
        filename,
        await probeRecording(filename, signal),
        signal
      )
  ) {}
  /** Workers for frame-heavy recordings; raised when frames are batched. */
  frameConcurrency: () => number = () => 6;
  /** Speech workers per recording. */
  audioConcurrency: () => number = () => 10;
  /** No slot is free for another recording. */
  get busy() {
    return this.jobs.size >= this.maxJobs;
  }
  /** Recordings being indexed now. */
  get running() {
    return this.jobs.size;
  }
  /** Resolves when this recording's current job ends; undefined if idle. */
  finished(project: string, id: string) {
    return this.jobs.get(project + '/' + id)?.ended;
  }
  stop(project?: string, id?: string) {
    if (project === undefined) {
      for (const job of this.jobs.values()) job.controller.abort();
      return this.jobs.size > 0;
    }
    const job = this.jobs.get(project + '/' + id);
    if (!job) return false;
    job.controller.abort();
    return true;
  }
  private async source(project: string, id: string) {
    // Polling progress only needs metadata. Preparation and processing verify
    // the original independently before decoding or sending anything.
    return this.recordingSource(await this.store.getFile(project, id));
  }
  private recordingSource(file: DiscoveryFile) {
    if (!isRecordingName(file.name))
      throw new ModelError('Choose an imported audio or video recording.');
    const parent = this.store.directory(file.projectId, file.id);
    return { file, parent, dir: journalPath(parent) };
  }
  async state(
    project: string,
    id: string,
    detail = false
  ): Promise<RecordingState | null> {
    const active = this.jobs.get(project + '/' + id);
    const running = !!active;
    if (active?.progress) return active.progress(detail);
    const source = await this.source(project, id),
      plan = await savedPlan(source.dir);
    if (!plan) return null;
    const journal = await Journal.open(source.dir);
    const coverage = new RecordingCoverage(plan, journal.results());
    if (
      !running &&
      !this.voiceChecks.has(source.dir) &&
      coverage.state.done === coverage.state.total &&
      coverage.state.speech > 0
    ) {
      this.voiceChecks.add(source.dir);
      // Also cover older completed recordings without resubmitting any audio.
      this.voiceBackfill = this.voiceBackfill
        .then(async () =>
          prepareVoices(
            source.dir,
            await Journal.open(source.dir),
            new AbortController().signal,
            async () => {
              const input = await this.store.openOriginal(project, id);
              return {
                path: input.path,
                check: async () => {
                  await input.check();
                  await input.checkLink();
                },
                close: () => input.handle.close(),
              };
            }
          )
        )
        .catch(() => {
          this.voiceChecks.delete(source.dir);
        });
    }
    // Only rebuild the summary when the journal advanced (including crash
    // recovery). Reading base passages verifies the complete original.
    const summary = await readRecordingSummary(source.parent);
    const note = recordingCoverageNote(coverage.state);
    const file =
      !running &&
      (!summary?.recordingProgress ||
        summary.recordingProgress.done !== coverage.state.done ||
        summary.recordingProgress.total !== coverage.state.total ||
        summary.coverageNote !== note)
        ? await this.checkpoint(
            source.file,
            source.dir,
            this.addedPassages(journal, await this.baseLocators(source.file)),
            note,
            coverage.state
          )
        : source.file;
    return {
      ...coverage.state,
      ...(detail ? { checks: checkDetails(plan, journal) } : {}),
      running,
      file,
    };
  }
  prepare(project: string, id: string, signal?: AbortSignal) {
    const scope = JSON.stringify([project, id]);
    const current = this.preparing.get(scope);
    if (current) return current;
    const work = this.prepareSource(project, id, signal).finally(() =>
      this.preparing.delete(scope)
    );
    this.preparing.set(scope, work);
    return work;
  }
  private async prepareSource(
    project: string,
    id: string,
    signal?: AbortSignal
  ) {
    const existing = await this.state(project, id);
    if (existing) return existing;
    const source = await this.source(project, id);
    await mkdir(source.dir, { recursive: true, mode: 0o700 });
    let plan: RecordingPlan;
    try {
      plan = await this.store.withOriginal(project, id, original =>
        this.inspect(original.path, signal)
      );
    } catch (error) {
      signal?.throwIfAborted();
      const reason =
        error instanceof Error
          ? error.message
          : 'Could not inspect this recording.';
      await publish(source.dir, 'inspection-error.json', {
        locator: recordingInspectionErrorLocator,
        text: 'Recording inspection error: ' + reason,
        recordedAt: Date.now(),
      });
      throw error;
    }
    await rm(path.join(source.dir, 'inspection-error.json'), { force: true });
    const journal = await Journal.open(source.dir);
    await this.migrate(source.parent, plan, journal);
    await publish(source.dir, 'plan.json', plan);
    const coverage = new RecordingCoverage(plan, journal.results());
    const file = await this.checkpoint(
      source.file,
      source.dir,
      this.addedPassages(journal, await this.baseLocators(source.file)),
      recordingCoverageNote(coverage.state),
      coverage.state
    );
    return {
      ...coverage.state,
      running: false,
      file,
    };
  }
  private async migrate(parent: string, plan: RecordingPlan, journal: Journal) {
    const dir = path.join(parent, 'recording-index-v1');
    type PriorTrack = { start: number; end: number; index: number };
    const prior = await readJson<{ audio?: PriorTrack; video?: PriorTrack }>(
      path.join(dir, 'plan.json')
    );
    if (!prior) return;
    if (prior.audio) {
      // A version-one audio journal is keyed to one-minute intervals. Keep the
      // replacement plan on that grid so matching completed results migrate
      // exactly instead of being silently discarded into larger billable chunks.
      plan.audioSeconds = legacyAudioSeconds;
      delete plan.audioOverlap;
    }
    const steps: RecordingStep[] = [];
    for (const [mode, track] of [
      ['audio', prior.audio],
      ['frame', prior.video],
    ] as const) {
      if (
        !track ||
        !Number.isFinite(track.start) ||
        !Number.isFinite(track.end)
      )
        continue;
      for (
        let start = Math.max(0, track.start);
        start < Math.min(14400, track.end);
        start += mode === 'audio' ? 60 : 30
      ) {
        steps.push({
          mode,
          stream: track.index,
          start,
          seconds: mode === 'audio' ? Math.min(60, track.end - start) : 1,
        });
      }
    }
    steps.sort((a, b) => a.start - b.start || (a.mode === 'audio' ? -1 : 1));
    const key = (s: RecordingStep) =>
      [s.mode, s.stream, s.start, s.mode === 'audio' ? s.seconds : 0].join('/');
    const indices = new Map(steps.map((s, i) => [key(s), i]));
    let i = 0;
    for (const step of recordingSteps(plan)) {
      const old = indices.get(key(step)),
        index = i++;
      if (old === undefined || journal.get(index)) continue;
      const entry = await readJson<{
        passage: DiscoveryPassage;
        model: string;
      }>(path.join(dir, 'step-' + String(old).padStart(4, '0') + '.json'));
      if (!entry) continue;
      const kind =
        step.mode === 'frame'
          ? 'frame'
          : entry.passage.text.startsWith('The decoded audio samples')
            ? 'silence'
            : entry.passage.text.startsWith(
                  'The transcription service returned no intelligible speech'
                )
              ? 'no-speech'
              : 'speech';
      // The older audio path checked a downmix, not each channel.
      if (kind === 'silence' && step.channels !== 1) continue;
      await journal.set(index, {
        observation: { kind, passages: [entry.passage], model: entry.model },
      });
    }
  }
  private async baseLocators(file: DiscoveryFile) {
    const base = await this.store.readBase(file.projectId, file.id);
    return new Set(base.passages.map(p => p.locator));
  }
  private addedPassages(journal: Journal, base: Set<string>) {
    const total = new Set<string>();
    for (const result of journal.results())
      for (const p of resultPassages(result)) total.add(p.locator);
    return [...total].filter(locator => !base.has(locator)).length;
  }
  private async checkpoint(
    file: DiscoveryFile,
    dir: string,
    addedPassages: number,
    coverageNote?: string,
    progress?: { done: number; total: number }
  ) {
    const summary = {
      updatedAt: Date.now(),
      addedPassages,
      contentPassages: addedPassages,
      recordingProgress: progress && {
        done: progress.done,
        total: progress.total,
      },
      coverageNote,
    };
    await publish(dir, 'summary.json', summary);
    const updated = await this.store.getFile(file.projectId, file.id);
    try {
      this.onCheckpoint?.(updated);
    } catch {
      // Listeners never interrupt indexing.
    }
    return updated;
  }
  async start(
    project: string,
    id: string,
    mode: RecordingIndexMode = 'evidence',
    retryBefore?: number
  ): Promise<RecordingState> {
    // Never turn a retired offline request into a billable provider call.
    if (mode !== 'evidence' && mode !== 'retry-uncertain')
      throw new ModelError('This recording mode is no longer supported.');
    const key = project + '/' + id;
    if (this.jobs.has(key) || this.busy)
      throw new ModelError(
        'A recording is already being indexed. Stop it before starting another.'
      );
    const controller = new AbortController();
    let end!: () => void;
    const active = {
      project,
      id,
      controller,
      ended: new Promise<void>(resolve => (end = resolve)),
    } as {
      project: string;
      id: string;
      controller: AbortController;
      progress?: (detail?: boolean) => RecordingState;
      ended?: Promise<void>;
    };
    this.jobs.set(key, active);
    let original:
      | Awaited<ReturnType<DiscoveryStore['openOriginal']>>
      | undefined;
    try {
      const input = (original = await this.store.openOriginal(project, id));
      const source = this.recordingSource(input.file),
        plan = await savedPlan(source.dir);
      if (!plan)
        throw new ModelError(
          'Inspect this recording and review the processing scope before starting.'
        );
      const journal = await Journal.open(source.dir);
      const coverage = new RecordingCoverage(plan, journal.results());
      const base = await this.baseLocators(source.file);
      let file = await this.store.getFile(project, id);
      active.progress = detail => ({
        ...coverage.state,
        ...(detail ? { checks: checkDetails(plan, journal) } : {}),
        running: true,
        file,
      });
      if (coverage.state.done < coverage.state.total || coverage.state.issues)
        this.authorize(plan);
      let pending = 0;
      let lastPublished = Date.now();
      const checkSource = async () => {
        await input.checkLink();
        await input.check();
      };
      // A small gathering window for multi-GB originals lets independent
      // frames share a full digest. Never reuse a digest that started before
      // a caller requested verification, even when timestamps match.
      let waiting: Promise<void> | undefined;
      const verify = async () => {
        await checkSource();
        if (input.size < 64 * 1024 ** 2) await input.verify();
        else {
          waiting ??= new Promise<void>(resolve =>
            setTimeout(resolve, 350)
          ).then(() => {
            waiting = undefined;
            return input.verify();
          });
          await waiting;
        }
        await checkSource();
      };
      const processStepResult = async (
        step: RecordingStep,
        prior: Result | undefined
      ): Promise<{ result: Result; blocking?: unknown }> => {
        let result: Result, blocking: unknown;
        // The initial or preceding interval's digest verified this handle.
        await checkSource();
        controller.signal.throwIfAborted();
        try {
          const output = await this.processStep(
            input.path,
            input.file.name,
            step,
            project,
            id,
            controller.signal,
            verify,
            input.sha256 ?? input.file.sha256 ?? id,
            mode === 'retry-uncertain' || (retryBefore ?? false),
            windows.get(step)
          );
          await verify();
          const observation = {
            ...output,
            passages: output.passages.flatMap(p => {
              const pieces: DiscoveryPassage[] = [];
              for (
                let start = 0;
                start < p.text.length;
                start += MAX_PASSAGE_TEXT
              ) {
                const part = p.text.slice(start, start + MAX_PASSAGE_TEXT);
                if (part.trim())
                  pieces.push({
                    ...p,
                    locator:
                      p.locator +
                      ' · recording index, track ' +
                      step.stream +
                      (p.text.length > MAX_PASSAGE_TEXT
                        ? ', part ' + (start / MAX_PASSAGE_TEXT + 1)
                        : ''),
                    text: part,
                  });
              }
              return pieces;
            }),
          };
          result = {
            observation,
            ...(output.gap ? { issue: intervalIssue(step, output.gap) } : {}),
          };
        } catch (error) {
          controller.signal.throwIfAborted();
          if (error instanceof OriginalError) throw error;
          // An exhausted account is not a gap in this interval: leave it
          // unchecked and stop, so it runs once the account is topped up.
          if (requiresModelSetup(error)) throw error;
          await verify();
          const message =
            error instanceof ModelError
              ? error.message
              : 'The interval could not be processed.';
          result = {
            observation: prior?.observation,
            issue: intervalIssue(step, message),
            ...(error instanceof UncertainBillingError
              ? { uncertain: true }
              : {}),
          };
          if (!(error instanceof RecordingDecodeError)) blocking = error;
        }
        windows.delete(step);
        return { result, ...(blocking ? { blocking } : {}) };
      };
      let writes: Promise<void> = Promise.resolve();
      const saveStepResult = (
        index: number,
        prior: Result | undefined,
        result: Result
      ) => {
        const write = writes.then(async () => {
          await journal.set(index, result);
          coverage.change(prior, -1);
          coverage.change(result, 1);
          pending++;
          if (pending >= 32 || Date.now() - lastPublished >= 10_000) {
            lastPublished = Date.now();
            file = await this.checkpoint(
              source.file,
              source.dir,
              this.addedPassages(journal, base),
              recordingCoverageNote(coverage.state),
              coverage.state
            );
            pending = 0;
          }
        });
        writes = write.catch(() => {});
        return write;
      };
      const steps = Array.from(recordingSteps(plan));
      const windows = speechWindows(steps);
      try {
        // Provider work is latency-bound. Index small numbers of independent
        // intervals concurrently, while serializing journal writes so a
        // crash or pause never loses a completed result to a write race.
        const items: {
          step: RecordingStep;
          index: number;
          prior: Result | undefined;
        }[] = [];
        for (const [index, step] of steps.entries()) {
          const prior = journal.get(index);
          if (prior?.observation && !prior.issue) {
            windows.delete(step);
            continue;
          }
          if (prior?.uncertain && mode !== 'retry-uncertain' && !retryBefore)
            continue;
          if (mode === 'retry-uncertain' && !prior?.uncertain) continue;
          items.push({ step, index, prior });
        }
        // Every planned frame gets a provider observation. Near-identical
        // scenes may differ in a clock, a label, or a single small movement.
        let fatal: unknown;
        // Audio uses a separate model and can make progress while the visual
        // queue is busy. Keep the original journal index for every interval.
        const runTrack = async (
          queue: typeof items,
          capacity: () => number
        ) => {
          let next = 0,
            firstBlocking: unknown,
            failureRun = 0;
          // A second recording can start or finish hours before this one.
          // Re-evaluate the available slots at each completion. Let active
          // requests drain on a decrease rather than cancelling billed work.
          // All intervals in a MAI window share one rejected promise.
          // Count the provider failure once, so a later independent window
          // can still run. Separate failed requests still trip the breaker.
          const failures = new Set<unknown>();
          const processNext = async () => {
            const item = queue[next++];
            try {
              const outcome = await processStepResult(item.step, item.prior);
              await saveStepResult(item.index, item.prior, outcome.result);
              if (outcome.blocking) {
                firstBlocking ??= outcome.blocking;
                if (
                  item.step.mode !== 'audio' ||
                  !failures.has(outcome.blocking)
                ) {
                  if (item.step.mode === 'audio')
                    failures.add(outcome.blocking);
                  failureRun++;
                }
              } else if (failureRun < 3) failureRun = 0;
            } catch (error) {
              if (requiresModelSetup(error)) {
                // A blocked speech model must not cancel frame sampling, or vice versa.
                firstBlocking = error;
                failureRun = 3;
              } else fatal ??= error;
            }
          };
          await new Promise<void>(resolve => {
            let active = 0;
            const fill = () => {
              try {
                const limit = Math.max(1, Math.floor(capacity()) || 1);
                while (
                  active < limit &&
                  next < queue.length &&
                  failureRun < 3 &&
                  !fatal &&
                  !controller.signal.aborted
                ) {
                  active++;
                  const finished = () => {
                    active--;
                    fill();
                  };
                  processNext().then(finished, error => {
                    fatal ??= error;
                    finished();
                  });
                }
              } catch (error) {
                fatal ??= error;
              }
              if (!active) resolve();
            };
            fill();
          });
          return firstBlocking;
        };
        const frames = items.filter(item => item.step.mode === 'frame');
        const audio = items.filter(item => item.step.mode === 'audio');
        const [blocking, firstBlocking] = await Promise.all([
          runTrack(frames, () => this.frameConcurrency()),
          runTrack(audio, () =>
            frames.length
              ? Math.min(3, this.audioConcurrency())
              : this.audioConcurrency()
          ),
        ]);
        controller.signal.throwIfAborted();
        if (fatal) throw fatal;
        if (requiresModelSetup(firstBlocking)) throw firstBlocking;
        if (blocking) throw blocking;
        if (firstBlocking) throw firstBlocking;
      } finally {
        if (pending)
          file = await this.checkpoint(
            source.file,
            source.dir,
            this.addedPassages(journal, base),
            recordingCoverageNote(coverage.state),
            coverage.state
          );
      }
      const finalState = new RecordingCoverage(plan, journal.results()).state;
      if (finalState.done === finalState.total) {
        await prepareVoices(
          source.dir,
          journal,
          controller.signal,
          async () => ({ path: input.path, check: checkSource })
        ).catch(() => {
          /* Keep original labels on decode failure. */
        });
        controller.signal.throwIfAborted();
      }
      // Feed the persistent per-matter Case Memory: weak or incomplete
      // media segments are recorded with exact intervals so Case Chat can
      // target on-demand reinspection instead of reprocessing everything.
      try {
        const weak: WeakSegment[] = [];
        for (const [index, step] of steps.entries()) {
          const result = journal.get(index);
          if (!result) continue;
          const kind = result.observation?.kind;
          const reason = result.issue
            ? result.issue.reason
            : kind === 'silence'
              ? 'Decoded audio is digital silence in this interval.'
              : kind === 'no-speech'
                ? 'No intelligible speech was extracted from this interval.'
                : undefined;
          if (!reason) continue;
          weak.push({
            fileId: id,
            fileName: input.file.name,
            start: step.start,
            end: step.start + step.seconds,
            reason,
            recordedAt: Date.now(),
          });
        }
        await updateCaseMemory(this.store.directory(project), memory => {
          // Replace this file's weak segments wholesale so re-indexing
          // honest-to-goodness fixed segments clears them from memory.
          memory.weakSegments = memory.weakSegments.filter(
            segment => segment.fileId !== id
          );
          memory.weakSegments.push(...weak);
          memory.events.push({
            kind: 'extraction',
            summary:
              'Indexed ' +
              input.file.name +
              ': ' +
              finalState.done +
              ' intervals done, ' +
              finalState.issues +
              ' with issues, ' +
              weak.length +
              ' weak segments.',
            source: input.file.name,
            recordedAt: Date.now(),
          });
        });
      } catch {
        // Memory is advisory: a memory write failure must never fail indexing.
      }
      return {
        ...finalState,
        running: false,
        file,
      };
    } catch (error) {
      if (controller.signal.aborted)
        throw new ModelError(
          'Recording indexing paused. Completed passages are saved.'
        );
      throw error;
    } finally {
      this.jobs.delete(key);
      end();
      await original?.handle.close();
    }
  }
}
