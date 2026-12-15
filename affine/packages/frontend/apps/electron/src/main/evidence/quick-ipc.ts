import { constants, createReadStream } from 'node:fs';
import { copyFile } from 'node:fs/promises';

import {
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';

import type {
  EvidenceSettings,
  QuickReading,
} from '../../shared/ordin-evidence';
import type { ProviderId } from '../../shared/ordin-models';
import { sourceFormat } from '../discovery/limits';
import { previewSavedPdf } from '../discovery/run-pdf-worker';
import { modelResult } from '../models/connections';
import { isModelCaller } from '../models/ipc';
import { ModelError } from '../models/model-error';
import { systemFetch } from '../network';
import { readAttachmentPath } from './agent-attachment';
import { getQuickStore } from './quick-store';

type RunJob = <T>(
  wc: WebContents,
  id: string,
  lock: string,
  run: (controller: AbortController) => Promise<T>
) => Promise<T>;
const previewBytes = 8192;
function preview(text: string) {
  return new TextDecoder()
    .decode(Buffer.from(text.slice(0, previewBytes)).subarray(0, previewBytes))
    .replace(/\uFFFD$/, '');
}

// A text original is its own reading. Check even the final block before
// publishing it, without a second on-disk copy or one very large JS string.
export async function inspectQuickText(
  file: string,
  signal: AbortSignal,
  progress: (bytes: number) => void
) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let prefix = '',
    count = 0,
    hasText = false;
  const invalid = () => new ModelError('Choose a readable UTF-8 text file.');
  try {
    for await (const chunk of createReadStream(file, {
      highWaterMark: 1024 * 1024,
      signal,
    })) {
      const part = decoder.decode(chunk, { stream: true });
      if (part.includes('\0')) throw invalid();
      if (!hasText) {
        const start = part.search(/\S/);
        if (start >= 0) {
          hasText = true;
          prefix = part.slice(
            start < previewBytes - 4 ? 0 : start,
            start + previewBytes
          );
        }
      } else if (prefix.length < previewBytes)
        prefix += part.slice(0, previewBytes - prefix.length);
      count += chunk.length;
      progress(count);
    }
    decoder.decode();
  } catch (e) {
    signal.throwIfAborted();
    if (e instanceof TypeError) throw invalid();
    throw e;
  }
  if (!hasText) throw new ModelError('This file contains no readable text.');
  return { note: preview(prefix), noteBytes: count };
}

export function registerQuickAttachments(
  owner: () => WebContents | undefined,
  getSettings: () => EvidenceSettings,
  getKey: (provider: ProviderId) => string,
  runJob: RunJob,
  cancel: (id: string) => void
) {
  const pending = new Map<
    string,
    { sender: WebContents; name: string; size: number; reading: boolean }
  >();
  const watching = new WeakSet<WebContents>();
  async function abort(id: string) {
    if (!pending.delete(id)) return false;
    cancel(id);
    await getQuickStore().abandon(id);
    return true;
  }
  function watch(wc: WebContents) {
    if (watching.has(wc)) return;
    watching.add(wc);
    const clear = () => {
      for (const [id, entry] of pending)
        if (entry.sender === wc) void abort(id).catch(() => {});
    };
    wc.once('destroyed', clear);
    wc.on('render-process-gone', clear);
    wc.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) clear();
    });
  }
  function register<A extends unknown[], T>(
    name: string,
    run: (sender: WebContents, id: string, ...args: A) => Promise<T>
  ) {
    ipcMain.handle(
      'ordin-quick:' + name,
      (event: IpcMainInvokeEvent, id: string, ...args: A) =>
        modelResult(async () => {
          if (
            !isModelCaller(event, owner()) ||
            typeof id !== 'string' ||
            !/^([a-f0-9]{8})-([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
          )
            throw new ModelError('Open the attachment in Quick chat.');
          try {
            return await run(event.sender, id, ...args);
          } catch (e) {
            if (e instanceof ModelError) throw e;
            if ((e as NodeJS.ErrnoException).code === 'ENOSPC')
              throw new ModelError(
                'There is not enough space on this device. Free up space and try again.'
              );
            throw new ModelError(
              'Ordin could not read or save this attachment. Please try again.'
            );
          }
        })
    );
  }
  const entryFor = (wc: WebContents, id: string) => {
    const entry = pending.get(id);
    if (!entry || entry.sender !== wc || entry.reading)
      throw new ModelError('This attachment is no longer waiting to be read.');
    return entry;
  };
  register('begin', async (wc, id, name: string, size: number) => {
    if (pending.has(id) || pending.size >= 12)
      throw new ModelError('Wait for the current files to finish reading.');
    watch(wc);
    pending.set(id, { sender: wc, name, size, reading: false });
    try {
      await getQuickStore().begin(id, name, size);
    } catch (e) {
      pending.delete(id);
      throw e;
    }
    return true;
  });
  register('append', async (wc, id, offset: number, bytes: Uint8Array) => {
    entryFor(wc, id);
    await getQuickStore().append(id, offset, bytes);
    return true;
  });
  register('abort', async (wc, id) =>
    pending.has(id)
      ? pending.get(id)?.sender === wc
        ? abort(id)
        : false
      : getQuickStore().abandon(id)
  );
  register('finish', async (wc, id) => {
    const entry = entryFor(wc, id);
    entry.reading = true;
    const store = getQuickStore();
    try {
      return await runJob<QuickReading>(
        wc,
        id,
        'quick/' + id,
        async controller => {
          const signal = controller.signal;
          const progress = (done: number, total: number, stage: string) => {
            if (!signal.aborted && !wc.isDestroyed())
              wc.send('ordin-quick:progress', { id, done, total, stage });
          };
          const file = await store.finish(id);
          signal.throwIfAborted();
          if (sourceFormat(entry.name) === 'text') {
            const result = await inspectQuickText(file, signal, n =>
              progress(n, entry.size, 'Reading text')
            );
            signal.throwIfAborted();
            await store.commitText(id);
            return result;
          }
          const note = await readAttachmentPath(
            entry.name,
            file,
            getSettings,
            getKey,
            signal,
            systemFetch,
            progress
          );
          signal.throwIfAborted();
          if (!note.trim())
            throw new ModelError('This file contains no readable text.');
          await store.commit(id, note);
          return { note: preview(note), noteBytes: Buffer.byteLength(note) };
        }
      );
    } catch (e) {
      await store.abandon(id).catch(() => {});
      throw e;
    } finally {
      pending.delete(id);
    }
  });
  register('note', async (_, id) => getQuickStore().readNote(id));
  register('note-chunk', async (_, id, offset: number, length: number) =>
    getQuickStore().readNoteChunk(id, offset, length)
  );
  register('pdf', async (_, id, page: number) => {
    const file = await getQuickStore().original(id);
    if (
      sourceFormat(file.name) !== 'pdf' ||
      !Number.isSafeInteger(page) ||
      page < 1
    )
      throw new ModelError('Choose a page in this PDF.');
    return previewSavedPdf(file.path, page, 1800);
  });
  register('save', async (wc, id) => {
    const parent = BrowserWindow.fromWebContents(wc);
    if (!parent) return false;
    const file = await getQuickStore().original(id);
    const dest = await dialog.showSaveDialog(parent, {
      title: 'Save original',
      defaultPath: file.name,
    });
    if (dest.canceled || !dest.filePath) return false;
    try {
      await copyFile(file.path, dest.filePath, constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        throw new ModelError(
          'Choose a different name to keep the existing file.'
        );
      throw e;
    }
    return true;
  });
}
