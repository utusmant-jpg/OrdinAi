import { ipcMain, type WebContents } from 'electron';

import {
  type CaseBrainDigest,
  type CaseBrainStatus,
  emptyCaseBrain,
  overviewSections,
  reviewStates,
} from '../../shared/ordin-case-brain';
import type { EvidenceSettings } from '../../shared/ordin-evidence';
import {
  isGatewayProvider,
  type ModelSelection,
  type ProviderId,
  PROVIDERS,
} from '../../shared/ordin-models';
import { fileReadEstimate } from '../../shared/ordin-pricing';
import { type DiscoveryStore, validProjectId } from '../discovery/store';
import { anthropicChat } from '../models/anthropic';
import { modelResult } from '../models/connections';
import { gatewayOptions, noZdrRoute } from '../models/gateway';
import { isModelCaller } from '../models/ipc';
import { clippedReply, ModelError } from '../models/model-error';
import { providerApiUrl, providerLimit } from '../models/provider';
import { systemFetch } from '../network';
import { withUsage } from '../usage/meter';
import { CaseBrain, type CaseBrainModelRequest } from './case-brain';
import { FileReader } from './file-reading';
import {
  fileReadingSelection,
  overviewSelection,
  processingSelection,
} from './settings';

let active: CaseBrain | undefined;

/**
 * Tell the case brain that a matter's saved passages changed (import, OCR,
 * PDF indexing, image review or a recording checkpoint). Cheap and safe to
 * call often: changes are coalesced and only new passages are sent.
 */
export function caseBrainSourceChanged(
  projectId: string | undefined,
  quietMs?: number
) {
  if (active && validProjectId(projectId)) active.schedule(projectId, quietMs);
}
/** A matter was deleted: stop building its overview. */
export function caseBrainForget(projectId: string) {
  if (validProjectId(projectId)) active?.forget(projectId);
}
/** Cloud processing settings changed: look at known matters again. */
export function caseBrainSettingsChanged() {
  active?.wake();
}

/**
 * The model the case brain uses: the same consent gate as cloud media
 * processing, with its own overview model choice (by default the low-cost
 * recommended one). A Gemini transcription model also answers text. Returns undefined when cloud processing is off.
 */
export function caseBrainSelection(
  settings: EvidenceSettings
): ModelSelection | undefined {
  try {
    return overviewSelection(settings);
  } catch {
    try {
      const audio = processingSelection(settings, true);
      return audio.provider === 'gemini' ? audio : undefined;
    } catch {
      return undefined;
    }
  }
}

function record(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, any>)
    : {};
}

/**
 * The overview copies names, times and short quotes out of passages; it does
 * not need a reasoning model's default deliberation, which made each request
 * take about a minute. Low effort keeps the same instructions and quote
 * checks while answering several times faster.
 */
function extractionEffort(model: string) {
  return /^(?:gpt-5|o\d)/.test(model) && !/-chat\b/.test(model)
    ? { reasoning_effort: 'low' as const }
    : {};
}

export async function caseBrainModelCall(
  selection: ModelSelection,
  key: string,
  request: CaseBrainModelRequest,
  signal: AbortSignal,
  transport: typeof fetch = systemFetch
) {
  const timed = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  if (PROVIDERS[selection.provider].api === 'anthropic') {
    const reply = await anthropicChat(
      {
        model: selection.model,
        // Copying names, times and quotes needs little deliberation.
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      },
      key,
      transport,
      timed
    );
    // Even parseable JSON may be an incomplete response.
    const reason = reply.choices[0]?.finish_reason;
    if (clippedReply(reason) || reason === 'refusal') return '';
    const content = reply.choices[0]?.message.content;
    return typeof content === 'string' ? content : '';
  }
  const openai = PROVIDERS[selection.provider].api === 'openai';
  const response = await transport(
    openai
      ? providerApiUrl(selection.provider, 'chat/completions')
      : 'https://generativelanguage.googleapis.com/v1beta/models/' +
          encodeURIComponent(selection.model) +
          ':generateContent',
    {
      method: 'POST',
      headers: openai
        ? {
            Authorization: 'Bearer ' + key,
            'Content-Type': 'application/json',
          }
        : { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      signal: timed,
      redirect: 'error',
      body: JSON.stringify(
        openai
          ? {
              model: selection.model,
              ...(selection.provider === 'openai'
                ? { store: false, ...extractionEffort(selection.model) }
                : {}),
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: request.user },
              ],
              ...gatewayOptions(selection.provider),
            }
          : {
              systemInstruction: { parts: [{ text: request.system }] },
              contents: [{ role: 'user', parts: [{ text: request.user }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }
      ),
    }
  );
  if (response.status === 429 || response.status === 402)
    throw await providerLimit(selection.provider, response);
  if (isGatewayProvider(selection.provider) && response.status === 400) {
    const refused = await noZdrRoute(response);
    if (refused) throw refused;
  }
  if (!response.ok) throw new Error('Model request failed: ' + response.status);
  const data = record(await response.json());
  if (openai) {
    const reason = record(data.choices?.[0]).finish_reason;
    if (
      clippedReply(reason) ||
      reason === 'content_filter' ||
      reason === 'refusal' ||
      record(record(data.choices?.[0]).message).refusal
    )
      return '';
    const content = record(record(data.choices?.[0]).message).content;
    return typeof content === 'string' ? content : '';
  }
  const reason = record(data.candidates?.[0]).finishReason;
  if (reason && reason !== 'STOP') return '';
  const parts = record(record(data.candidates?.[0]).content).parts;
  return Array.isArray(parts)
    ? parts
        .filter(part => record(part).thought !== true)
        .map(part => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
    : '';
}

export function registerCaseBrain(
  owner: () => WebContents | undefined,
  store: DiscoveryStore,
  root: string,
  settings: () => EvidenceSettings,
  key: (provider: ProviderId) => string
) {
  const selection = () => {
    try {
      return caseBrainSelection(settings());
    } catch {
      return undefined;
    }
  };
  const brain = new CaseBrain({
    backgroundReview: true,
    list: projectId => store.list(projectId),
    read: (projectId, fileId) => store.read(projectId, fileId),
    directory: projectId => store.directory(projectId),
    enabled: () => !!selection(),
    modelLabel: () => {
      const chosen = selection();
      return chosen && chosen.provider + ' · ' + chosen.model;
    },
    complete: async (request, signal, projectId) => {
      const chosen = selection();
      if (!chosen) throw new Error('Cloud processing is off.');
      return withUsage({ projectId, job: 'overview' }, () =>
        caseBrainModelCall(chosen, key(chosen.provider), request, signal)
      );
    },
    notify: (status: CaseBrainStatus) => {
      const target = owner();
      if (target && !target.isDestroyed())
        target.send('ordin-case-brain:progress', status);
    },
  });
  active = brain;
  ipcMain.handle(
    'ordin-case-brain:page',
    async (event, projectId: unknown, raw: unknown) => {
      const request = record(raw);
      if (
        !validProjectId(projectId) ||
        !isModelCaller(event, owner()) ||
        !overviewSections.includes(request.section)
      )
        throw new Error('This overview is unavailable.');
      const focus = record(request.focus);
      const field = (v: unknown) =>
        typeof v === 'string' ? v.slice(0, 4000) : undefined;
      return brain.page(projectId, {
        ...(['brief', 'people', 'timeline', 'all'].includes(focus.view)
          ? {
              focus: {
                view: focus.view,
                query: field(focus.query),
                id: field(focus.id),
                filter: field(focus.filter),
                mode: field(focus.mode),
                offset: Number.isSafeInteger(focus.offset)
                  ? Math.max(0, focus.offset)
                  : 0,
                size: Number.isSafeInteger(focus.size)
                  ? Math.max(1, Math.min(100, focus.size))
                  : 30,
              },
            }
          : {}),
        section: request.section,
        query:
          typeof request.query === 'string' ? request.query.slice(0, 4000) : '',
        offset: Number.isSafeInteger(request.offset) ? request.offset : 0,
        size: Number.isSafeInteger(request.size) ? request.size : 40,
        state:
          request.state === 'all' || reviewStates.includes(request.state)
            ? request.state
            : 'pending',
      });
    }
  );
  ipcMain.handle(
    'ordin-case-brain:rename-person',
    (event, projectId, id, name) =>
      validProjectId(projectId) &&
      isModelCaller(event, owner()) &&
      typeof id === 'string' &&
      typeof name === 'string' &&
      name.length <= 150
        ? brain.renamePerson(projectId, id, name)
        : false
  );
  ipcMain.handle(
    'ordin-case-brain:review',
    async (event, projectId: unknown, id: unknown, state: unknown) => {
      if (
        !validProjectId(projectId) ||
        !isModelCaller(event, owner()) ||
        typeof id !== 'string' ||
        !/^[a-f0-9]{64}$/.test(id)
      )
        return false;
      const value = reviewStates.find(s => s === state);
      return value ? brain.review(projectId, id, value) : false;
    }
  );
  ipcMain.handle('ordin-case-brain:get', async (event, projectId: unknown) => {
    if (!validProjectId(projectId)) return emptyCaseBrain('');
    try {
      if (!isModelCaller(event, owner())) return emptyCaseBrain(projectId);
      brain.schedule(projectId);
      return await brain.get(projectId);
    } catch {
      return emptyCaseBrain(projectId);
    }
  });
  ipcMain.handle(
    'ordin-case-brain:status',
    (event, projectId: unknown, matterName: unknown) => {
      const id =
        validProjectId(projectId) && isModelCaller(event, owner())
          ? projectId
          : '';
      try {
        if (id && isModelCaller(event, owner())) {
          if (typeof matterName === 'string')
            void brain.setMatter(id, matterName).catch(() => {});
          brain.schedule(id);
        }
        return brain.status(id);
      } catch {
        return {
          projectId: id,
          state: 'idle',
          pendingFiles: 0,
          revision: 0,
          updatedAt: Date.now(),
        };
      }
    }
  );
  ipcMain.handle(
    'ordin-case-brain:digest',
    async (
      event,
      projectId: unknown,
      question?: unknown
    ): Promise<CaseBrainDigest> => {
      try {
        if (!validProjectId(projectId) || !isModelCaller(event, owner()))
          return { text: '', citations: [] };
        return await brain.digest(
          projectId,
          typeof question === 'string' ? question.slice(0, 4000) : ''
        );
      } catch {
        return { text: '', citations: [] };
      }
    }
  );
  registerFileReading(owner, store, settings, key);
  // Resume matters that already have an overview, once startup has settled.
  const startup = setTimeout(() => void brain.resumeSaved(root), 20_000);
  startup.unref?.();
  return () => {
    clearTimeout(startup);
    brain.close();
    if (active === brain) active = undefined;
  };
}

/**
 * Reading each file on its own, asked for from chat. The estimate reads only
 * saved text sizes; nothing is sent until a file is read.
 */
function registerFileReading(
  owner: () => WebContents | undefined,
  store: DiscoveryStore,
  settings: () => EvidenceSettings,
  key: (provider: ProviderId) => string
) {
  const reading = new Map<string, AbortController>();
  const reader = new FileReader({
    read: (projectId, fileId) => store.read(projectId, fileId),
    directory: projectId => store.directory(projectId),
    complete: (request, signal, projectId, model) => {
      const chosen = fileReadingSelection(settings());
      if (chosen.provider + ':' + chosen.model !== model)
        throw new ModelError(
          'The file model changed. Retry with the selected model.'
        );
      return withUsage({ projectId, job: 'files' }, () =>
        caseBrainModelCall(chosen, key(chosen.provider), request, signal)
      );
    },
  });
  const version = async (projectId: string, fileId: string) => {
    const file = (await store.list(projectId)).find(item => item.id === fileId);
    if (!file) throw new ModelError('That file is no longer in this matter.');
    return file;
  };
  const chosenModel = () => {
    const chosen = fileReadingSelection(settings());
    return {
      chosen,
      id: chosen.provider + ':' + chosen.model,
      label: PROVIDERS[chosen.provider].name + ' · ' + chosen.model,
    };
  };
  ipcMain.handle(
    'ordin-file-reading:estimate',
    (event, projectId: unknown, fileIds: unknown) =>
      modelResult(async () => {
        if (
          !isModelCaller(event, owner()) ||
          !validProjectId(projectId) ||
          !Array.isArray(fileIds) ||
          fileIds.length > 2000 ||
          fileIds.some(id => typeof id !== 'string' || id.length > 200)
        )
          throw new ModelError('These files cannot be read.');
        const { chosen, id, label } = chosenModel();
        const files = await store.list(projectId);
        const wanted = new Set(fileIds as string[]);
        let kept = 0;
        const sizes: number[] = [];
        for (const file of files) {
          if (!wanted.has(file.id)) continue;
          if (await reader.kept(projectId, file, id)) {
            kept++;
            continue;
          }
          const { passages } = await store.read(projectId, file.id);
          sizes.push(
            passages.reduce(
              (sum, passage) =>
                sum + passage.text.length + passage.locator.length,
              0
            )
          );
        }
        const cost = fileReadEstimate(chosen.provider, chosen.model, sizes);
        return {
          model: label,
          files: wanted.size,
          kept,
          characters: sizes.reduce((sum, size) => sum + size, 0),
          ...(cost === undefined ? {} : { cost }),
        };
      })
  );
  ipcMain.handle(
    'ordin-file-reading:read',
    (event, projectId: unknown, fileId: unknown, requestId: unknown) =>
      modelResult(async () => {
        if (
          !isModelCaller(event, owner()) ||
          !validProjectId(projectId) ||
          typeof fileId !== 'string' ||
          fileId.length > 200 ||
          typeof requestId !== 'string' ||
          !/^[\da-f-]{36}$/i.test(requestId) ||
          reading.has(requestId)
        )
          throw new ModelError('This file cannot be read.');
        const controller = new AbortController();
        reading.set(requestId, controller);
        try {
          const { id } = chosenModel();
          return await reader.read(
            projectId,
            await version(projectId, fileId),
            id,
            controller.signal
          );
        } catch (error) {
          if (controller.signal.aborted)
            throw new ModelError('Reading stopped.');
          throw error;
        } finally {
          reading.delete(requestId);
        }
      })
  );
  ipcMain.handle('ordin-file-reading:cancel', (event, requestId: unknown) =>
    modelResult(() => {
      if (!isModelCaller(event, owner()) || typeof requestId !== 'string')
        return false;
      const controller = reading.get(requestId);
      controller?.abort();
      return !!controller;
    })
  );
}
