import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { app, ipcMain, type WebContents } from 'electron';

import type { EvidenceSettings } from '../../shared/ordin-evidence';
import { type ProviderId, PROVIDERS } from '../../shared/ordin-models';
import { modelPrice, workEstimate } from '../../shared/ordin-pricing';
import { recordingKind } from '../../shared/ordin-recordings';
import { OriginalError } from '../discovery/original';
import { type DiscoveryStore, validProjectId } from '../discovery/store';
import { modelResult } from '../models/connections';
import { isModelCaller } from '../models/ipc';
import { ModelError, requiresModelSetup } from '../models/provider';
import { systemFetch } from '../network';
import { withUsage } from '../usage/meter';
import { caseBrainSourceChanged } from './case-brain-ipc';
import {
  type CaseAuthority,
  type CaseFinding,
  readCaseMemory,
  rememberAuthorities,
  rememberFindings,
} from './case-memory';
import { FrameBatcher } from './frame-batcher';
import {
  MaiMetadataError,
  maiModel,
  maiObservation,
  type MaiReading,
  type SpeechWindow,
} from './mai';
import {
  MatterPreparation,
  type MatterPreparationDeps,
} from './matter-preparation';
import {
  dispatchEvidence,
  pinnedSelection,
  pinPreparation,
  prepareOnce,
  providerSlot,
} from './preparation-guard';
import {
  describeFrameBatch,
  processRecordingStep,
  transcribeMaiWindow,
} from './process';
import { RecordingIndexer } from './recording-index';
import type { Observation } from './recording-journal';
import {
  probeRecording,
  RecordingDecodeError,
  type RecordingStep,
} from './recording-plan';
import { estimateSounds, readSoundEnvelope } from './recording-sound';
import { processingModel, processingSelection } from './settings';
import { staleSpeech } from './transcript-quality';

let activeMatter:
  | { queue: MatterPreparation; ready: () => boolean; reset: () => void }
  | undefined;
const sourceTimers = new Map<string, ReturnType<typeof setTimeout>>();
// Coalesce import and page-count updates without indefinitely delaying a
// large import. The configured models must still be available at dispatch.
const firstChange = new Map<string, number>();
const longestWait = 5_000;
export function matterSourceChanged(projectId: string, quietMs = 1_500) {
  if (!activeMatter || !validProjectId(projectId)) return;
  clearTimeout(sourceTimers.get(projectId));
  const now = Date.now();
  const first = firstChange.get(projectId) ?? now;
  firstChange.set(projectId, first);
  const wait = Math.max(0, Math.min(quietMs, first + longestWait - now));
  const timer = setTimeout(() => {
    sourceTimers.delete(projectId);
    firstChange.delete(projectId);
    if (activeMatter?.ready()) activeMatter.queue.enqueueAutomatic(projectId);
  }, wait);
  timer.unref?.();
  sourceTimers.set(projectId, timer);
}

/** A matter was deleted: stop and forget its preparation. */
export function matterDeleted(projectId: string) {
  clearTimeout(sourceTimers.get(projectId));
  sourceTimers.delete(projectId);
  firstChange.delete(projectId);
  activeMatter?.queue.stop(projectId);
}
/** Evidence settings changed: matters paused at a spending limit try again. */
export function matterSettingsChanged() {
  activeMatter?.reset();
  if (activeMatter?.ready()) activeMatter.queue.retryPaused();
}

const unfinishedPath = () =>
  join(app.getPath('userData'), 'ordin-evidence', 'unfinished-matters.json');

async function reportOriginalError<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof OriginalError) throw new ModelError(error.message);
    throw error;
  }
}

// Both the case queue and standalone tools use this exact engine. Each
// owner supplies its own store and scheduling policy.
export function createRecordingEngine(
  store: DiscoveryStore,
  settings: () => EvidenceSettings,
  key: (provider: ProviderId) => string,
  onBlocked?: (projectId: string, error: Error) => void
) {
  // Frames that the indexer's workers request together for one recording go
  // to the vision model in a single request; each keeps its own observation.
  const frames = new FrameBatcher<Observation>((batchKey, steps, signal) => {
    const job = batchJobs.get(batchKey);
    if (!job) return Promise.reject(new Error('Batch is no longer active.'));
    return describeFrameBatch(
      job.original,
      job.name,
      steps,
      job.policy.settings,
      key,
      signal,
      async (...args) => {
        await job.verify();
        signal.throwIfAborted();
        job.policy.check();
        return withUsage({ projectId: job.projectId, job: 'pictures' }, () =>
          providerSlot(job.policy.selection.provider, signal, () => {
            job.policy.check();
            return dispatchEvidence(systemFetch, args, signal);
          })
        );
      }
    );
  });
  const batchJobs = new Map<
    string,
    {
      original: string;
      name: string;
      projectId: string;
      verify: () => Promise<void>;
      pending: number;
      policy: ReturnType<typeof pinnedSelection>;
    }
  >();
  // Keep split assignments independent. Avoid retrying an inaccessible model
  // for each subsequent recording until settings change or the retry is due.
  const blocked = new Map<string, { until: number; error: Error }>();
  const unavailable = (model: string) => {
    const issue = blocked.get(model);
    if (issue && issue.until > Date.now()) return issue.error;
    blocked.delete(model);
    return undefined;
  };
  type WindowResult = MaiReading | { invalidMetadata: true };
  const readings = new WeakMap<
    SpeechWindow,
    Map<string, Promise<WindowResult>>
  >();
  const index = new RecordingIndexer(
    store,
    (
      original,
      name,
      step,
      projectId,
      id,
      signal,
      verify,
      sha256,
      retryUncertain,
      window
    ) => {
      const directory = store.directory(projectId);
      let policy: ReturnType<typeof pinnedSelection>;
      try {
        policy = pinnedSelection(directory, settings, step.mode === 'audio');
      } catch (error) {
        if (requiresModelSetup(error)) onBlocked?.(projectId, error);
        throw error;
      }
      const model = policy.selection.provider + ':' + policy.selection.model;
      const dispatch: typeof fetch = async (...args) => {
        await verify();
        signal.throwIfAborted();
        policy.check();
        return withUsage(
          {
            projectId,
            job: step.mode === 'audio' ? 'recordings' : 'pictures',
          },
          () =>
            providerSlot(policy.selection.provider, signal, () => {
              policy.check();
              return dispatchEvidence(systemFetch, args, signal);
            })
        );
      };
      const useMai =
        policy.selection.model === maiModel &&
        (policy.selection.provider === 'vercel' ||
          policy.selection.provider === 'vercel-zdr') &&
        step.mode === 'audio';
      const read = (
        unit: RecordingStep & { aligned?: true; splitSparseWindow?: true }
      ) =>
        prepareOnce<Observation>(
          directory,
          {
            projectId,
            sha256,
            model,
            unit: useMai ? { ...unit, diarization: 1 } : unit,
          },
          retryUncertain,
          async () => {
            const issue = unavailable(model);
            if (issue) throw issue;
            const single = () =>
              processRecordingStep(
                original,
                name,
                unit,
                policy.settings,
                key,
                signal,
                dispatch
              );
            let batched = false;
            try {
              batched =
                step.mode === 'frame' &&
                PROVIDERS[processingSelection(settings(), false).provider]
                  .api !== 'gemini';
            } catch {
              batched = false;
            }
            if (!batched) {
              const result = await single();
              return step.mode === 'audio'
                ? { ...result, aligned: true }
                : result;
            }
            const batchKey = projectId + '/' + id + '/' + model;
            const job = batchJobs.get(batchKey) ?? {
              original,
              name,
              projectId,
              verify,
              policy,
              pending: 0,
            };
            job.pending++;
            batchJobs.set(batchKey, job);
            return frames.add(batchKey, step, signal, single).finally(() => {
              if (!--job.pending) batchJobs.delete(batchKey);
            });
          }
        );
      // Re-read only cached intervals with known gaps from the old seek
      // method. A real gap in the new decode must never incur a retry loop.
      const transcribe = async () => {
        if (!useMai || !window || window.channels > 2) return read(step);
        const issue = unavailable(model);
        if (issue) throw issue;
        // One submission, shared by all journal intervals. A resume loads
        // the same completed window from the project-scoped preparation cache.
        const group =
          readings.get(window) ?? new Map<string, Promise<WindowResult>>();
        readings.set(window, group);
        const job =
          group.get(model) ??
          prepareOnce(
            directory,
            { projectId, sha256, model, unit: { window, diarization: 1 } },
            retryUncertain,
            () =>
              transcribeMaiWindow(
                original,
                window,
                policy.selection.provider,
                key(policy.selection.provider),
                dispatch,
                signal
              ).catch(error => {
                // Retain the definitive failure marker so resuming cannot
                // rebill the entire window. Ambiguous submissions still
                // use the normal billing guard and never fan out.
                if (
                  error instanceof MaiMetadataError &&
                  window.seconds > step.seconds
                )
                  return { invalidMetadata: true as const };
                throw error;
              })
          );
        group.set(model, job);
        try {
          const data = await job;
          policy.check();
          if ('invalidMetadata' in data) return await read(step);
          return maiObservation(data, step.start, step.seconds, window.part);
        } catch (error) {
          signal.throwIfAborted();
          // Local codec or discontinuity. Preserve existing interval-level
          // gap detection and keep each independent speaker set distinct.
          if (error instanceof RecordingDecodeError) return read(step);
          throw error;
        }
      };
      return transcribe()
        .then(result =>
          step.mode === 'audio' && result.gap && !result.aligned
            ? read({ ...step, aligned: true })
            : result
        )
        .then(result =>
          step.mode === 'audio' && staleSpeech(result)
            ? read({ ...step, splitSparseWindow: true })
            : result
        )
        .catch(error => {
          if (requiresModelSetup(error)) {
            if (!unavailable(model))
              blocked.set(model, { until: Date.now() + 600_000, error });
            onBlocked?.(projectId, error);
          }
          throw error;
        });
    },
    plan => {
      // Validate at least one track here. Each interval still checks its
      // exact model and pinned assignment before any provider can receive it.
      const current = settings();
      let missing: unknown;
      for (const audio of new Set(plan.tracks.map(t => t.kind === 'audio'))) {
        try {
          processingModel(current, audio);
          return;
        } catch (error) {
          missing ??= error;
        }
      }
      if (missing) throw missing;
    }
  );
  // Three recordings for the matter queue plus one slot kept free for a
  // recording counsel opens by hand. When several run, each uses fewer
  // workers so the computer and the provider's rate limits keep up.
  index.maxJobs = 4;
  // Frames go out six to a request (Gemini one at a time), so these are
  // frames in flight: OpenAI-format providers keep four requests going,
  // Claude three and Gemini twelve single frames. Six for Claude used to
  // mean one request at a time.
  index.frameConcurrency = () => {
    const several = index.running > 1;
    try {
      const api =
        PROVIDERS[processingSelection(settings(), false).provider].api;
      return api === 'openai'
        ? several
          ? 12
          : 24
        : api === 'anthropic'
          ? several
            ? 12
            : 18
          : several
            ? 8
            : 12;
    } catch {
      return 6;
    }
  };
  index.audioConcurrency = () => (index.running > 1 ? 6 : 10);
  return { index, blocked, unavailable };
}

export function registerRecordingIndex(
  owner: () => WebContents | undefined,
  store: DiscoveryStore,
  settings: () => EvidenceSettings,
  key: (provider: ProviderId) => string,
  photos?: MatterPreparationDeps['photos'],
  pages?: MatterPreparationDeps['pages'],
  haltPictures?: MatterPreparationDeps['haltPictures']
) {
  const { index, blocked, unavailable } = createRecordingEngine(
    store,
    settings,
    key,
    (id, error) => matter.modelBlocked(id, error)
  );
  // Recordings checkpoint often while indexing; wait for a quiet minute so
  // the overview reads the saved transcript in larger pieces.
  index.onCheckpoint = file => {
    caseBrainSourceChanged(file.projectId, 60_000);
    const target = owner();
    if (target && !target.isDestroyed())
      target.send('ordin-discovery:file-updated', file);
  };
  const matter: MatterPreparation = new MatterPreparation({
    otherModelAvailable: () => {
      const prefs = settings().preferences;
      return [prefs.visualModel, prefs.transcriptionModel].some(
        model => model && !unavailable(model)
      );
    },
    list: project => store.list(project),
    inspect: (project, id) =>
      reportOriginalError(() => index.prepare(project, id)),
    state: (project, id) => index.state(project, id),
    start: (project, id, retryBefore) =>
      reportOriginalError(() =>
        index.start(project, id, 'evidence', retryBefore)
      ),
    halt: (project, id) => {
      index.stop(project, id);
    },
    busy: () => index.running >= 3,
    parallel: () => 3,
    pictureWorkers: () =>
      settings().preferences.visualModel.startsWith('vercel') ? 12 : 8,
    photos,
    pages,
    haltPictures,
    estimate: (audioSeconds, frames, pictures) => {
      try {
        const current = settings();
        let cost = 0;
        if (audioSeconds > 0) {
          const { provider, model } = processingSelection(current, true);
          const hourly = workEstimate(provider, model, 'audio-hour');
          if (hourly === undefined) return;
          cost += (audioSeconds / 3600) * hourly;
        }
        if (frames + pictures > 0) {
          const { provider, model } = processingSelection(current, false);
          const price = modelPrice(provider, model);
          if (!price) return;
          // Per-unit estimates, not the authorization ceiling.
          cost +=
            ((frames + pictures) * 1800 * price.input +
              (frames * 150 + pictures * 1200) * price.output) /
            1e6;
        }
        return cost;
      } catch {
        return;
      }
    },
    unfinished: {
      load: () => {
        try {
          const ids: unknown = JSON.parse(
            readFileSync(unfinishedPath(), 'utf8')
          );
          return Array.isArray(ids) ? ids.filter(validProjectId) : [];
        } catch {
          return [];
        }
      },
      save: ids => {
        const path = unfinishedPath();
        mkdirSync(dirname(path), { recursive: true });
        const tmp = path + '.tmp';
        writeFileSync(tmp, JSON.stringify([...new Set(ids)]), {
          mode: 0o600,
          flush: true,
        });
        renameSync(tmp, path);
      },
    },
    setupHint: () => {
      // One available model is enough: a matter may hold only audio or only
      // video, and each recording reports its own missing model.
      const current = settings();
      let first: unknown;
      for (const audio of [true, false])
        try {
          processingSelection(current, audio);
          return undefined;
        } catch (error) {
          first ??= error;
        }
      return first instanceof Error ? first.message : 'Needs setup';
    },
    notify: status => {
      const target = owner();
      if (target && !target.isDestroyed())
        target.send('ordin-recordings:matter-progress', status);
    },
  });
  for (const method of ['start', 'status', 'stop', 'first'] as const)
    ipcMain.handle(
      'ordin-recordings:matter-' + method,
      (event, project: unknown, retry?: unknown) =>
        modelResult(async () => {
          if (!isModelCaller(event, owner()) || !validProjectId(project))
            throw new ModelError('Open the matter to prepare its recordings.');
          if (method === 'stop') return matter.stop(project);
          if (method === 'status') return matter.status(project);
          if (settings().preferences.cloudEnabled && settings().connected)
            pinPreparation(store.directory(project), settings(), true);
          if (method === 'first') return matter.prepareFirst(project);
          return matter.enqueue(
            project,
            method === 'start' && retry === 'interrupted'
          );
        })
    );
  const soundJobs = new Map<string, AbortController>();
  ipcMain.handle(
    'ordin-recordings:stop-matching',
    (event, request: unknown) => {
      if (isModelCaller(event, owner()) && typeof request === 'string')
        soundJobs.get(request)?.abort();
    }
  );
  ipcMain.handle(
    'ordin-recordings:match-sounds',
    (event, project: unknown, id: unknown, peer: unknown, request: unknown) =>
      modelResult(async () => {
        if (
          !isModelCaller(event, owner()) ||
          !validProjectId(project) ||
          typeof id !== 'string' ||
          typeof peer !== 'string' ||
          id === peer ||
          typeof request !== 'string' ||
          !request ||
          request.length > 80 ||
          soundJobs.has(request)
        )
          throw new ModelError('Choose two recordings in this matter.');
        if (soundJobs.size >= 3)
          throw new ModelError(
            'Finish one sound comparison before starting another.'
          );
        const job = new AbortController();
        soundJobs.set(request, job);
        const stop = () => job.abort();
        event.sender.once('destroyed', stop);
        event.sender.once('render-process-gone', stop);
        try {
          return await reportOriginalError(() =>
            store.withOriginal(project, id, first =>
              store.withOriginal(project, peer, async second => {
                if (
                  !recordingKind(first.file.name) ||
                  !recordingKind(second.file.name)
                )
                  throw new ModelError('Choose two recordings.');
                const [a, b] = await Promise.all(
                  [first, second].map(source =>
                    readSoundEnvelope(source.path, job.signal)
                  )
                );
                const match = await estimateSounds(a, b, job.signal);
                await Promise.all([first.checkLink(), second.checkLink()]);
                return match;
              })
            )
          );
        } finally {
          stop();
          soundJobs.delete(request);
          event.sender.removeListener('destroyed', stop);
          event.sender.removeListener('render-process-gone', stop);
        }
      })
  );
  ipcMain.handle(
    'ordin-recordings:playback',
    (event, project: unknown, id: unknown) =>
      modelResult(async () => {
        if (
          !isModelCaller(event, owner()) ||
          !validProjectId(project) ||
          typeof id !== 'string'
        )
          throw new ModelError('Open the recording in its project library.');
        return reportOriginalError(() =>
          store.withOriginal(project, id, source => probeRecording(source.path))
        );
      })
  );
  ipcMain.handle('ordin-recordings:case-memory', (event, project: unknown) =>
    modelResult(async () => {
      if (!isModelCaller(event, owner()) || !validProjectId(project))
        throw new ModelError('Open the recording in its project library.');
      return readCaseMemory(store.directory(project));
    })
  );
  ipcMain.handle(
    'ordin-recordings:remember',
    (event, project: unknown, findings: unknown) =>
      modelResult(async () => {
        if (!isModelCaller(event, owner()) || !validProjectId(project))
          throw new ModelError('Open the matter to save what was found.');
        const valid = (Array.isArray(findings) ? findings.slice(0, 20) : [])
          .map(caseFinding)
          .filter((item): item is CaseFinding => !!item);
        if (!valid.length) return 0;
        await rememberFindings(store.directory(project), valid);
        return valid.length;
      })
  );
  ipcMain.handle(
    'ordin-recordings:remember-research',
    (event, project: unknown, authorities: unknown) =>
      modelResult(async () => {
        if (!isModelCaller(event, owner()) || !validProjectId(project))
          throw new ModelError('Open the matter to save what was found.');
        const valid = (
          Array.isArray(authorities) ? authorities.slice(0, 40) : []
        )
          .map(caseAuthority)
          .filter((item): item is CaseAuthority => !!item);
        if (!valid.length) return 0;
        await rememberAuthorities(store.directory(project), valid);
        return valid.length;
      })
  );
  for (const method of ['state', 'prepare', 'start', 'stop'] as const)
    ipcMain.handle(
      'ordin-recordings:' + method,
      (event, project: unknown, id: unknown, mode?: unknown) =>
        modelResult(async () => {
          if (
            !isModelCaller(event, owner()) ||
            !validProjectId(project) ||
            typeof id !== 'string'
          )
            throw new ModelError('Open the recording in its project library.');
          if (method === 'stop') return index.stop(project, id);
          if (method === 'state')
            return reportOriginalError(() =>
              index.state(project, id, mode === 'checks')
            );
          if (method === 'prepare')
            return reportOriginalError(() => index.prepare(project, id));
          if (
            mode !== undefined &&
            mode !== 'evidence' &&
            mode !== 'retry-uncertain'
          )
            throw new ModelError('Choose a supported recording indexing mode.');
          const stop = () => index.stop(project, id),
            sender = event.sender;
          const navigated = (details: {
            isMainFrame: boolean;
            isSameDocument: boolean;
          }) => {
            if (details.isMainFrame && !details.isSameDocument) stop();
          };
          sender.on('did-start-navigation', navigated);
          sender.once('destroyed', stop);
          sender.once('render-process-gone', stop);
          try {
            // Already being prepared for the matter: wait for that run
            // instead of reporting a conflict, then finish what remains.
            const running = index.finished(project, id);
            if (running) {
              await running;
              const state = await index.state(project, id);
              if (state && !state.pending && !state.issues) return state;
            }
            return await reportOriginalError(() =>
              index.start(
                project,
                id,
                mode === 'retry-uncertain' ? mode : 'evidence'
              )
            );
          } finally {
            sender.removeListener('did-start-navigation', navigated);
            sender.removeListener('destroyed', stop);
            sender.removeListener('render-process-gone', stop);
          }
        })
    );
  const ready = () =>
    [false, true].some(audio => {
      try {
        processingSelection(settings(), audio);
        return true;
      } catch {
        return false;
      }
    });
  activeMatter = { queue: matter, ready, reset: () => blocked.clear() };
  // Pick up matters that were still being prepared when Ordin last closed,
  // once the window has had a moment to load.
  const resume = setTimeout(() => matter.resume(), 8000);
  resume.unref?.();
  return (shutdown = true) => {
    clearTimeout(resume);
    for (const job of soundJobs.values()) job.abort();
    if (shutdown && activeMatter?.queue === matter) activeMatter = undefined;
    for (const timer of sourceTimers.values()) clearTimeout(timer);
    sourceTimers.clear();
    firstChange.clear();
    matter.stop(undefined, false);
    return index.stop();
  };
}

function readField(value: object) {
  const item = value as Record<string, unknown>;
  const field = (key: string, max: number) => {
    const text = item[key];
    return typeof text === 'string' && text.trim() && text.length <= max
      ? text.trim()
      : undefined;
  };
  return field;
}
function caseAuthority(value: unknown): CaseAuthority | undefined {
  if (!value || typeof value !== 'object') return;
  const field = readField(value);
  const summary = field('summary', 1200),
    source = field('source', 400),
    url = field('url', 2000),
    issue = field('issue', 600);
  if (!summary || !source || !url || !issue) return;
  try {
    if (new URL(url).protocol !== 'https:') return;
  } catch {
    return;
  }
  return { summary, source, url, issue };
}
function caseFinding(value: unknown): CaseFinding | undefined {
  if (!value || typeof value !== 'object') return;
  const field = readField(value);
  const summary = field('summary', 600),
    source = field('source', 400),
    fileId = field('fileId', 200),
    locator = field('locator', 400);
  return summary && source && fileId && locator
    ? { summary, source, fileId, locator }
    : undefined;
}
