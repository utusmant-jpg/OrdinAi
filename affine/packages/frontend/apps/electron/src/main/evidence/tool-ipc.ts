import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import type { EvidenceSettings } from '../../shared/ordin-evidence';
import type { ProviderId } from '../../shared/ordin-models';
import type { RecordingTool } from '../../shared/ordin-recordings';
import { extractLocalFile } from '../discovery/run-worker';
import { DiscoveryStore } from '../discovery/store';
import { isModelCaller } from '../models/ipc';
import { ModelError } from '../models/model-error';
import { systemFetch } from '../network';
import { withUsage } from '../usage/meter';
import { printRecordingReport } from '../work/render';
import { caseBrainModelCall, caseBrainSelection } from './case-brain-ipc';
import {
  guardedDispatch,
  pinPreparation,
  prepareOnce,
  providerSlot,
  UncertainBillingError,
} from './preparation-guard';
import { withRetryProgress } from './process';
import { createRecordingEngine } from './recording-ipc';
import {
  Journal,
  journalPath,
  resultPassages,
  speakerEstimates,
} from './recording-journal';
import { processingSelection } from './settings';
import {
  reportName,
  type SavedJob,
  saveReports,
  ToolQueue,
} from './tool-queue';
import { analyzeVideo, recordingReport, reportRows } from './tool-report';
import {
  captureSelections,
  loadQueue,
  persistQueue,
  readVerifiedFile,
  selectedDigest,
  verifyReport,
  writeVerifiedFile,
} from './tool-storage';

export function registerRecordingTools(
  owner: () => WebContents | undefined,
  userData: string,
  settings: () => EvidenceSettings,
  key: (provider: ProviderId) => string
) {
  const root = path.join(userData, 'ordin-tools');
  const manifest = path.join(root, 'queue.json');
  // This store has no case callbacks. No tool file is added to workspace
  // search, linked to an open matter or sent to case overview.
  const store = new DiscoveryStore(path.join(root, 'jobs'), extractLocalFile);
  const { index, blocked } = createRecordingEngine(store, settings, key);
  const output = (id: string) => path.join(store.directory(id), 'report.pdf');
  const run = async (
    job: SavedJob,
    signal: AbortSignal,
    retryBefore?: number
  ) => {
    const id = job.id;
    const source = path.join(store.directory(id), 'report.json');
    const print = async (inputs: Parameters<typeof recordingReport>) => {
      signal.throwIfAborted();
      const pdf = await printRecordingReport(recordingReport(...inputs));
      signal.throwIfAborted();
      job.reportDigest = await writeVerifiedFile(output(id), pdf);
    };
    // A verified report can be reprinted offline, with the original settings
    // and observations, even after a drive is disconnected.
    if (job.reprintDigest) {
      job.phase = 'Rebuilding PDF';
      const cached = await readVerifiedFile(source, job.reprintDigest).catch(
        () => null
      );
      if (cached) {
        await print(JSON.parse(cached.toString('utf8')));
        return;
      }
      delete job.reprintDigest;
      get().save();
      throw new ModelError(
        'Saved report data is unavailable. Retry with the original recording.'
      );
    }
    blocked.clear();
    if (!settings().preferences.cloudEnabled)
      throw new ModelError(
        'Enable reading in Settings → Reading your files, then retry.'
      );
    if (!job.fileId) {
      if (!job.selection) job.needsSelection = true;
      job.phase = 'Verifying the selected file';
      const selected = await selectedDigest(job);
      signal.throwIfAborted();
      const existing = await store.list(id);
      const file =
        existing[0] ??
        (await store.importPaths(id, [job.path], selected)).files[0];
      if (!file)
        throw new ModelError(
          'Could not open this file. Check that the original is available.'
        );
      if (file.sha256 !== selected)
        throw new ModelError(
          'The selected recording changed. Add the file again.'
        );
      job.fileId = file.id;
      get().save();
    }
    const fileId = job.fileId;
    signal.throwIfAborted();
    job.phase = 'Checking tracks and duration';
    const previous = await index.prepare(id, fileId, signal);
    signal.throwIfAborted();
    const video = job.kind === 'video';
    if (video ? !previous.visualTotal : !previous.audioTotal)
      throw new ModelError(
        video
          ? 'No playable video track was found.'
          : 'No playable audio track was found.'
      );
    if (!video && previous.visualTotal)
      throw new ModelError('This file includes video. Use Video analyzer.');
    const directory = store.directory(id);
    const original = await store.getFile(id, fileId);
    if (!original.sha256)
      throw new ModelError('Could not verify the recording.');
    const hash = original.sha256;
    signal.throwIfAborted();
    const current = settings();
    const summaryModel = video ? caseBrainSelection(current) : undefined;
    if (video && !summaryModel)
      throw new ModelError(
        'Choose an overview model in Settings → AI account for video summaries.'
      );
    if (previous.audioDone < previous.audioTotal)
      processingSelection(current, true);
    if (previous.visualDone < previous.visualTotal)
      processingSelection(current, false);
    pinPreparation(directory, current, true);
    const waits = new Map<number, () => string>();
    const progress = (state: typeof previous) => {
      job.phase =
        waits.values().next().value?.() ??
        (video ? 'Analyzing frames and audio' : 'Transcribing audio');
      job.total = state.total;
      job.done = state.done;
    };
    progress(previous);
    const stop = () => index.stop(id, fileId);
    signal.addEventListener('abort', stop, { once: true });
    let reading = true,
      polling = false;
    const readProgress = async () => {
      if (polling) return;
      polling = true;
      try {
        const state = await index.state(id, fileId).catch(() => null);
        if (state && reading && !signal.aborted) progress(state);
      } finally {
        polling = false;
      }
    };
    const poll = setInterval(() => {
      readProgress().catch(() =>
        console.warn('Recording progress is unavailable.')
      );
    }, 700);
    let nextWait = 0;
    let state = previous;
    try {
      if (state.uncertain && !retryBefore) throw new UncertainBillingError();
      if (state.done !== state.total || state.issues || state.pending)
        state = await withRetryProgress(
          (attempt, limit, delay) => {
            const token = ++nextWait;
            const due = Date.now() + delay;
            waits.set(
              token,
              () =>
                'Service busy · attempt ' +
                attempt +
                ' of ' +
                limit +
                ' in ' +
                Math.max(1, Math.ceil((due - Date.now()) / 1000)) +
                's'
            );
            return () => {
              waits.delete(token);
            };
          },
          () => index.start(id, fileId, 'evidence', retryBefore)
        );
      if (state.uncertain) throw new UncertainBillingError();
      if (state.issues || state.pending || state.done !== state.total)
        throw new ModelError(
          state.firstIssue?.reason ||
            'Some intervals are missing. Resume to finish.'
        );
      progress(state);
    } catch (error) {
      const latest = await index.state(id, fileId).catch(() => null);
      if (latest?.uncertain || error instanceof UncertainBillingError)
        job.uncertain = true;
      throw error;
    } finally {
      reading = false;
      clearInterval(poll);
      signal.removeEventListener('abort', stop);
    }
    signal.throwIfAborted();
    const dir = journalPath(store.directory(id, fileId));
    const journal = await Journal.open(dir);
    const estimates = await speakerEstimates(
      dir,
      [...journal.results()].flatMap(resultPassages)
    );
    const rows = reportRows(state.plan, journal, estimates);
    const analysis = video
      ? await analyzeVideo(
          rows,
          async (system, content) => {
            signal.throwIfAborted();
            const selection = caseBrainSelection(settings());
            if (
              !selection ||
              selection.provider !== summaryModel?.provider ||
              selection.model !== summaryModel.model
            )
              throw new ModelError(
                'The overview model changed. Retry to use the new settings.'
              );
            const model = selection.provider + ':' + selection.model;
            const digest = createHash('sha256')
              .update(JSON.stringify([system, content]))
              .digest('hex');
            try {
              return await prepareOnce(
                directory,
                {
                  projectId: id,
                  sha256: hash,
                  model,
                  unit: { summary: digest },
                },
                retryBefore ?? false,
                async () => {
                  const raw = await providerSlot(
                    selection.provider,
                    signal,
                    () => {
                      signal.throwIfAborted();
                      const live = caseBrainSelection(settings());
                      if (
                        live?.provider !== selection.provider ||
                        live.model !== selection.model
                      )
                        throw new ModelError(
                          'The overview model changed. Retry to use the new settings.'
                        );
                      return withUsage({ projectId: id, job: 'overview' }, () =>
                        caseBrainModelCall(
                          selection,
                          key(selection.provider),
                          { system, user: content },
                          signal,
                          (...args) =>
                            guardedDispatch(() => systemFetch(...args))
                        )
                      );
                    }
                  );
                  return raw;
                }
              );
            } catch (error) {
              if (error instanceof UncertainBillingError) job.uncertain = true;
              throw error;
            }
          },
          (done, total) => {
            job.phase =
              done === total
                ? 'Combining the analysis'
                : 'Writing the analysis';
            job.done = done;
            job.total = total;
          }
        )
      : undefined;
    signal.throwIfAborted();
    job.phase = 'Creating PDF';
    delete job.total;
    delete job.done;
    if ((await store.originalDigest(id, fileId)) !== hash)
      throw new ModelError('The original changed during processing.');
    const inputs: Parameters<typeof recordingReport> = [
      job.kind,
      job.name,
      state.plan,
      rows,
      analysis,
      { id, sha256: hash },
    ];
    job.reprintDigest = await writeVerifiedFile(source, JSON.stringify(inputs));
    get().save();
    await print(inputs);
  };
  let tools: ToolQueue | undefined;
  let recovered = false;
  const get = () =>
    (tools ??= new ToolQueue(
      loadQueue(manifest, () => {
        recovered = true;
      }),
      jobs => persistQueue(manifest, jobs),
      run,
      async id => {
        await store.deleteProject(id);
      }
    ));
  const verify = async (id: string, destination: string) => {
    if (!(await verifyReport(destination, get().reportDigest(id)))) {
      await get().checkReports(
        async job =>
          job.id !== id || (await verifyReport(output(id), job.reportDigest))
      );
      throw new Error('The PDF could not be verified.');
    }
  };
  // Verify ready files once per opening and again on the actual exported bytes.
  let opened: Promise<void> | undefined;
  function allowed(event: IpcMainInvokeEvent) {
    if (!isModelCaller(event, owner())) throw new Error('Open Tools in Ordin.');
  }
  const add = async (kind: RecordingTool, files: string[]) => {
    if (
      !['audio', 'video'].includes(kind) ||
      !Array.isArray(files) ||
      !files.every(f => typeof f === 'string' && path.isAbsolute(f))
    )
      throw new Error('Choose local recordings.');
    get().add(kind, files, await captureSelections(files));
  };
  ipcMain.handle('ordin-tools:recovered', event => {
    allowed(event);
    get();
    return recovered;
  });
  ipcMain.handle('ordin-tools:list', async (event, refresh: boolean) => {
    allowed(event);
    if (!opened || refresh)
      opened = get().checkReports(job =>
        verifyReport(output(job.id), job.reportDigest)
      );
    try {
      await opened;
    } catch (error) {
      opened = undefined;
      throw error;
    }
    return get().list();
  });
  ipcMain.handle('ordin-tools:choose', async (event, kind: RecordingTool) => {
    allowed(event);
    const audio = kind === 'audio';
    const result = await dialog.showOpenDialog({
      title: audio ? 'Transcribe audio' : 'Analyze videos',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: audio ? 'Audio recordings' : 'Videos',
          extensions: (audio
            ? 'mp3 wav flac m4a ogg aac aiff aif aifc wma w64 sph sphere nist opus oga mka'
            : 'mp4 mov webm m4v avi mkv wmv 3gp 3g2 ts mts m2ts mpg mpeg vob asf mxf flv dav'
          ).split(' '),
        },
      ],
    });
    if (!result.canceled) await add(kind, result.filePaths);
  });
  ipcMain.handle('ordin-tools:add', (event, kind, files) => {
    allowed(event);
    return add(kind, files);
  });
  ipcMain.handle('ordin-tools:save-many', async (event, ids: string[]) => {
    allowed(event);
    if (!Array.isArray(ids)) throw new Error('Select completed reports.');
    const selected = new Set(ids);
    const jobs = get()
      .list()
      .filter(job => job.state === 'ready' && selected.has(job.id));
    if (!jobs.length) return;
    const choice = await dialog.showOpenDialog({
      title: 'Save finished PDFs',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return;
    const result = await saveReports(jobs, choice.filePaths[0], output, verify);
    if (result.failed)
      await get().checkReports(job =>
        verifyReport(output(job.id), job.reportDigest)
      );
    return result;
  });
  ipcMain.handle(
    'ordin-tools:action',
    async (event, id: string, action: string) => {
      allowed(event);
      const job = get()
        .list()
        .find(j => j.id === id);
      if (!job) return;
      if (action !== 'save') return get().change(id, action);
      if (job.state !== 'ready') return;
      const result = await dialog.showSaveDialog({
        defaultPath: reportName(job) + '.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!result.canceled && result.filePath) {
        if (!/\.pdf$/i.test(result.filePath))
          throw new Error('Choose a PDF filename.');
        const temp = path.join(
          path.dirname(result.filePath),
          '.ordin-' + randomUUID() + '.tmp'
        );
        try {
          await copyFile(output(id), temp, constants.COPYFILE_EXCL).catch(
            async error => {
              await get().checkReports(
                async j =>
                  j.id !== id ||
                  (await verifyReport(output(id), j.reportDigest))
              );
              throw error;
            }
          );
          await verify(id, temp);
          await rename(temp, result.filePath);
        } finally {
          await rm(temp, { force: true }).catch(() => {});
        }
      }
    }
  );
  return () => tools?.stop();
}
