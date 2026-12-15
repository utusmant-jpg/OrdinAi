import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  shell,
  type WebContents,
} from 'electron';

import {
  caseQueryLimits,
  type ImportProgress,
  type RedactedPdfReference,
  type TeamPacketRequest,
} from '../../shared/ordin-discovery';
import {
  caseBrainForget,
  caseBrainSourceChanged,
} from '../evidence/case-brain-ipc';
import { registerEvidenceProcessing } from '../evidence/processing-ipc';
import { matterDeleted, matterSourceChanged } from '../evidence/recording-ipc';
import { isModelCaller } from '../models/ipc';
import { presentationGrant } from '../presentation-grant';
import { writePrivateBackupNoReplace } from './backup-file';
import { exportHearingFolder, validHearingExport } from './hearing-export';
import { importCaseManifest } from './import-case';
import { OriginalError } from './original';
import { phoneRows, validatePhoneQuery } from './phone-records';
import { registerPortableBackups } from './portable-ipc';
import { RedactionError } from './redaction-error';
import {
  indexSavedPdf,
  previewSavedPdf,
  redactSavedPdf,
} from './run-pdf-worker';
import { extractLocalFile } from './run-worker';
import { DiscoveryStore, validProjectId } from './store';
import {
  openLinkedPdf,
  PreviewQueue,
  saveOriginalCopy,
  saveVerifiedDerivative,
  verifiedPdfCopy,
} from './viewer';

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max;
}
function validRedactedPdfReference(
  value: unknown
): value is RedactedPdfReference {
  if (value === null || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const hash = (entry: unknown) =>
    typeof entry === 'string' && /^[0-9a-f]{64}$/i.test(entry);
  return (
    boundedText(item.id, 128) &&
    boundedText(item.sourceFileId, 128) &&
    boundedText(item.fileName, 512) &&
    path.basename(item.fileName) === item.fileName &&
    hash(item.sha256) &&
    hash(item.originalSha256) &&
    Number.isSafeInteger(item.bytes) &&
    Number(item.bytes) > 0 &&
    Number(item.bytes) <= 500_000_000 &&
    Array.isArray(item.includedPages) &&
    item.includedPages.length <= 1000 &&
    item.includedPages.every(
      page => Number.isSafeInteger(page) && Number(page) >= 1
    )
  );
}
function validTeamPacketRequest(value: unknown): value is TeamPacketRequest {
  if (value === null || typeof value !== 'object') return false;
  const request = value as Record<string, unknown>;
  return (
    validProjectId(request.projectId) &&
    boundedText(request.assignee, 180) &&
    boundedText(request.role, 40) &&
    boundedText(request.task, 4000) &&
    Array.isArray(request.exhibits) &&
    request.exhibits.length <= 100 &&
    new Set(
      request.exhibits.map(item =>
        item !== null && typeof item === 'object'
          ? (item as Record<string, unknown>).id
          : undefined
      )
    ).size === request.exhibits.length &&
    request.exhibits.every(
      item =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).id === 'string' &&
        ((item as Record<string, unknown>).id as string).length <= 128 &&
        boundedText((item as Record<string, unknown>).name, 4096) &&
        typeof (item as Record<string, unknown>).sha256 === 'string' &&
        /^[0-9a-f]{64}$/i.test(
          (item as Record<string, unknown>).sha256 as string
        ) &&
        ((item as Record<string, unknown>).redactedPdf === undefined ||
          validRedactedPdfReference(
            (item as Record<string, unknown>).redactedPdf
          ))
    ) &&
    (request.summary === undefined ||
      (request.summary !== null &&
        typeof request.summary === 'object' &&
        ((request.summary as Record<string, unknown>).id === undefined ||
          boundedText((request.summary as Record<string, unknown>).id, 128)) &&
        boundedText((request.summary as Record<string, unknown>).title, 180) &&
        boundedText((request.summary as Record<string, unknown>).body, 12000)))
  );
}
function packetName(value: string) {
  const cleaned = value
    .replace(/[^\w .-]+/g, '-')
    .trim()
    .slice(0, 80);
  return cleaned || 'exhibit';
}
function redactedPdfName(sourceName: string) {
  const base = path.basename(sourceName).replace(/\.pdf$/i, '') || 'exhibit';
  return base + '-redacted.pdf';
}
async function assertPacketDestinationOutsidePrivateStore(
  chosen: string,
  privateStore: string
) {
  const parent = await realpath(path.dirname(chosen));
  const base = await realpath(privateStore);
  const relative = path.relative(base, parent);
  if (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep))
  )
    throw new Error('Protected storage location');
}

/**
 * Sends import progress to the workspace window: every finished file, and
 * reading progress at most a few times a second.
 */
export function importProgressSender(
  contents: WebContents,
  now: () => number = Date.now
) {
  let sentAt = Number.NEGATIVE_INFINITY;
  let filesDone = -1;
  return (progress: ImportProgress) => {
    const time = now();
    if (progress.filesDone === filesDone && time - sentAt < 250) return;
    sentAt = time;
    filesDone = progress.filesDone;
    if (!contents.isDestroyed())
      contents.send('ordin-discovery:import-progress', progress);
  };
}

export function registerDiscoveryIpc(
  owner: () => WebContents | undefined,
  presentationOwner?: () => WebContents | undefined
) {
  const storage = path.join(app.getPath('userData'), 'discovery');
  const store = new DiscoveryStore(
    storage,
    extractLocalFile,
    indexSavedPdf,
    file => {
      const contents = owner();
      if (contents && !contents.isDestroyed())
        contents.send('ordin-discovery:file-updated', file);
      caseBrainSourceChanged(file.projectId);
      matterSourceChanged(file.projectId);
    }
  );
  registerPortableBackups(store, owner);
  app.once('will-quit', () => store.stopPdfIndexing());
  const presentationCaller = (event: IpcMainInvokeEvent) =>
    presentationOwner !== undefined &&
    isModelCaller(event, presentationOwner());
  const readOnlyCaller = (event: IpcMainInvokeEvent) =>
    isModelCaller(event, owner()) || presentationCaller(event);
  const grantedPresentationFile = (
    event: IpcMainInvokeEvent,
    projectId: unknown,
    fileId: unknown
  ) => {
    if (!presentationCaller(event)) return false;
    const grant = presentationGrant();
    return !!grant && grant.projectId === projectId && grant.fileId === fileId;
  };
  const approvedPresentationPage = (locator = '') => {
    const match = /\b(?:pages?\s+|p\.\s*)(\d{1,3}(?:,\d{3})+|\d+)\b/i.exec(
      locator
    );
    if (!match) return undefined;
    const after = locator.slice((match.index ?? 0) + match[0].length);
    if (/^\s*[–—-]\s*\d/.test(after)) return undefined;
    const page = Number(match[1].replaceAll(',', ''));
    return Number.isSafeInteger(page) && page > 0 ? page : undefined;
  };
  void store.resumePdfs().catch(() => {});
  // Older renderers may still request this channel. Never substitute a
  // billable cloud request for what used to be an offline action.
  ipcMain.handle('ordin-discovery:local-ocr', () => ({
    ok: false,
    error: 'Choose a vision model in Settings → Evidence to read PDF pages.',
  }));
  const queue = new PreviewQueue(),
    previews = new Map<string, AbortController>();
  ipcMain.handle('ordin-discovery:cancel-preview', (event, id: unknown) => {
    if (readOnlyCaller(event) && typeof id === 'string')
      previews.get(id)?.abort();
  });
  ipcMain.handle(
    'ordin-discovery:pdf-page',
    async (
      event,
      projectId: unknown,
      fileId: unknown,
      page: unknown,
      detail?: unknown,
      requestId?: unknown
    ) => {
      if (
        !readOnlyCaller(event) ||
        !validProjectId(projectId) ||
        typeof fileId !== 'string' ||
        typeof page !== 'number' ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 2147483647
      )
        return { ok: false, error: 'Choose a valid original PDF page.' };
      if (
        presentationCaller(event) &&
        !isModelCaller(event, owner()) &&
        (!grantedPresentationFile(event, projectId, fileId) ||
          approvedPresentationPage(presentationGrant()?.locator) !== page)
      )
        return { ok: false, error: 'Choose the approved PDF page.' };
      const key =
        typeof requestId === 'string' &&
        /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)
          ? requestId
          : undefined;
      const controller = new AbortController();
      if (key) previews.set(key, controller);
      try {
        const edge = detail === 'high' ? 2400 : 1600;
        return {
          ok: true,
          value: await queue.run(() => {
            controller.signal.throwIfAborted();
            return store.withOriginal(projectId, fileId, original => {
              controller.signal.throwIfAborted();
              if (original.file.sourceFormat !== 'pdf')
                throw new Error('PDF required');
              return previewSavedPdf(
                original.path,
                page,
                edge,
                controller.signal
              );
            });
          }),
        };
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof OriginalError
              ? error.message
              : 'This page could not be read from the saved PDF.',
        };
      } finally {
        if (key) previews.delete(key);
      }
    }
  );
  let importing = false;
  ipcMain.handle('ordin-case:import', async (event, filename: unknown) => {
    if (!isModelCaller(event, owner()) || typeof filename !== 'string')
      return { ok: false, error: 'Choose a Lawborne case manifest.' };
    if (importing)
      return { ok: false, error: 'A case is already being imported.' };
    importing = true;
    try {
      const value = await importCaseManifest(filename, store);
      for (const file of value.files) store.schedulePdf(file);
      caseBrainSourceChanged(value.files[0]?.projectId);
      if (value.files[0]) matterSourceChanged(value.files[0].projectId);
      return { ok: true, value };
    } catch {
      return {
        ok: false,
        error:
          'Could not read this Lawborne case bundle. Select its Ordin export manifest and keep the original exhibits in the same folder.',
      };
    } finally {
      importing = false;
    }
  });
  function handle(
    channel: string,
    handler: (
      projectId: string,
      fileId: string,
      argument: unknown,
      option?: unknown,
      page?: unknown,
      interval?: unknown
    ) => Promise<unknown>,
    readOnly: boolean | 'granted-file' = false
  ) {
    ipcMain.handle(
      'ordin-discovery:' + channel,
      async (
        event,
        projectId: unknown,
        fileId: unknown,
        argument: unknown,
        option?: unknown,
        page?: unknown,
        interval?: unknown
      ) => {
        const presentationAllowed =
          readOnly === true
            ? presentationCaller(event)
            : readOnly === 'granted-file'
              ? grantedPresentationFile(event, projectId, fileId)
              : false;
        if (
          !(
            isModelCaller(event, owner()) ||
            (readOnly && presentationAllowed)
          ) ||
          !validProjectId(projectId)
        )
          return {
            ok: false,
            error: 'Open a project in the Ordin workspace first.',
          };
        try {
          return {
            ok: true,
            value: await handler(
              projectId,
              typeof fileId === 'string' ? fileId : '',
              argument,
              option,
              page,
              interval
            ),
          };
        } catch (error) {
          return {
            ok: false,
            ...(error instanceof OriginalError
              ? { originalState: error.state }
              : {}),
            error:
              error instanceof OriginalError || error instanceof RedactionError
                ? error.message
                : (error as NodeJS.ErrnoException).code === 'EEXIST'
                  ? 'That destination already exists. Choose a new filename to save an original copy.'
                  : 'The local source could not be read. Open the project library and try again.',
          };
        }
      }
    );
  }
  const redactedPreviews = new Map<
    string,
    {
      bytes: Uint8Array;
      projectId: string;
      fileId: string;
      includedPages: number[];
      originalSha256: string;
      expires: NodeJS.Timeout;
    }
  >();
  const rememberRedacted = (
    projectId: string,
    fileId: string,
    bytes: Uint8Array,
    includedPages: number[],
    originalSha256: string
  ) => {
    while (redactedPreviews.size >= 6) {
      const oldest = redactedPreviews.keys().next();
      if (oldest.done) break;
      const old = redactedPreviews.get(oldest.value);
      if (old) clearTimeout(old.expires);
      redactedPreviews.delete(oldest.value);
    }
    const id = randomUUID();
    const expires = setTimeout(
      () => redactedPreviews.delete(id),
      15 * 60 * 1000
    );
    expires.unref();
    redactedPreviews.set(id, {
      bytes,
      projectId,
      fileId,
      includedPages,
      originalSha256,
      expires,
    });
    return id;
  };
  handle('prepare-redacted-pdf', async (projectId, fileId, argument) => {
    const input = argument as { pages?: unknown; terms?: unknown };
    if (
      typeof input?.pages !== 'string' ||
      input.pages.length > 500 ||
      !Array.isArray(input.terms) ||
      input.terms.length > 50 ||
      input.terms.some(term => typeof term !== 'string' || term.length > 200)
    )
      throw new RedactionError(
        'Choose valid pages and exact redaction phrases.'
      );
    const pages = input.pages;
    const terms = input.terms as string[];
    return store.withOriginal(projectId, fileId, async original => {
      if (original.file.sourceFormat !== 'pdf')
        throw new RedactionError(
          'Only PDF exhibits can use this redacted PDF export. Other formats fail closed.'
        );
      if (!original.sha256)
        throw new RedactionError(
          'The original hash is unavailable, so Ordin cannot keep original integrity separate.'
        );
      const generated = await redactSavedPdf(original.path, pages, terms);
      if (generated.status === 'failed')
        throw new RedactionError(generated.error);
      const bytes =
        generated.bytes instanceof Uint8Array
          ? generated.bytes
          : generated.bytes &&
              typeof generated.bytes === 'object' &&
              Array.isArray((generated.bytes as { data?: unknown }).data)
            ? new Uint8Array((generated.bytes as { data: number[] }).data)
            : undefined;
      if (
        !bytes?.length ||
        createHash('sha256').update(bytes).digest('hex') !== generated.sha256 ||
        !Array.isArray(generated.includedPages) ||
        !Array.isArray(generated.previews) ||
        typeof generated.extractedText !== 'string'
      )
        throw new RedactionError(
          'The generated PDF failed verification; export stopped before preview.'
        );
      const id = rememberRedacted(
        projectId,
        fileId,
        bytes,
        generated.includedPages,
        original.sha256
      );
      return {
        id,
        fileName: redactedPdfName(original.file.name),
        sha256: generated.sha256,
        originalSha256: original.sha256,
        includedPages: generated.includedPages,
        redactionCount: generated.redactionCount,
        regions: generated.regions,
        extractedText: generated.extractedText,
        previews: generated.previews,
      };
    });
  });
  handle('save-redacted-pdf', async (projectId, fileId, argument) => {
    if (typeof argument !== 'string')
      throw new RedactionError('Prepare the exact PDF preview before saving.');
    const prepared = redactedPreviews.get(argument);
    if (
      !prepared ||
      prepared.projectId !== projectId ||
      prepared.fileId !== fileId
    )
      throw new RedactionError(
        'The exact prepared PDF preview expired. Prepare it again before saving.'
      );
    const contents = owner(),
      parent = contents && BrowserWindow.fromWebContents(contents);
    if (!parent) throw new Error('Workspace unavailable');
    const { file, path: originalPath } = await store.getOriginal(
      projectId,
      fileId
    );
    const destination = await dialog.showSaveDialog(parent, {
      title: 'Save the exact reviewed redacted PDF',
      defaultPath: path.join(
        app.getPath('downloads'),
        redactedPdfName(file.name)
      ),
      filters: [{ name: 'Redacted PDF derivative', extensions: ['pdf'] }],
    });
    if (destination.canceled || !destination.filePath) return false;
    const expectedSha256 = createHash('sha256')
      .update(prepared.bytes)
      .digest('hex');
    const saved = await saveVerifiedDerivative(
      destination.filePath,
      prepared.bytes,
      expectedSha256,
      storage,
      originalPath
    );
    await store.recordRedactedDerivative(projectId, fileId, {
      id: randomUUID(),
      sourceFileId: fileId,
      fileName: saved.fileName,
      path: saved.path,
      sha256: saved.sha256,
      bytes: saved.bytes,
      originalSha256: prepared.originalSha256,
      includedPages: prepared.includedPages,
      createdAt: Date.now(),
    });
    clearTimeout(prepared.expires);
    redactedPreviews.delete(argument);
    return saved;
  });
  handle('list-redacted-pdfs', async (projectId, fileId) =>
    store.listRedactedDerivatives(projectId, fileId || undefined)
  );

  ipcMain.handle(
    'ordin-discovery:save-text',
    async (event, name: unknown, text: unknown) => {
      if (!isModelCaller(event, owner()))
        return {
          ok: false,
          error: 'Open the Ordin workspace to save a draft.',
        };
      if (typeof name !== 'string' || typeof text !== 'string')
        return { ok: false, error: 'Choose a valid draft to save.' };
      const invalidNameCharacter = [...name].some(character => {
        const code = character.codePointAt(0) ?? 0;
        return character === '\\' || character === '/' || code < 32;
      });
      if (
        !name.trim() ||
        name.length > 180 ||
        invalidNameCharacter ||
        !text.trim() ||
        text.length > 500000
      )
        return { ok: false, error: 'Choose a valid draft to save.' };
      const contents = owner(),
        parent = contents && BrowserWindow.fromWebContents(contents);
      if (!parent) return { ok: false, error: 'Workspace unavailable' };
      try {
        const destination = await dialog.showSaveDialog(parent, {
          title: 'Save text file',
          defaultPath: path.join(app.getPath('downloads'), name),
          filters: [{ name: 'Text file', extensions: ['txt'] }],
        });
        if (destination.canceled || !destination.filePath)
          return { ok: true, value: false };
        await writeFile(destination.filePath, text, 'utf8');
        return { ok: true, value: true };
      } catch {
        return { ok: false, error: 'The text file could not be saved.' };
      }
    }
  );
  ipcMain.handle(
    'ordin-discovery:save-workspace-backup',
    async (event, name: unknown, text: unknown) => {
      if (!isModelCaller(event, owner()))
        return {
          ok: false,
          error: 'Open the Ordin workspace to save a backup.',
        };
      const invalidNameCharacter =
        typeof name === 'string' &&
        [...name].some(character => {
          const code = character.codePointAt(0) ?? 0;
          return character === '\\' || character === '/' || code < 32;
        });
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 180 ||
        invalidNameCharacter ||
        !name.endsWith('.ordinbackup.json') ||
        typeof text !== 'string' ||
        !text.trim() ||
        Buffer.byteLength(text, 'utf8') > 40 * 1024 * 1024
      )
        return { ok: false, error: 'Choose a valid backup to save.' };
      const contents = owner(),
        parent = contents && BrowserWindow.fromWebContents(contents);
      if (!parent) return { ok: false, error: 'Workspace unavailable' };
      try {
        const destination = await dialog.showSaveDialog(parent, {
          title: 'Save encrypted workspace backup',
          defaultPath: path.join(app.getPath('downloads'), name),
          filters: [{ name: 'Ordin encrypted backup', extensions: ['json'] }],
        });
        if (destination.canceled || !destination.filePath)
          return { ok: true, value: false };
        return await writePrivateBackupNoReplace(destination.filePath, text);
      } catch {
        return { ok: false, error: 'The encrypted backup could not be saved.' };
      }
    }
  );
  ipcMain.handle(
    'ordin-discovery:export-hearing',
    async (event, projectId: unknown, items: unknown, requestId: unknown) => {
      const contents = owner();
      if (
        !contents ||
        !isModelCaller(event, contents) ||
        !validProjectId(projectId) ||
        !validHearingExport(items) ||
        typeof requestId !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(requestId) ||
        previews.has(requestId)
      )
        return {
          ok: false,
          error: 'Choose admitted pages or clips from this matter.',
        };
      const parent = BrowserWindow.fromWebContents(contents);
      if (!parent) return { ok: false, error: 'Workspace unavailable.' };
      const controller = new AbortController();
      previews.set(requestId, controller);
      try {
        const choice = await dialog.showSaveDialog(parent, {
          title: 'Create an offline folder of admitted exhibits',
          buttonLabel: 'Create folder',
          defaultPath: path.join(app.getPath('downloads'), 'Ordin hearing'),
        });
        if (choice.canceled || !choice.filePath || controller.signal.aborted)
          return { ok: true, value: false };
        const chosen = path.resolve(choice.filePath);
        await assertPacketDestinationOutsidePrivateStore(chosen, storage);
        await exportHearingFolder(
          chosen,
          store,
          projectId,
          items,
          controller.signal
        );
        return { ok: true, value: chosen };
      } catch (error) {
        return {
          ok: false,
          error: controller.signal.aborted
            ? 'Export stopped.'
            : error instanceof OriginalError
              ? error.message
              : (error as NodeJS.ErrnoException).code === 'EEXIST'
                ? 'Choose a new folder name for this hearing.'
                : 'Could not create the hearing folder. Check available space and rehearse each exhibit.',
        };
      } finally {
        previews.delete(requestId);
      }
    }
  );
  ipcMain.handle(
    'ordin-discovery:export-team-packet',
    async (event, value: unknown) => {
      if (!isModelCaller(event, owner()))
        return {
          ok: false,
          error: 'Open a project in the Ordin workspace first.',
        };
      if (!validTeamPacketRequest(value))
        return { ok: false, error: 'Invalid team packet request.' };
      const contents = owner();
      const parent = contents && BrowserWindow.fromWebContents(contents);
      if (!parent) return { ok: false, error: 'Workspace unavailable' };
      const choice = await dialog.showSaveDialog(parent, {
        title: 'Create a local team packet folder',
        buttonLabel: 'Create packet',
        defaultPath: path.join(
          app.getPath('downloads'),
          packetName(value.assignee) + '-packet'
        ),
      });
      if (choice.canceled || !choice.filePath)
        return { ok: true, value: false };
      const chosen = path.resolve(choice.filePath);
      try {
        await assertPacketDestinationOutsidePrivateStore(chosen, storage);
        await mkdir(chosen, { mode: 0o700 });
      } catch {
        return {
          ok: false,
          error:
            'Choose a new empty packet folder outside Ordin’s private storage.',
        };
      }
      try {
        const exhibitsDirectory = path.join(chosen, 'exhibits');
        await mkdir(exhibitsDirectory, { mode: 0o700 });
        const exhibits = [];
        for (const [index, approved] of value.exhibits.entries()) {
          const exportedName =
            String(index + 1).padStart(2, '0') +
            '-' +
            packetName(approved.name);
          const target = path.join(exhibitsDirectory, exportedName);
          if (approved.redactedPdf) {
            if (
              approved.sha256.toLowerCase() !==
              approved.redactedPdf.sha256.toLowerCase()
            )
              throw new OriginalError(
                'changed',
                'The approved redacted derivative hash does not match its approved handoff snapshot. Review and approve the updated scope before exporting.'
              );
            const recorded = (
              await store.listRedactedDerivatives(
                value.projectId,
                approved.redactedPdf.sourceFileId
              )
            ).find(item => item.id === approved.redactedPdf?.id);
            const expected = approved.redactedPdf;
            if (
              !recorded ||
              recorded.sourceFileId !== expected.sourceFileId ||
              recorded.fileName !== expected.fileName ||
              recorded.sha256.toLowerCase() !== expected.sha256.toLowerCase() ||
              recorded.originalSha256.toLowerCase() !==
                expected.originalSha256.toLowerCase() ||
              recorded.bytes !== expected.bytes ||
              JSON.stringify(recorded.includedPages) !==
                JSON.stringify(expected.includedPages)
            )
              throw new OriginalError(
                'changed',
                'The approved redacted derivative record is unavailable or no longer matches the handoff snapshot. Ordin did not substitute the original.'
              );
            let bytes;
            try {
              bytes = await readFile(recorded.path);
            } catch {
              throw new OriginalError(
                'unavailable',
                'The approved redacted derivative is unavailable at its recorded local path. Ordin did not substitute the original.'
              );
            }
            const actual = createHash('sha256').update(bytes).digest('hex');
            if (
              bytes.length !== recorded.bytes ||
              actual.toLowerCase() !== recorded.sha256.toLowerCase()
            )
              throw new OriginalError(
                'changed',
                'The approved redacted derivative bytes no longer match the reviewed output. Ordin did not substitute the original.'
              );
            await writeFile(target, bytes, { mode: 0o600, flag: 'wx' });
            const written = await readFile(target);
            const writtenSha256 = createHash('sha256')
              .update(written)
              .digest('hex');
            if (written.length !== bytes.length || writtenSha256 !== actual)
              throw new OriginalError(
                'changed',
                'The redacted derivative copy could not be verified inside the packet. Ordin did not substitute the original.'
              );
            exhibits.push({
              id: approved.id,
              name: approved.name,
              packetPath: 'exhibits/' + exportedName,
              sha256: writtenSha256,
              copyType: 'reviewed-redacted-pdf',
              includesOriginalContentsAndMetadata: false,
              redactionAppliedByOrdin: true,
              sourceFileId: recorded.sourceFileId,
              sourceSha256: recorded.originalSha256,
              redactedPdf: {
                id: recorded.id,
                fileName: recorded.fileName,
                sha256: recorded.sha256,
                bytes: recorded.bytes,
                originalSha256: recorded.originalSha256,
                includedPages: recorded.includedPages,
              },
            });
            continue;
          }
          const sha256 = await store.originalDigest(
            value.projectId,
            approved.id
          );
          if (sha256.toLowerCase() !== approved.sha256.toLowerCase())
            throw new OriginalError(
              'changed',
              'The exhibit bytes no longer match the approved handoff snapshot. Review and approve the updated scope before exporting.'
            );
          await store.withOriginal(value.projectId, approved.id, original =>
            saveOriginalCopy(original.path, target, storage, async () => {
              await original.check();
              await original.verify();
            })
          );
          exhibits.push({
            id: approved.id,
            name: approved.name,
            packetPath: 'exhibits/' + exportedName,
            sha256,
            copyType: 'whole-original',
            includesOriginalContentsAndMetadata: true,
            redactionAppliedByOrdin: false,
          });
        }
        if (value.summary)
          await writeFile(
            path.join(chosen, 'approved-client-summary.txt'),
            value.summary.title + '\n\n' + value.summary.body + '\n',
            { encoding: 'utf8', mode: 0o600 }
          );
        const hasWholeOriginal = exhibits.some(
          item => item.copyType === 'whole-original'
        );
        const hasRedactedPdf = exhibits.some(
          item => item.copyType === 'reviewed-redacted-pdf'
        );
        const copyDescription = hasRedactedPdf
          ? hasWholeOriginal
            ? 'Exhibit files are individually labeled in the manifest. Whole-original entries include original contents and metadata; reviewed-redacted-pdf entries are the exact redacted derivatives approved by counsel.'
            : 'Exhibit files are the exact reviewed redacted PDF derivatives approved by counsel; whole original exhibits are not included.'
          : 'Exhibit files are whole original copies. Their original contents and metadata are included; Ordin did not create or substitute a redacted derivative.';
        const copyLimitation = hasRedactedPdf
          ? hasWholeOriginal
            ? 'mixed whole-original and reviewed redacted PDF copies as labeled in the manifest'
            : 'reviewed redacted PDF copies only; no whole-original exhibits included'
          : 'whole-original exhibit copies; Ordin applied no redaction';
        await writeFile(
          path.join(chosen, 'README.txt'),
          [
            'Ordin local team packet',
            '',
            'Recipient name recorded by counsel: ' + value.assignee,
            'Role: ' + value.role,
            'Assignment: ' + value.task,
            '',
            'This folder contains only the exhibits listed in packet-manifest.json and, when present, the exact approved client summary.',
            copyDescription,
            'It is a local export only. Ordin did not send it, authenticate a recipient, encrypt it, or preserve revocation control.',
          ].join('\n'),
          { encoding: 'utf8', mode: 0o600 }
        );
        await writeFile(
          path.join(chosen, 'packet-manifest.json'),
          JSON.stringify(
            {
              format: 'ordin-local-team-packet-v1',
              assignee: value.assignee,
              role: value.role,
              task: value.task,
              summary: value.summary,
              exhibits,
              createdAt: new Date().toISOString(),
              limitations: [
                'local export only',
                'no identity enforcement',
                'no encryption or revocation control',
                copyLimitation,
              ],
            },
            null,
            2
          ),
          { encoding: 'utf8', mode: 0o600 }
        );
        return { ok: true, value: chosen };
      } catch (error) {
        await rm(chosen, { recursive: true, force: true }).catch(() => {});
        return {
          ok: false,
          error:
            error instanceof OriginalError
              ? error.message
              : 'Could not create the local team packet.',
        };
      }
    }
  );
  async function importSelected(
    projectId: string,
    paths: string[],
    target: WebContents
  ) {
    const result = await store.importPaths(
      projectId,
      paths,
      undefined,
      undefined,
      importProgressSender(target)
    );
    for (const file of result.files) store.schedulePdf(file);
    if (result.files.length) {
      caseBrainSourceChanged(projectId);
      matterSourceChanged(projectId);
    }
    return result;
  }
  handle('import-selection', async (projectId, _unused, files) => {
    const contents = owner();
    if (
      !contents ||
      !Array.isArray(files) ||
      !files.length ||
      !files.every(p => typeof p === 'string' && path.isAbsolute(p))
    )
      throw new Error('Select files in Chat');
    return importSelected(projectId, files, contents);
  });
  handle('choose', async (projectId, mode) => {
    const contents = owner();
    const parent = contents && BrowserWindow.fromWebContents(contents);
    if (!parent) throw new Error('Workspace unavailable');
    if (mode !== undefined && mode !== 'files' && mode !== 'folder')
      throw new Error('Invalid import mode');
    const folder = mode === 'folder';
    const selected = await dialog.showOpenDialog(parent, {
      title: folder
        ? 'Import production folder'
        : 'Import project files or manifest',
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
    });
    if (selected.canceled) return { files: [], skipped: [] };
    return importSelected(projectId, selected.filePaths, parent.webContents);
  });
  handle('open-pdf', async (projectId, fileId) => {
    const contents = owner(),
      parent = contents && BrowserWindow.fromWebContents(contents);
    if (!parent) throw new Error('Workspace unavailable');
    const { file } = await store.getOriginal(projectId, fileId);
    if (file.sourceFormat !== 'pdf') throw new Error('PDF required');
    const launch = (filename: string) => shell.openPath(filename);
    if (file.originalStorage === 'linked') {
      await store.withOriginal(projectId, fileId, original =>
        openLinkedPdf(original.path, original.check, launch)
      );
      return true;
    }
    const choice = await dialog.showSaveDialog(parent, {
      title: 'Save a copy to open in your PDF viewer',
      defaultPath: path.join(app.getPath('downloads'), file.name),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    });
    if (choice.canceled || !choice.filePath) return false;
    const chosen = choice.filePath;
    await store.withOriginal(projectId, fileId, original =>
      verifiedPdfCopy(
        original.path,
        file.name,
        chosen,
        storage,
        launch,
        original.check
      )
    );
    return true;
  });
  handle('save-original', async (projectId, fileId) => {
    const contents = owner(),
      parent = contents && BrowserWindow.fromWebContents(contents);
    if (!parent) throw new Error('Workspace unavailable');
    const { file } = await store.getOriginal(projectId, fileId);
    const destination = await dialog.showSaveDialog(parent, {
      title: 'Save a copy of the original',
      defaultPath: path.join(app.getPath('downloads'), file.name),
    });
    if (destination.canceled || !destination.filePath) return false;
    const chosen = destination.filePath;
    await store.withOriginal(projectId, fileId, original =>
      saveOriginalCopy(original.path, chosen, storage, original.check)
    );
    return true;
  });
  handle('list', projectId => store.listForMatter(projectId));
  handle('read', (projectId, fileId, terms, exact, page, interval) => {
    if (interval !== undefined) {
      if (
        terms !== undefined ||
        exact !== undefined ||
        page !== undefined ||
        !interval ||
        typeof interval !== 'object' ||
        !('start' in interval) ||
        !('end' in interval) ||
        typeof interval.start !== 'number' ||
        typeof interval.end !== 'number' ||
        !Number.isFinite(interval.start) ||
        !Number.isFinite(interval.end) ||
        interval.start < 0 ||
        interval.end <= interval.start
      )
        throw new Error('Choose a valid recording interval.');
      return store.read(projectId, fileId, undefined, undefined, undefined, {
        start: interval.start,
        end: interval.end,
      });
    }
    const valid = (values: unknown, limit: number): values is string[] =>
      Array.isArray(values) &&
      values.length <= limit &&
      values.every(
        term =>
          typeof term === 'string' &&
          term.trim().length > 0 &&
          term.length <= caseQueryLimits.termLength
      );
    if (
      (terms !== undefined && !valid(terms, caseQueryLimits.terms)) ||
      (exact !== undefined && !valid(exact, caseQueryLimits.exact))
    )
      throw new Error('Invalid text search terms');
    if (page !== undefined) {
      if (
        terms === undefined ||
        typeof page !== 'number' ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 999999
      )
        throw new Error('Choose a valid page number.');
      return store.read(projectId, fileId, terms, exact, page);
    }
    return store.read(projectId, fileId, terms, exact);
  });
  handle('index-text', (projectId, fileId) =>
    store.indexText(projectId, fileId)
  );
  function textTarget(target: unknown): number | string {
    if (
      (typeof target !== 'number' || !Number.isSafeInteger(target)) &&
      (typeof target !== 'string' || target.length > 64)
    )
      throw new Error('Invalid text location');
    return target;
  }
  const phoneSearches = new Map<string, AbortController>();
  handle('phone-messages', async (projectId, fileId, input) => {
    const query = validatePhoneQuery(input);
    const key = projectId + '\0' + fileId;
    phoneSearches.get(key)?.abort();
    const controller = new AbortController();
    phoneSearches.set(key, controller);
    try {
      return await store.withOriginal(projectId, fileId, original => {
        if (!/\.(csv|tsv)$/i.test(original.file.name))
          throw new Error('Expected delimited text');
        return phoneRows(
          original.handle,
          /\.tsv$/i.test(original.file.name) ? '\t' : ',',
          query,
          controller.signal
        );
      });
    } finally {
      if (phoneSearches.get(key) === controller) phoneSearches.delete(key);
    }
  });
  handle('text-page', (projectId, fileId, target) =>
    store.textPage(projectId, fileId, textTarget(target))
  );
  handle('copy-text-citation', async (projectId, fileId, target) => {
    clipboard.writeText(
      await store.textCitation(projectId, fileId, textTarget(target))
    );
    return true;
  });
  const textSearches = new Map<string, AbortController>();
  handle('find-text', async (projectId, fileId, query, mode) => {
    if (
      typeof query !== 'string' ||
      query.length > 256 ||
      (mode !== undefined && mode !== 'identifier')
    )
      throw new Error('Invalid text search');
    const key = projectId + '\0' + fileId + '\0' + (mode ?? '');
    textSearches.get(key)?.abort();
    if (!query.trim()) return { matches: [], limited: false };
    const controller = new AbortController();
    textSearches.set(key, controller);
    try {
      return await store.findText(
        projectId,
        fileId,
        query,
        controller.signal,
        mode
      );
    } finally {
      if (textSearches.get(key) === controller) textSearches.delete(key);
    }
  });
  handle('export-link', (projectId, fileId) =>
    store.exportOriginalLink(projectId, fileId)
  );
  handle('restore-link', (projectId, fileId, argument) =>
    store.restoreOriginalLink(projectId, fileId, argument)
  );
  handle('relink-original', async (projectId, fileId) => {
    const contents = owner(),
      parent = contents && BrowserWindow.fromWebContents(contents);
    if (!parent) throw new Error('Workspace unavailable');
    const selected = await dialog.showOpenDialog(parent, {
      title: 'Relink the original exhibit',
      properties: ['openFile'],
    });
    if (selected.canceled || !selected.filePaths[0]) return 'canceled';
    return store.relinkOriginalPath(projectId, fileId, selected.filePaths[0]);
  });
  handle('remove-link', (projectId, fileId) =>
    store.removeLink(projectId, fileId)
  );
  handle('delete-project', async projectId => {
    matterDeleted(projectId);
    caseBrainForget(projectId);
    return store.deleteProject(projectId);
  });
  handle(
    'verify-original',
    async (projectId, fileId) => {
      try {
        await store.getOriginal(projectId, fileId);
        return 'current';
      } catch (error) {
        return error instanceof OriginalError ? error.state : 'unavailable';
      }
    },
    'granted-file'
  );
  handle('verify-for-query', async (projectId, fileId) => {
    try {
      await store.verifyForQuery(projectId, fileId);
      return 'current';
    } catch (error) {
      return error instanceof OriginalError ? error.state : 'unavailable';
    }
  });
  handle('original-digest', (projectId, fileId) =>
    store.originalDigest(projectId, fileId)
  );
  handle(
    'review-document-reading',
    async (projectId, fileId, page, readingId, decision) => {
      if (
        (page !== undefined && typeof page !== 'number') ||
        typeof readingId !== 'string' ||
        (decision !== 'confirmed' && decision !== 'pending')
      )
        throw new Error('Invalid reading review.');
      const file = await store.reviewDocumentReading(
        projectId,
        fileId,
        page,
        readingId,
        decision
      );
      const target = owner();
      if (target && !target.isDestroyed())
        target.send('ordin-discovery:file-updated', file);
      caseBrainSourceChanged(projectId);
      return file;
    }
  );
  handle('document-history', (projectId, fileId, page) => {
    if (page !== undefined && typeof page !== 'number')
      throw new Error('Invalid page');
    return store.readDocumentHistory(projectId, fileId, page);
  });
  handle('retry-pdf', (projectId, fileId) => store.retryPdf(projectId, fileId));
  handle('focus', async projectId => {
    store.focusProject(projectId);
    return true;
  });
  registerEvidenceProcessing(owner, store);
  return store;
}
