import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';

import { app, ipcMain, safeStorage, type WebContents } from 'electron';

import type { DiscoveryFile } from '../../shared/ordin-discovery';
import {
  type EvidencePreferences,
  type EvidenceRequest,
} from '../../shared/ordin-evidence';
import type { ProviderId } from '../../shared/ordin-models';
import type {
  RecordingClipRequest,
  RecordingPreviewRequest,
} from '../../shared/ordin-recordings';
import { recordingPreviewSeconds } from '../../shared/ordin-recordings';
import { OriginalError } from '../discovery/original';
import { unusableReading } from '../discovery/reading-quality';
import { type DiscoveryStore, validProjectId } from '../discovery/store';
import {
  modelResult,
  savedEvidenceModels,
  savedProviderKey,
} from '../models/connections';
import { isModelCaller } from '../models/ipc';
import { ModelError } from '../models/provider';
import { systemFetch } from '../network';
import { withUsage } from '../usage/meter';
import { readAgentAttachment } from './agent-attachment';
import {
  caseBrainSettingsChanged,
  caseBrainSourceChanged,
  registerCaseBrain,
} from './case-brain-ipc';
import { pendingPdfPages } from './matter-preparation';
import {
  dispatchEvidence,
  pinnedSelection,
  prepareOnce,
  providerSlot,
} from './preparation-guard';
import { processOriginalPassages } from './process';
import { registerQuickAttachments } from './quick-ipc';
import { exportRecordingClip } from './recording-export';
import { matterSettingsChanged, registerRecordingIndex } from './recording-ipc';
import { recordingPreview } from './recording-playback';
import { readEvidenceSettings, saveEvidenceSettings } from './settings';
import { registerRecordingTools } from './tool-ipc';

let sources: DiscoveryStore | undefined;
type PreviewWindow = RecordingPreviewRequest & {
  owner: WebContents;
  controller: AbortController;
  warming?: Promise<void>;
  result?: ReturnType<typeof recordingPreview>;
  originalIdentity?: string;
};
const previewWindows = new Map<string, PreviewWindow>();
const previewOwners = new WeakSet<WebContents>();
const maxOpenPreviews = 8;

function closePreview(id: string) {
  const window = previewWindows.get(id);
  previewWindows.delete(id);
  window?.controller.abort();
}

export function registerEvidenceProcessing(
  owner: () => WebContents | undefined,
  store: DiscoveryStore
) {
  sources = store;
  ipcMain.handle(
    'ordin-recordings:open-preview',
    (event, request: RecordingPreviewRequest) =>
      modelResult(() => {
        if (
          !isModelCaller(event, owner()) ||
          !request ||
          !validProjectId(request.projectId) ||
          typeof request.fileId !== 'string' ||
          !Number.isFinite(request.start) ||
          request.start < 0 ||
          (request.end !== undefined &&
            (!Number.isFinite(request.end) || request.end <= request.start)) ||
          (request.frame !== undefined && request.frame !== true) ||
          (request.sampled !== undefined &&
            (request.sampled !== true ||
              !request.frame ||
              request.warm !== true)) ||
          (request.frame === true && request.end !== undefined) ||
          (request.frame === true && request.audioOnly === true) ||
          (request.audioOnly !== undefined &&
            typeof request.audioOnly !== 'boolean') ||
          (request.track !== undefined &&
            (!Number.isSafeInteger(request.track) || request.track < 0)) ||
          (request.seconds !== undefined &&
            (!Number.isFinite(request.seconds) ||
              request.seconds <= 0 ||
              request.seconds > recordingPreviewSeconds))
        )
          throw new ModelError('Open the recording in its project library.');
        if (previewWindows.size >= maxOpenPreviews)
          throw new ModelError(
            'Close another recording preview and try again.'
          );
        const sender = event.sender;
        if (!previewOwners.has(sender)) {
          previewOwners.add(sender);
          const closeAll = () => {
            for (const [id, window] of previewWindows)
              if (window.owner === sender) closePreview(id);
          };
          sender.once('destroyed', closeAll);
          sender.on('render-process-gone', closeAll);
          sender.on(
            'did-start-navigation',
            ({ isMainFrame, isSameDocument }) => {
              if (isMainFrame && !isSameDocument) closeAll();
            }
          );
        }
        const id = randomUUID();
        const controller = new AbortController();
        const lease: PreviewWindow = {
          projectId: request.projectId,
          fileId: request.fileId,
          start: request.start,
          end: request.end,
          frame: request.frame,
          sampled: request.sampled,
          audioOnly: request.audioOnly,
          track: request.track,
          seconds: request.seconds,
          owner: sender,
          controller,
        };
        previewWindows.set(id, lease);
        if (request.warm === true) {
          const url = new URL('ordin-shell://workspace/original');
          url.searchParams.set('lease', id);
          url.searchParams.set(
            request.frame === true ? 'frame' : 'preview',
            String(request.start)
          );
          if (request.end !== undefined)
            url.searchParams.set('end', String(request.end));
          if (request.audioOnly === true) url.searchParams.set('audio', '1');
          if (request.track !== undefined)
            url.searchParams.set('track', String(request.track));
          if (request.seconds !== undefined)
            url.searchParams.set('seconds', String(request.seconds));
          const warm = new Request(url, {
            headers: { Range: 'bytes=0-0' },
            signal: controller.signal,
          });
          lease.warming = originalResponse(
            warm,
            request.projectId,
            request.fileId
          )
            .then(response => response.body?.cancel())
            .catch(() => {});
        }
        return id;
      })
  );
  ipcMain.handle(
    'ordin-recordings:export-clip',
    (event, request: RecordingClipRequest) =>
      modelResult(() => {
        if (
          !isModelCaller(event, owner()) ||
          !request ||
          !validProjectId(request.projectId) ||
          typeof request.fileId !== 'string' ||
          !Number.isFinite(request.start) ||
          !Number.isFinite(request.end) ||
          request.start < 0 ||
          request.end <= request.start ||
          (request.track !== undefined &&
            (!Number.isSafeInteger(request.track) || request.track < 0)) ||
          (request.enhanceAudio !== undefined &&
            typeof request.enhanceAudio !== 'boolean') ||
          (request.contextSeconds !== undefined &&
            (!Number.isFinite(request.contextSeconds) ||
              request.contextSeconds < 0 ||
              request.contextSeconds > 30))
        )
          throw new ModelError('Open the recording in its project library.');
        return exportRecordingClip(
          store,
          request,
          path.join(app.getPath('downloads'), 'Ordin clips')
        );
      })
  );
  ipcMain.handle('ordin-recordings:close-preview', (event, id: unknown) => {
    if (
      isModelCaller(event, owner()) &&
      typeof id === 'string' &&
      previewWindows.get(id)?.owner === event.sender
    )
      closePreview(id);
  });
  ipcMain.handle('ordin-recordings:read-preview', (event, id: unknown) =>
    modelResult(async () => {
      if (typeof id !== 'string') throw new ModelError('Preview unavailable.');
      const lease = previewWindows.get(id);
      const hash = new URL(event.senderFrame?.url || 'about:blank').hash;
      if (
        !lease ||
        (lease.owner !== event.sender && !hash.startsWith('#/presentation'))
      )
        throw new ModelError('Preview unavailable.');
      await lease.warming;
      lease.controller.signal.throwIfAborted();
      const result = await lease.result;
      if (!result) throw new ModelError('Preview is not ready.');
      if (lease.sampled && 'frame' in result) {
        // Avoid sending millions of boxed numbers over the renderer bridge.
        return {
          bytes: [],
          mime: result.mime,
          sample: {
            ...result.frame,
            src:
              'data:image/png;base64,' +
              Buffer.from(result.bytes).toString('base64'),
          },
        };
      }
      return { bytes: [...result.bytes], mime: result.mime };
    })
  );
  const userData = app.getPath('userData'),
    modelFile = path.join(userData, 'ordin-model-connections.json'),
    settingsFile = path.join(userData, 'ordin-evidence-settings.json');
  const getSettings = () =>
    readEvidenceSettings(settingsFile, savedEvidenceModels(modelFile));
  // Manual and automatic work share a lock per page. When a manual request
  // finishes, a waiting queue worker rechecks the durable result before paying.
  const busy = new Map<string, Promise<void>>();
  const lockFor = (request: EvidenceRequest) =>
    request.projectId +
    '/' +
    request.fileId +
    (request.mode === 'pdf-page' ? '#' + (request.page ?? 1) : '');
  const acquire = (lock: string) => {
    let release!: () => void;
    busy.set(
      lock,
      new Promise<void>(resolve => {
        release = resolve;
      })
    );
    return () => {
      busy.delete(lock);
      release();
    };
  };
  const photoPending = async (projectId: string, file: DiscoveryFile) => {
    const content = await store.read(projectId, file.id);
    return !content.passages.some(
      passage =>
        passage.locator === 'Image' && /machine observation/i.test(passage.text)
    );
  };
  const publish = (file: DiscoveryFile) => {
    caseBrainSourceChanged(file.projectId);
    const target = owner();
    if (target && !target.isDestroyed())
      target.send('ordin-discovery:file-updated', file);
  };
  const pictureJobs = new Map<AbortController, string>();
  const describeWithVision = async (
    projectId: string,
    file: DiscoveryFile,
    input: { mode: 'image' } | { mode: 'pdf-page'; page: number },
    retryBefore?: number
  ) => {
    const request: EvidenceRequest = { projectId, fileId: file.id, ...input };
    const lock = lockFor(request);
    while (busy.has(lock)) await busy.get(lock);
    const release = acquire(lock);
    const controller = new AbortController();
    pictureJobs.set(controller, projectId);
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(10 * 60_000),
    ]);
    try {
      if (input.mode === 'image' && !(await photoPending(projectId, file)))
        return;
      const passages = await store.withOriginal(
        projectId,
        file.id,
        async original => {
          if (input.mode === 'pdf-page') {
            const coverage = original.file.pdfCoverage;
            if (!coverage || coverage.state === 'indexing')
              throw new ModelError('The PDF page count is not ready yet.');
            if (
              !coverage.failedPages?.includes(input.page) &&
              !coverage.gaps.some(
                ([first, last]) => input.page >= first && input.page <= last
              )
            )
              return;
          }
          const directory = store.directory(projectId);
          const policy = pinnedSelection(directory, getSettings, false);
          const model =
            policy.selection.provider + ':' + policy.selection.model;
          return prepareOnce(
            directory,
            {
              projectId,
              sha256: original.sha256 ?? file.sha256 ?? file.id,
              model,
              unit: input,
            },
            retryBefore ?? false,
            () =>
              processOriginalPassages(
                original.path,
                original.file.name,
                request,
                policy.settings,
                provider => savedProviderKey(modelFile, safeStorage, provider),
                signal,
                async (...args) => {
                  await original.verify();
                  signal.throwIfAborted();
                  policy.check();
                  return withUsage({ projectId, job: 'pictures' }, () =>
                    providerSlot(policy.selection.provider, signal, () => {
                      policy.check();
                      return dispatchEvidence(systemFetch, args, signal);
                    })
                  );
                }
              ),
            rows => !unusableReading(rows.map(row => row.text).join(' '))
          );
        }
      );
      if (!passages) return;
      if (!passages.length)
        throw new ModelError('The model returned no observation.');
      const updatedFile = await store.upsertPassages(
        projectId,
        file.id,
        passages,
        input.mode === 'pdf-page',
        input.mode === 'pdf-page' ? input.page : undefined
      );
      publish(updatedFile);
    } catch (error) {
      if (error instanceof OriginalError) throw new ModelError(error.message);
      throw error;
    } finally {
      pictureJobs.delete(controller);
      release();
    }
  };
  const stopTools = registerRecordingTools(
    owner,
    userData,
    getSettings,
    provider => savedProviderKey(modelFile, safeStorage, provider)
  );
  const stopIndex = registerRecordingIndex(
    owner,
    store,
    getSettings,
    provider => savedProviderKey(modelFile, safeStorage, provider),
    {
      pending: photoPending,
      describe: (projectId, file, retryBefore) =>
        describeWithVision(projectId, file, { mode: 'image' }, retryBefore),
    },
    {
      pending: async (_projectId, files) => pendingPdfPages(files),
      describe: (projectId, file, page, retryBefore) =>
        describeWithVision(
          projectId,
          file,
          { mode: 'pdf-page', page },
          retryBefore
        ),
    },
    projectId => {
      for (const [job, project] of pictureJobs)
        if (project === projectId) job.abort();
    }
  );
  app.once?.('before-quit', () => {
    stopTools();
    stopIndex();
    for (const job of pictureJobs.keys()) job.abort();
  });
  const stopCaseBrain = registerCaseBrain(
    owner,
    store,
    path.join(userData, 'discovery'),
    getSettings,
    provider => savedProviderKey(modelFile, safeStorage, provider)
  );
  // Optional: test doubles of Electron's app have no event methods.
  app.once?.('before-quit', stopCaseBrain);
  const jobs = new Map<string, AbortController>();
  ipcMain.handle('ordin-evidence:settings', event =>
    modelResult(() => {
      if (!isModelCaller(event, owner()))
        throw new ModelError(
          'Open the Ordin workspace to view evidence settings.'
        );
      return getSettings();
    })
  );
  ipcMain.handle(
    'ordin-evidence:save-settings',
    (event, input: EvidencePreferences) =>
      modelResult(() => {
        if (
          !isModelCaller(event, owner()) ||
          !/^#\/settings(?:\?|$)/.test(
            new URL(event.senderFrame?.url || 'about:blank').hash
          )
        )
          throw new ModelError('Open Settings to change evidence processing.');
        const result = saveEvidenceSettings(
          settingsFile,
          input,
          savedEvidenceModels(modelFile)
        );
        if (!result.preferences.cloudEnabled) {
          stopTools();
          stopIndex(false);
          for (const job of pictureJobs.keys()) job.abort();
          for (const job of jobs.values()) job.abort();
        }
        caseBrainSettingsChanged();
        matterSettingsChanged();
        return result;
      })
  );
  // A cancellation can arrive before its processing request starts: the
  // renderer approves and verifies the original before the job exists. Remember
  // those ids so a later process call never runs — evidence must not reach the
  // model after counsel stopped the turn.
  const cancelled = new Set<string>();
  ipcMain.handle('ordin-evidence:cancel', (event, id: string) =>
    modelResult(() => {
      if (!isModelCaller(event, owner()))
        throw new ModelError('Open the Ordin workspace to stop a request.');
      const job = jobs.get(id);
      if (job) {
        job.abort();
        return true;
      }
      if (typeof id === 'string' && id) cancelled.add(id);
      return false;
    })
  );
  async function runJob<T>(
    wc: WebContents,
    id: string,
    lock: string,
    run: (controller: AbortController) => Promise<T>
  ) {
    if (
      typeof id !== 'string' ||
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
      jobs.has(id)
    )
      throw new ModelError(
        'This processing request is invalid or already active.'
      );
    if (busy.has(lock))
      throw new ModelError(
        'This file already has a processing request in progress.'
      );
    const controller = new AbortController(),
      stop = () => controller.abort();
    if (cancelled.delete(id)) controller.abort();
    const onNavigation = (details: {
      isMainFrame: boolean;
      isSameDocument: boolean;
    }) => {
      if (details.isMainFrame && !details.isSameDocument) stop();
    };
    wc.on('did-start-navigation', onNavigation);
    wc.once('destroyed', stop);
    wc.once('render-process-gone', stop);
    const release = acquire(lock);
    jobs.set(id, controller);
    try {
      controller.signal.throwIfAborted();
      return await run(controller);
    } catch (error) {
      if (controller.signal.aborted)
        throw new ModelError('Evidence processing stopped.');
      if (error instanceof OriginalError) throw new ModelError(error.message);
      throw error;
    } finally {
      release();
      jobs.delete(id);
      wc.removeListener('did-start-navigation', onNavigation);
      wc.removeListener('destroyed', stop);
      wc.removeListener('render-process-gone', stop);
    }
  }

  registerQuickAttachments(
    owner,
    getSettings,
    provider => savedProviderKey(modelFile, safeStorage, provider),
    runJob,
    id => jobs.get(id)?.abort()
  );
  ipcMain.handle(
    'ordin-evidence:attachment',
    (event, id: string, name: string, bytes: Uint8Array, remaining: number) =>
      modelResult(async () => {
        if (!isModelCaller(event, owner()))
          throw new ModelError('Open the Ordin workspace to attach files.');
        return runJob(
          event.sender,
          id,
          'agent-attachment',
          async controller => {
            const signal = AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(600_000),
            ]);
            try {
              return await readAgentAttachment(
                name,
                bytes,
                remaining,
                getSettings,
                provider => savedProviderKey(modelFile, safeStorage, provider),
                signal,
                systemFetch
              );
            } catch (error) {
              if (signal.aborted && !controller.signal.aborted)
                throw new ModelError(
                  'Reading this attachment took too long. Try a shorter file or Import case files.'
                );
              throw error;
            }
          }
        );
      })
  );

  ipcMain.handle('ordin-evidence:process', (event, request: EvidenceRequest) =>
    modelResult(async () => {
      if (
        !isModelCaller(event, owner()) ||
        !request ||
        typeof request.fileId !== 'string' ||
        (request.chatQuestion !== undefined &&
          (typeof request.chatQuestion !== 'string' ||
            !request.chatQuestion.trim() ||
            request.chatQuestion.length > 1200)) ||
        (request.track !== undefined &&
          (!Number.isSafeInteger(request.track) ||
            request.track < 0 ||
            (request.mode !== 'frame' && request.mode !== 'audio')))
      )
        throw new ModelError('Open this file in the Ordin workspace.');
      const id = request.requestId ?? randomUUID(),
        lock = lockFor(request) + (request.chatQuestion ? '/chat' : '');
      return runJob(event.sender, id, lock, async controller => {
        if (
          !request.chatQuestion &&
          (request.mode === 'image' || request.mode === 'pdf-page')
        ) {
          const page =
            request.mode === 'pdf-page' ? (request.page ?? 1) : undefined;
          const content = await store.read(
            request.projectId,
            request.fileId,
            [],
            [],
            page
          );
          if (
            content.passages.some(
              p => p.reading?.review?.decision === 'confirmed'
            )
          )
            throw new ModelError(
              'Undo confirmation in Source text before requesting another reading.'
            );
        }
        const getKey = (provider: ProviderId) =>
          savedProviderKey(modelFile, safeStorage, provider);
        const policy = request.chatQuestion
          ? pinnedSelection(
              store.directory(request.projectId),
              getSettings,
              request.mode === 'audio'
            )
          : undefined;
        const { file, passages } = await store.withOriginal(
          request.projectId,
          request.fileId,
          async original => ({
            file: original.file,
            passages: await processOriginalPassages(
              original.path,
              original.file.name,
              request,
              policy?.settings ?? getSettings,
              getKey,
              controller.signal,
              async (...args) => {
                await original.verify();
                return withUsage(
                  {
                    projectId: request.projectId,
                    job: request.mode === 'audio' ? 'recordings' : 'pictures',
                  },
                  () =>
                    policy
                      ? providerSlot(
                          policy.selection.provider,
                          controller.signal,
                          () => {
                            policy.check();
                            return dispatchEvidence(
                              systemFetch,
                              args,
                              controller.signal
                            );
                          }
                        )
                      : systemFetch(...args)
                );
              },
              request.track
            ),
          })
        );
        controller.signal.throwIfAborted();
        if (request.track !== undefined)
          for (const passage of passages)
            passage.locator += ' · track ' + request.track;

        // Do not overwrite a full transcription or confirmed reading with a
        // narrow answer about one corner. Chat keeps the citation snapshot.
        if (request.chatQuestion)
          return { ...file, observation: passages[0], observations: passages };
        const updatedFile = await store.upsertPassages(
          file.projectId,
          file.id,
          passages,
          request.mode !== 'image' && file.sourceStatus !== 'ready',
          request.mode === 'pdf-page' ? (request.page ?? 1) : undefined
        );
        publish(updatedFile);
        return {
          ...updatedFile,
          observation: passages[0],
          observations: passages,
        };
      });
    })
  );
}

const playable: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
export async function originalResponse(
  request: Request,
  project: string,
  id: string
): Promise<Response> {
  let input: Awaited<ReturnType<DiscoveryStore['openOriginal']>> | undefined;
  try {
    if (!sources || request.method !== 'GET')
      return new Response(null, { status: 404 });
    const query = new URL(request.url).searchParams;
    const preview = query.get('preview'),
      frame = query.get('frame'),
      endParam = query.get('end'),
      audioOnly = query.get('audio') === '1',
      track = query.get('track'),
      secondsText = query.get('seconds');
    const range = request.headers.get('Range');
    // Chromium may request dozens of disjoint byte ranges for one seek.
    // A grid of sampled frames also reads the same original repeatedly.
    // Reuse only a verified fingerprint, still checking for changes before
    // and after every decode. Independent courtroom exports rehash as usual.
    const session = query.get('open');
    const sampleLease =
      frame !== null ? previewWindows.get(query.get('lease') ?? '') : undefined;
    const playback =
      sampleLease?.sampled &&
      sampleLease.projectId === project &&
      sampleLease.fileId === id
        ? true
        : range &&
            preview === null &&
            frame === null &&
            session &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(session)
          ? session
          : false;
    const original = await sources.openOriginal(project, id, true, playback);
    input = original;
    const { file, handle } = original;
    let example: Awaited<ReturnType<typeof recordingPreview>> | undefined;
    if (preview !== null || frame !== null) {
      let verifiedByEncoder = false;
      const start = Number(preview ?? frame);
      const finish = endParam === null ? undefined : Number(endParam);
      const still = frame !== null;
      const stream = track === null ? undefined : Number(track);
      const seconds = secondsText === null ? undefined : Number(secondsText);
      const lease = query.get('lease');
      if (lease === null) {
        if (range) return new Response(null, { status: 404 });
        example = await recordingPreview(
          original.path,
          file.name,
          start,
          request.signal,
          stream,
          seconds,
          finish,
          still,
          audioOnly
        );
      } else {
        const window = previewWindows.get(lease);
        if (
          !window ||
          window.projectId !== project ||
          window.fileId !== id ||
          window.start !== start ||
          window.end !== finish ||
          (window.frame === true) !== still ||
          (window.audioOnly === true) !== audioOnly ||
          window.track !== stream ||
          window.seconds !== seconds
        )
          return new Response(null, { status: 404 });
        const identity = original.sha256 ?? original.fingerprint;
        if (
          window.originalIdentity !== undefined &&
          window.originalIdentity !== identity
        )
          throw new OriginalError('changed');
        window.originalIdentity = identity;
        if (!window.result) {
          verifiedByEncoder = true;
          const result = recordingPreview(
            original.path,
            file.name,
            start,
            window.controller.signal,
            stream,
            seconds,
            finish,
            still,
            audioOnly,
            window.sampled
          ).then(async result => {
            await original.verify();
            await original.checkLink();
            return result;
          });
          window.result = result;
          void result.catch(() => {
            if (window.result === result) window.result = undefined;
          });
        }
        example = await window.result;
        window.controller.signal.throwIfAborted();
      }
      if (!verifiedByEncoder) {
        await original.verify();
        await original.checkLink();
      }
      request.signal.throwIfAborted();
    }
    const mime =
      example?.mime ?? playable[path.extname(file.name).toLowerCase()];
    const size = example?.bytes.byteLength ?? file.size;
    if (!mime) return new Response(null, { status: 415 });
    const headers = new Headers({
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    let start = 0,
      end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match && (match[1] || match[2])) {
        if (!match[1]) start = Math.max(0, size - Number(match[2]));
        else {
          start = Number(match[1]);
          if (match[2]) end = Math.min(end, Number(match[2]));
        }
      } else start = -1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start > end
      )
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': 'bytes */' + size },
        });
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    }
    headers.set('Content-Length', String(end - start + 1));
    const status = range ? 206 : 200;
    if (example)
      return new Response(example.bytes.subarray(start, end + 1), {
        status,
        headers,
      });
    let body: ReadableStream<Uint8Array> | null = null;
    if (file.size) {
      const stream = Readable.from(
        (async function* () {
          for await (const chunk of handle.createReadStream({
            start,
            end,
            highWaterMark: 1024 * 1024,
            autoClose: false,
          })) {
            if (original.sha256) await original.check();
            yield chunk;
          }
        })(),
        { objectMode: false }
      );
      stream.once('close', () => void handle.close().catch(() => {}));
      body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
      input = undefined;
    }
    return new Response(body, { status, headers });
  } catch (error) {
    return new Response(null, {
      status:
        error instanceof OriginalError && error.state === 'changed' ? 409 : 404,
    });
  } finally {
    await input?.handle.close().catch(() => {});
  }
}
