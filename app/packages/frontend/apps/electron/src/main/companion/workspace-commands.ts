import { validEvidenceRegion } from '../../shared/ordin-discovery';
import { isProviderId } from '../../shared/ordin-models';
import { unicodeLength } from './unicode';

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
function sha256HexSync(textValue: string) {
  const bytes = new TextEncoder().encode(textValue);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ];
  const words = Array.from({ length: 64 }, () => 0);
  const rotate = (value: number, bits: number) =>
    ((value >>> bits) | (value << (32 - bits))) >>> 0;
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index++)
      words[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index++) {
      const s0 =
        (rotate(words[index - 15], 7) ^
          rotate(words[index - 15], 18) ^
          (words[index - 15] >>> 3)) >>>
        0;
      const s1 =
        (rotate(words[index - 2], 17) ^
          rotate(words[index - 2], 19) ^
          (words[index - 2] >>> 10)) >>>
        0;
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index++) {
      const bigS1 = (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) >>> 0;
      const choice = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + bigS1 + choice + SHA256_K[index] + words[index]) >>> 0;
      const bigS0 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) >>> 0;
      const majority = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (bigS0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return hash.map(value => value.toString(16).padStart(8, '0')).join('');
}

/**
 * Synchronous workspace edits exposed by companion protocol v2.
 *
 * These functions are deliberately transport-agnostic. The companion command
 * infrastructure owns authentication, revision checks, idempotency, workspace
 * locking and persistence; it passes the authoritative JSON workspace state
 * here and persists the returned state once. Functions never mutate their
 * input, so a validation failure cannot leave a partial operation batch in
 * the caller's workspace.
 */

export type WorkspaceRecord = Record<string, unknown>;
export type WorkspaceCommandState = Record<string, unknown>;
export type WorkspaceCommandResult = {
  status: 200 | 201;
  state: WorkspaceCommandState;
  body: Record<string, unknown>;
};
export type WorkspaceCommandOptions = {
  now?: number;
  createId?: () => string;
};

export class WorkspaceCommandError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false
  ) {
    super(message);
  }
}

function badRequest(message: string) {
  return new WorkspaceCommandError(400, 'bad_request', message);
}
function notFound(message = 'The requested companion resource was not found.') {
  return new WorkspaceCommandError(404, 'not_found', message);
}
function record(value: unknown): value is WorkspaceRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function own(value: WorkspaceRecord, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}
function charLength(value: string) {
  return unicodeLength(value);
}
function text(
  value: unknown,
  label: string,
  max: number,
  options: { required?: boolean; trim?: boolean } = {}
): string {
  if (typeof value !== 'string') throw badRequest(`${label} must be a string.`);
  const result = options.trim ? value.trim() : value;
  if (options.required !== false && !result)
    throw badRequest(`${label} must not be empty.`);
  if (charLength(result) > max)
    throw badRequest(`${label} must be at most ${max} characters.`);
  return result;
}
function optionalPatchedText(
  body: WorkspaceRecord,
  key: string,
  max: number,
  target: WorkspaceRecord
) {
  if (!own(body, key)) return;
  const value = body[key];
  if (value === null) {
    delete target[key];
    return;
  }
  target[key] = text(value, key, max, { required: false });
}
function arrayOfRecords(state: WorkspaceCommandState, key: string) {
  const value = state[key];
  return Array.isArray(value)
    ? (value.filter(record) as WorkspaceRecord[])
    : [];
}
function replaceArrayItem(
  state: WorkspaceCommandState,
  key: string,
  index: number,
  value: WorkspaceRecord
) {
  const items = arrayOfRecords(state, key);
  items[index] = value;
  return { ...state, [key]: items };
}
function commandNow(options: WorkspaceCommandOptions) {
  return options.now ?? Date.now();
}
function commandId(options: WorkspaceCommandOptions) {
  return (options.createId ?? (() => globalThis.crypto.randomUUID()))();
}
function attachmentList(value: unknown) {
  if (!Array.isArray(value) || value.length > 20)
    throw badRequest('attachments must contain at most 20 file references.');
  return value.map((item, index) => {
    if (!record(item))
      throw badRequest(`attachments[${index}] must be an object.`);
    const id =
      item.id === undefined
        ? globalThis.crypto.randomUUID()
        : text(item.id, `attachments[${index}].id`, 128);
    const name = text(item.name, `attachments[${index}].name`, 240);
    const size = item.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)
      throw badRequest(
        `attachments[${index}].size must be a non-negative integer.`
      );
    return { id, name, size };
  });
}
function modelOverrideValue(value: unknown) {
  if (!record(value))
    throw badRequest('modelOverride must be an object or null.');
  const provider = text(value.provider, 'modelOverride.provider', 20, {
    trim: true,
  });
  if (!isProviderId(provider))
    throw badRequest('modelOverride.provider must name a desktop provider.');
  return {
    provider,
    model: text(value.model, 'modelOverride.model', 200, { trim: true }),
  };
}
function projectEntry(state: WorkspaceCommandState, projectId: string) {
  const projects = arrayOfRecords(state, 'projects');
  const index = projects.findIndex(project => project.id === projectId);
  if (index < 0) throw notFound();
  return { project: projects[index], index };
}
function fileEntry(
  state: WorkspaceCommandState,
  projectId: string,
  fileId: unknown
) {
  if (typeof fileId !== 'string' || !fileId)
    throw badRequest('A file id is required.');
  const file = arrayOfRecords(state, 'files').find(
    item => item.id === fileId && item.projectId === projectId
  );
  if (!file)
    throw badRequest('The requested file was not found in this matter.');
  return file;
}
function updateProject(
  state: WorkspaceCommandState,
  index: number,
  project: WorkspaceRecord
) {
  return replaceArrayItem(state, 'projects', index, project);
}
type ExhibitFolderRecord = WorkspaceRecord & { fileIds: string[] };
function projectFolders(project: WorkspaceRecord): ExhibitFolderRecord[] {
  const source =
    Array.isArray(project.exhibitFolders) && project.exhibitFolders.length
      ? project.exhibitFolders
      : Array.isArray(project.folders)
        ? project.folders
        : Array.isArray(project.exhibitFolders)
          ? project.exhibitFolders
          : [];
  return source.filter(record).map(folder => ({
    ...folder,
    fileIds: Array.isArray(folder.fileIds)
      ? folder.fileIds.filter((id): id is string => typeof id === 'string')
      : [],
  }));
}
function evidenceMarks(project: WorkspaceRecord): WorkspaceRecord[] {
  return Array.isArray(project.evidenceMarks)
    ? project.evidenceMarks.filter(record)
    : [];
}

/** Implements POST /v2/projects. */
export function createMatter(
  state: WorkspaceCommandState,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const now = commandNow(options);
  const project: WorkspaceRecord = {
    id: commandId(options),
    name: text(bodyValue.name, 'name', 240, { trim: true }),
    updatedAt: now,
  };
  if (bodyValue.jurisdiction !== undefined)
    project.jurisdiction = text(bodyValue.jurisdiction, 'jurisdiction', 20000, {
      required: false,
      trim: true,
    });
  if (bodyValue.hearingTitle !== undefined)
    project.hearingTitle = text(bodyValue.hearingTitle, 'hearingTitle', 20000, {
      required: false,
      trim: true,
    });
  if (bodyValue.hearingDate !== undefined) {
    project.hearingDate = text(bodyValue.hearingDate, 'hearingDate', 20000, {
      trim: true,
    });
  }
  return {
    status: 201,
    state: {
      ...state,
      projects: [project, ...arrayOfRecords(state, 'projects')],
    },
    body: { project },
  };
}

/**
 * Implements the workspace side of POST /v2/projects/{projectId}/redacted-pdf-artifacts.
 * Artifact registration lives in the desktop artifact store, outside the
 * workspace, but the mutation must still advance the revision and surface the
 * project in /v2/changes so phones revalidate project-scoped artifact reads.
 */
export function recordArtifactRegistration(
  state: WorkspaceCommandState,
  projectId: string,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  const { project, index } = projectEntry(state, projectId);
  const next = {
    ...project,
    updatedAt: Math.max(
      commandNow(options),
      (typeof project.updatedAt === 'number' ? project.updatedAt : 0) + 1
    ),
  };
  return {
    status: 200,
    state: updateProject(state, index, next),
    body: { project: next },
  };
}

/** Implements PATCH /v2/projects/{projectId}. */
export function updateMatter(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const { project, index } = projectEntry(state, projectId);
  // Mirrors the desktop's matter settings: fields spread onto the project
  // with updatedAt bumped; absent keys stay unchanged.
  const change: WorkspaceRecord = {};
  let touched = false;
  if (bodyValue.name !== undefined) {
    change.name = text(bodyValue.name, 'name', 240, { trim: true });
    touched = true;
  }
  if (bodyValue.jurisdiction !== undefined) {
    change.jurisdiction = text(bodyValue.jurisdiction, 'jurisdiction', 20000, {
      required: false,
      trim: true,
    });
    touched = true;
  }
  if (bodyValue.hearingTitle !== undefined) {
    change.hearingTitle = text(bodyValue.hearingTitle, 'hearingTitle', 20000, {
      required: false,
      trim: true,
    });
    touched = true;
  }
  if (bodyValue.hearingDate !== undefined) {
    change.hearingDate = text(bodyValue.hearingDate, 'hearingDate', 20000, {
      required: false,
      trim: true,
    });
    touched = true;
  }
  if (!touched)
    throw badRequest(
      'At least one of name, jurisdiction, hearingTitle or hearingDate is required.'
    );
  const next = {
    ...project,
    ...change,
    updatedAt: Math.max(
      commandNow(options),
      (typeof project.updatedAt === 'number' ? project.updatedAt : 0) + 1
    ),
  };
  return {
    status: 200,
    state: updateProject(state, index, next),
    body: { project: next },
  };
}

function threadEntry(state: WorkspaceCommandState, threadId: string) {
  const threads = arrayOfRecords(state, 'threads');
  const index = threads.findIndex(thread => thread.id === threadId);
  if (index < 0) throw notFound('The requested conversation was not found.');
  return { thread: threads[index], index };
}
export function automaticThreadTitle(thread: WorkspaceRecord) {
  const messages = Array.isArray(thread.messages)
    ? thread.messages.filter(record)
    : [];
  const first = messages[0];
  const sourceText =
    typeof first?.text === 'string'
      ? first.text
      : typeof thread.draft === 'string'
        ? thread.draft
        : '';
  const clean = sourceText.trim().replace(/\s+/g, ' ');
  const attachments = Array.isArray(thread.attachments)
    ? thread.attachments.filter(record)
    : [];
  const firstAttachment = first?.attachments;
  const attachmentRows = Array.isArray(firstAttachment)
    ? firstAttachment.filter(record)
    : attachments;
  const source =
    clean ||
    (typeof attachmentRows[0]?.name === 'string'
      ? (attachmentRows[0].name as string)
      : 'Untitled draft');
  return charLength(source) > 64
    ? Array.from(source).slice(0, 63).join('') + '…'
    : source;
}

/** Implements POST /v2/projects/{projectId}/threads and POST /v2/threads. */
export function createMatterThread(
  state: WorkspaceCommandState,
  projectId: string | undefined,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  if (projectId !== undefined) projectEntry(state, projectId);
  let title = 'Untitled draft';
  if (bodyValue.title !== undefined)
    title = text(bodyValue.title, 'title', 240, { trim: true });
  let botId: string | undefined;
  if (bodyValue.botId !== undefined) {
    botId = text(bodyValue.botId, 'botId', 128, { trim: true });
    if (!arrayOfRecords(state, 'bots').some(bot => bot.id === botId))
      throw notFound('The requested bot was not found.');
  }
  const draft =
    bodyValue.draft === undefined
      ? ''
      : text(bodyValue.draft, 'draft', 20000, { required: false });
  const attachments =
    bodyValue.attachments === undefined
      ? []
      : attachmentList(bodyValue.attachments);
  const thread: WorkspaceRecord = {
    id: commandId(options),
    title,
    messages: [],
    draft,
    attachments,
    ...(projectId ? { projectId } : {}),
    ...(botId ? { botId } : {}),
    ...(bodyValue.modelOverride
      ? { modelOverride: modelOverrideValue(bodyValue.modelOverride) }
      : {}),
    updatedAt: commandNow(options),
  };
  if (bodyValue.title === undefined)
    thread.title = automaticThreadTitle(thread);
  return {
    status: 201,
    state: { ...state, threads: [thread, ...arrayOfRecords(state, 'threads')] },
    body: { thread },
  };
}

/** Implements PATCH /v2/threads/{threadId}. */
export function patchThread(
  state: WorkspaceCommandState,
  threadId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const hasTitle = own(bodyValue, 'title');
  const hasDraft = own(bodyValue, 'draft');
  const hasAttachments = own(bodyValue, 'attachments');
  const hasModelOverride = own(bodyValue, 'modelOverride');
  const hasProjectId = own(bodyValue, 'projectId');
  const hasBotId = own(bodyValue, 'botId');
  if (
    !hasTitle &&
    !hasDraft &&
    !hasAttachments &&
    !hasModelOverride &&
    !hasProjectId &&
    !hasBotId
  )
    throw badRequest(
      'At least one of title, draft, attachments, projectId, botId or modelOverride is required.'
    );
  const { thread, index } = threadEntry(state, threadId);
  const messages = Array.isArray(thread.messages)
    ? thread.messages.filter(record)
    : [];
  if ((hasProjectId || hasBotId) && messages.length)
    throw badRequest('Chat context cannot change after messages are sent.');
  const next: WorkspaceRecord = {
    ...thread,
    updatedAt: commandNow(options),
  };
  if (hasTitle)
    next.title = text(bodyValue.title, 'title', 240, { trim: true });
  if (hasDraft)
    next.draft = text(bodyValue.draft, 'draft', 20000, {
      required: false,
    });
  if (hasAttachments) next.attachments = attachmentList(bodyValue.attachments);
  if (hasProjectId) {
    if (bodyValue.projectId === null) delete next.projectId;
    else {
      const projectId = text(bodyValue.projectId, 'projectId', 128, {
        trim: true,
      });
      projectEntry(state, projectId);
      next.projectId = projectId;
    }
  }
  if (hasBotId) {
    if (bodyValue.botId === null) delete next.botId;
    else {
      const botId = text(bodyValue.botId, 'botId', 128, { trim: true });
      if (!arrayOfRecords(state, 'bots').some(bot => bot.id === botId))
        throw notFound('The requested bot was not found.');
      next.botId = botId;
    }
  }
  if (hasModelOverride) {
    const override = bodyValue.modelOverride;
    if (override === null) delete next.modelOverride;
    else next.modelOverride = modelOverrideValue(override);
  }
  // Mirrors the desktop composer: an automatic title follows the first
  // message or unsent draft, while an explicitly chosen title stays fixed.
  if (!hasTitle && thread.title === automaticThreadTitle(thread))
    next.title = automaticThreadTitle(next);
  return {
    status: 200,
    state: replaceArrayItem(state, 'threads', index, next),
    body: { thread: next },
  };
}

/** Implements POST /v2/threads/{threadId}/saved-prompts. */
export function saveThreadPrompt(
  state: WorkspaceCommandState,
  threadId: string,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  const { thread, index } = threadEntry(state, threadId);
  const draft = typeof thread.draft === 'string' ? thread.draft : '';
  const attachments = Array.isArray(thread.attachments)
    ? thread.attachments.filter(record)
    : [];
  if (!draft.trim() && !attachments.length)
    throw badRequest('The conversation has no unsent prompt to save.');
  const messages = Array.isArray(thread.messages)
    ? thread.messages.filter(record)
    : [];
  const message = {
    id: commandId(options),
    text: draft.trim(),
    attachments,
  };
  const next: WorkspaceRecord = {
    ...thread,
    messages: [...messages, message],
    draft: '',
    attachments: [],
    updatedAt: commandNow(options),
  };
  if (thread.title === automaticThreadTitle(thread))
    next.title = automaticThreadTitle(next);
  return {
    status: 201,
    state: replaceArrayItem(state, 'threads', index, next),
    body: { message, thread: next },
  };
}

/** Implements PUT /v2/quick-actions. */
export function replaceQuickActions(
  state: WorkspaceCommandState,
  bodyValue: unknown
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const value = bodyValue.names;
  if (!Array.isArray(value) || value.length > 100)
    throw badRequest('names must contain at most 100 saved prompts.');
  const names: string[] = [];
  for (const [index, item] of value.entries()) {
    const name = text(item, `names[${index}]`, 240, { trim: true });
    if (!names.includes(name)) names.push(name);
  }
  return {
    status: 200,
    state: { ...state, quickActions: names },
    body: { quickActions: names },
  };
}

/** Implements POST /v2/threads/{threadId}/delete. */
export function deleteThread(
  state: WorkspaceCommandState,
  threadId: string
): WorkspaceCommandResult {
  const { thread, index } = threadEntry(state, threadId);
  const threads = arrayOfRecords(state, 'threads');
  threads.splice(index, 1);
  return {
    status: 200,
    state: { ...state, threads },
    body: {
      threadId,
      thread: {
        id: thread.id,
        title: thread.title,
        ...(thread.projectId !== undefined
          ? { projectId: thread.projectId }
          : {}),
        ...(thread.botId !== undefined ? { botId: thread.botId } : {}),
        ...(thread.modelOverride !== undefined
          ? { modelOverride: thread.modelOverride }
          : {}),
        updatedAt: thread.updatedAt,
      },
    },
  };
}

/** Implements POST /v2/projects/{projectId}/file-actions. */
export function applyFileAction(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue) || !record(bodyValue.action))
    throw badRequest('A file action object is required.');
  const action = bodyValue.action;
  const { project, index } = projectEntry(state, projectId);
  const now = commandNow(options);
  let nextProject: WorkspaceRecord;
  let affectedFileIds: string[];

  if (action.type === 'move') {
    if (!Array.isArray(action.fileIds))
      throw badRequest('fileIds must be an array.');
    if (
      action.fileIds.length < 1 ||
      action.fileIds.length > 200 ||
      action.fileIds.some(id => typeof id !== 'string' || !id)
    )
      throw badRequest('move requires 1-200 file ids.');
    affectedFileIds = [...new Set(action.fileIds as string[])];
    for (const fileId of affectedFileIds) fileEntry(state, projectId, fileId);
    if (action.folderId !== null && typeof action.folderId !== 'string')
      throw badRequest('folderId must be a string or null.');
    const folders = projectFolders(project);
    const target =
      action.folderId === null
        ? undefined
        : folders.find(folder => folder.id === action.folderId);
    if (action.folderId !== null && !target)
      throw notFound('The requested exhibit folder was not found.');
    const moving = new Set(affectedFileIds);
    nextProject = {
      ...project,
      exhibitFolders: folders.map(folder => {
        const fileIds = folder.fileIds.filter(id => !moving.has(id));
        if (target && folder.id === target.id)
          fileIds.push(...affectedFileIds.filter(id => !fileIds.includes(id)));
        return { ...folder, fileIds };
      }),
      updatedAt: now,
    };
  } else if (action.type === 'evidence-mark') {
    const fileId = text(action.fileId, 'fileId', 128);
    const locator = text(action.locator, 'locator', 240);
    const note = text(action.note, 'note', 4000, { required: false });
    fileEntry(state, projectId, fileId);
    const marks = evidenceMarks(project).map(mark => ({ ...mark }));
    const existing = marks.find(
      mark => mark.fileId === fileId && mark.locator === locator
    );
    const saved = {
      id: typeof existing?.id === 'string' ? existing.id : commandId(options),
      fileId,
      locator,
      note,
      createdAt:
        typeof existing?.createdAt === 'number' ? existing.createdAt : now,
      updatedAt: now,
    };
    nextProject = {
      ...project,
      evidenceMarks: [
        ...marks.filter(
          mark => !(mark.fileId === fileId && mark.locator === locator)
        ),
        saved,
      ],
      updatedAt: now,
    };
    affectedFileIds = [fileId];
  } else if (action.type === 'remove-evidence-mark') {
    const fileId = text(action.fileId, 'fileId', 128);
    fileEntry(state, projectId, fileId);
    const hasLocator = action.locator !== undefined;
    const hasMarkId = action.markId !== undefined;
    if (!hasLocator && !hasMarkId)
      throw badRequest('remove-evidence-mark requires locator or markId.');
    const locator = hasLocator
      ? text(action.locator, 'locator', 240)
      : undefined;
    const markId = hasMarkId ? text(action.markId, 'markId', 128) : undefined;
    nextProject = {
      ...project,
      evidenceMarks: evidenceMarks(project).filter(mark => {
        if (mark.fileId !== fileId) return true;
        if (markId !== undefined) return mark.id !== markId;
        return mark.locator !== locator;
      }),
      updatedAt: now,
    };
    affectedFileIds = [fileId];
  } else {
    throw badRequest(
      'File actions support move, evidence-mark, and remove-evidence-mark.'
    );
  }

  return {
    status: 200,
    state: updateProject(state, index, nextProject),
    body: { project: nextProject, affectedFileIds },
  };
}

function citationShapeValid(
  value: unknown,
  projectId: string,
  fileId: string,
  files: WorkspaceRecord[]
) {
  if (!record(value)) return false;
  const lengths: [unknown, number][] = [
    [value.sourceId, 128],
    [value.sourceName, 4096],
    [value.projectId, 128],
    [value.locator, 240],
    [value.text, 12000],
  ];
  if (
    lengths.some(
      ([item, max]) => typeof item !== 'string' || charLength(item) > max
    ) ||
    (value.citationId !== undefined &&
      (typeof value.citationId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9-]{0,100}$/.test(value.citationId))) ||
    (value.visualRegion !== undefined &&
      !validEvidenceRegion(value.visualRegion))
  )
    return false;
  return (
    value.projectId === projectId &&
    value.sourceId === fileId &&
    files.some(
      file => file.id === value.sourceId && file.projectId === projectId
    )
  );
}

function reviewColumns(review: WorkspaceRecord) {
  return Array.isArray(review.columns) ? review.columns.filter(record) : [];
}
function reviewRows(review: WorkspaceRecord) {
  return Array.isArray(review.rows) ? review.rows.filter(record) : [];
}
function reviewCells(review: WorkspaceRecord) {
  return Array.isArray(review.cells) ? review.cells.filter(record) : [];
}

function rowFileId(row: WorkspaceRecord) {
  return typeof row.fileId === 'string' ? row.fileId : row.id;
}
function cellFileId(cell: WorkspaceRecord, rows: WorkspaceRecord[] = []) {
  if (typeof cell.fileId === 'string') return cell.fileId;
  if (typeof cell.rowId !== 'string') return undefined;
  const row = rows.find(item => item.id === cell.rowId);
  return row ? rowFileId(row) : cell.rowId;
}

/** Implements PATCH /v2/reviews/{reviewId}. */
export function patchReview(
  state: WorkspaceCommandState,
  reviewId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue) || !Array.isArray(bodyValue.operations))
    throw badRequest('Review editing requires an operations array.');
  if (bodyValue.operations.length > 100)
    throw badRequest('Review editing accepts at most 100 operations.');
  const reviews = arrayOfRecords(state, 'reviews');
  const reviewIndex = reviews.findIndex(review => review.id === reviewId);
  if (reviewIndex < 0) throw notFound();
  const original = reviews[reviewIndex];
  const projectId =
    typeof original.projectId === 'string' ? original.projectId : '';
  if (!projectId) throw badRequest('Only project reviews can be edited.');
  projectEntry(state, projectId);
  const files = arrayOfRecords(state, 'files');
  let review: WorkspaceRecord = {
    ...original,
    columns: reviewColumns(original).map(column => ({ ...column })),
    rows: reviewRows(original).map(row => ({ ...row })),
    cells: reviewCells(original).map(cell => ({
      ...cell,
      sources: Array.isArray(cell.sources)
        ? cell.sources.map(source => (record(source) ? { ...source } : source))
        : [],
    })),
  };

  for (const operationValue of bodyValue.operations) {
    if (!record(operationValue) || typeof operationValue.op !== 'string')
      throw badRequest('Every review operation requires an op.');
    const operation = operationValue;
    const columns = reviewColumns(review);
    const rows = reviewRows(review);
    const cells = reviewCells(review);

    if (operation.op === 'rename') {
      const name = text(operation.name, 'name', 240, { trim: true });
      review = {
        ...review,
        name,
        title: name,
      };
    } else if (operation.op === 'upsert-row') {
      const file = fileEntry(state, projectId, operation.fileId);
      if (!rows.some(row => rowFileId(row) === file.id))
        review = {
          ...review,
          rows: [...rows, { id: file.id, fileId: file.id, name: file.name }],
        };
    } else if (operation.op === 'remove-row') {
      const fileId = text(operation.fileId, 'fileId', 128);
      if (!rows.some(row => rowFileId(row) === fileId))
        throw notFound('The requested review row was not found.');
      review = {
        ...review,
        rows: rows.filter(row => rowFileId(row) !== fileId),
        cells: cells.filter(cell => cellFileId(cell, rows) !== fileId),
      };
    } else if (operation.op === 'upsert-column') {
      const question = text(operation.question, 'question', 1200, {
        trim: true,
      });
      if (operation.columnId === undefined) {
        const column = { id: commandId(options), question };
        review = { ...review, columns: [...columns, column] };
      } else {
        const columnId = text(operation.columnId, 'columnId', 128);
        if (!columns.some(column => column.id === columnId))
          throw notFound('The requested review column was not found.');
        review = {
          ...review,
          columns: columns.map(column =>
            column.id === columnId ? { ...column, question } : column
          ),
        };
      }
    } else if (operation.op === 'remove-column') {
      const columnId = text(operation.columnId, 'columnId', 128);
      if (!columns.some(column => column.id === columnId))
        throw notFound('The requested review column was not found.');
      review = {
        ...review,
        columns: columns.filter(column => column.id !== columnId),
        cells: cells.filter(cell => cell.columnId !== columnId),
      };
    } else if (operation.op === 'upsert-cell') {
      const fileId = text(operation.fileId, 'fileId', 128);
      const columnId = text(operation.columnId, 'columnId', 128);
      const row = rows.find(item => rowFileId(item) === fileId);
      const column = columns.find(item => item.id === columnId);
      if (!row) throw notFound('The requested review row was not found.');
      if (!column) throw notFound('The requested review column was not found.');
      if (!own(operation, 'text') || typeof operation.text !== 'string')
        throw badRequest('upsert-cell requires text.');
      const cellText = text(operation.text, 'text', 20000, { required: false });
      const question =
        operation.question === undefined
          ? column.question
          : text(operation.question, 'question', 1200, { trim: true });
      const model =
        operation.model === undefined
          ? 'companion'
          : text(operation.model, 'model', 240, { trim: true });
      if (
        operation.sources !== undefined &&
        (!Array.isArray(operation.sources) ||
          operation.sources.some(
            source => !citationShapeValid(source, projectId, fileId, files)
          ))
      )
        throw badRequest(
          'Cell sources must be row-file case citations in this project.'
        );
      const sources = Array.isArray(operation.sources)
        ? operation.sources.map(source => ({ ...(source as WorkspaceRecord) }))
        : [];
      const cell = {
        fileId,
        columnId,
        question,
        text: cellText,
        model,
        sources,
      };
      const existingIndex = cells.findIndex(
        item => cellFileId(item, rows) === fileId && item.columnId === columnId
      );
      const nextCells = [...cells];
      if (existingIndex >= 0) nextCells[existingIndex] = cell;
      else nextCells.push(cell);
      review = { ...review, cells: nextCells };
    } else if (operation.op === 'remove-cell') {
      const fileId = text(operation.fileId, 'fileId', 128);
      const columnId = text(operation.columnId, 'columnId', 128);
      review = {
        ...review,
        cells: cells.filter(
          cell =>
            !(cellFileId(cell, rows) === fileId && cell.columnId === columnId)
        ),
      };
    } else {
      throw badRequest(`Unsupported review operation ${operation.op}.`);
    }
  }

  review = { ...review, updatedAt: commandNow(options) };
  return {
    status: 200,
    state: replaceArrayItem(state, 'reviews', reviewIndex, review),
    body: { review },
  };
}

const findingTextFields = [
  'charge',
  'element',
  'observation',
  'correction',
  'witness',
  'nextStep',
  'locator',
] as const;
const nullableFindingTextFields = [
  'question',
  'fileId',
  'secondFileId',
  'secondLocator',
  'secondObservation',
] as const;

function validFindingShape(finding: WorkspaceRecord) {
  const requiredStrings = [
    'id',
    'charge',
    'element',
    'observation',
    'correction',
    'witness',
    'nextStep',
    'locator',
  ];
  return (
    requiredStrings.every(key => typeof finding[key] === 'string') &&
    (finding.question === undefined || typeof finding.question === 'string') &&
    ['supports', 'undermines', 'unresolved'].includes(
      String(finding.direction)
    ) &&
    ['proposed', 'confirmed', 'disputed'].includes(String(finding.status)) &&
    (finding.sourceState === undefined ||
      ['current', 'unlinked', 'changed', 'unavailable'].includes(
        String(finding.sourceState)
      )) &&
    typeof finding.privateNote === 'boolean' &&
    (finding.fileId === undefined || typeof finding.fileId === 'string') &&
    (finding.comparisonKind === undefined ||
      finding.comparisonKind === 'cross-exhibit-contradiction') &&
    (finding.secondFileId === undefined ||
      typeof finding.secondFileId === 'string') &&
    (finding.secondLocator === undefined ||
      typeof finding.secondLocator === 'string') &&
    (finding.secondObservation === undefined ||
      typeof finding.secondObservation === 'string') &&
    (finding.comparisonKind === undefined ||
      (typeof finding.secondFileId === 'string' &&
        typeof finding.secondLocator === 'string' &&
        typeof finding.secondObservation === 'string')) &&
    (finding.comparisonKind !== undefined ||
      (finding.secondFileId === undefined &&
        finding.secondLocator === undefined &&
        finding.secondObservation === undefined))
  );
}

/** Implements POST /v2/projects/{projectId}/findings. */
/** Implements POST /v2/projects/{projectId}/reviews. */
export function createReview(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const { project, index } = projectEntry(state, projectId);
  const createdNow = commandNow(options);
  const name = text(bodyValue.name, 'name', 240, { trim: true });
  const columns: WorkspaceRecord[] = [];
  if (bodyValue.columns !== undefined) {
    if (
      !Array.isArray(bodyValue.columns) ||
      bodyValue.columns.length > 50 ||
      bodyValue.columns.some(item => typeof item !== 'string')
    )
      throw badRequest('columns must be at most 50 question strings.');
    for (const questionValue of bodyValue.columns)
      columns.push({
        id: commandId(options),
        question: text(questionValue, 'question', 1200, { trim: true }),
      });
  }
  const rows: WorkspaceRecord[] = [];
  if (bodyValue.rows !== undefined) {
    if (!Array.isArray(bodyValue.rows) || bodyValue.rows.length > 200)
      throw badRequest('rows must be at most 200 file rows.');
    // The route layer resolves rows against the merged file inventory —
    // workspace records alone do not cover discovery-only exhibits — and
    // enriches each row with its display name. Existence is an edge concern:
    // rows are plain references, exactly as when a file is later removed.
    for (const rowValue of bodyValue.rows) {
      if (!record(rowValue)) throw badRequest('rows must be file rows.');
      const fileId = text(rowValue.fileId, 'fileId', 128, { trim: true });
      const name = text(rowValue.name, 'name', 1024, { trim: true });
      if (!rows.some(row => rowFileId(row) === fileId))
        rows.push({ id: fileId, fileId, name });
    }
  }
  const review: WorkspaceRecord = {
    id: commandId(options),
    projectId,
    name,
    title: name,
    columns,
    rows,
    cells: [],
    createdAt: createdNow,
    updatedAt: createdNow,
  };
  const reviews = arrayOfRecords(state, 'reviews');
  const nextState = {
    ...state,
    reviews: [review, ...reviews],
  };
  return {
    status: 201,
    state: updateProject(nextState as WorkspaceCommandState, index, {
      ...project,
      updatedAt: createdNow,
    }) as WorkspaceCommandState,
    body: { review },
  };
}

export function createFinding(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  if (own(bodyValue, 'authorities'))
    throw badRequest('authorities cannot be edited through this endpoint.');
  const { project, index } = projectEntry(state, projectId);
  const fileId =
    bodyValue.fileId === undefined || bodyValue.fileId === null
      ? undefined
      : text(bodyValue.fileId, 'fileId', 128, { trim: true });
  const direction =
    bodyValue.direction === undefined ? 'unresolved' : bodyValue.direction;
  if (!['supports', 'undermines', 'unresolved'].includes(String(direction)))
    throw badRequest('direction must be supports, undermines, or unresolved.');
  if (direction !== 'unresolved' && !fileId)
    throw badRequest(
      'A supporting or undermining finding requires an evidence file.'
    );
  if (fileId) fileEntry(state, projectId, fileId);
  const locator =
    bodyValue.locator === undefined
      ? ''
      : text(bodyValue.locator, 'locator', 20000, { required: false });
  if (fileId && !locator.trim())
    throw badRequest('locator is required when fileId is supplied.');
  const privateNote = bodyValue.privateNote ?? false;
  if (typeof privateNote !== 'boolean')
    throw badRequest('privateNote must be a boolean.');
  const finding: WorkspaceRecord = {
    id: commandId(options),
    charge: text(bodyValue.charge, 'charge', 20000, { trim: true }),
    element: text(bodyValue.element, 'element', 20000, { trim: true }),
    observation: text(bodyValue.observation, 'observation', 20000, {
      trim: true,
    }),
    correction:
      bodyValue.correction === undefined
        ? ''
        : text(bodyValue.correction, 'correction', 20000, { required: false }),
    witness:
      bodyValue.witness === undefined
        ? ''
        : text(bodyValue.witness, 'witness', 20000, { required: false }),
    nextStep:
      bodyValue.nextStep === undefined
        ? ''
        : text(bodyValue.nextStep, 'nextStep', 20000, { required: false }),
    locator,
    direction,
    status: 'proposed',
    privateNote,
    sourceState: fileId ? 'current' : 'unlinked',
  };
  for (const key of ['question', 'secondLocator', 'secondObservation'] as const)
    if (bodyValue[key] !== undefined && bodyValue[key] !== null)
      finding[key] = text(bodyValue[key], key, 20000, { required: false });
  if (fileId) finding.fileId = fileId;
  if (bodyValue.secondFileId !== undefined && bodyValue.secondFileId !== null) {
    const secondFileId = text(bodyValue.secondFileId, 'secondFileId', 128, {
      trim: true,
    });
    fileEntry(state, projectId, secondFileId);
    finding.secondFileId = secondFileId;
  }
  if (
    bodyValue.comparisonKind !== undefined &&
    bodyValue.comparisonKind !== null
  ) {
    if (bodyValue.comparisonKind !== 'cross-exhibit-contradiction')
      throw badRequest('comparisonKind must be cross-exhibit-contradiction.');
    finding.comparisonKind = bodyValue.comparisonKind;
  }
  if (!validFindingShape(finding))
    throw badRequest('The finding violates the desktop defense-record shape.');
  const findings = Array.isArray(project.findings)
    ? project.findings.filter(record)
    : [];
  const nextProject = {
    ...project,
    findings: [finding, ...findings],
    updatedAt: commandNow(options),
  };
  return {
    status: 201,
    state: updateProject(state, index, nextProject),
    body: { finding, project: nextProject },
  };
}

const statementAssessmentValues = [
  'contradiction',
  'different-clock',
  'separate-incident',
  'approximate-recollection',
  'omission',
  'lookalike-nonissue',
] as const;
function statementAssessment(value: unknown) {
  if (!statementAssessmentValues.includes(String(value) as never))
    throw badRequest(
      'assessment must be one of the desktop statement-assessment values.'
    );
  return String(value);
}
function statementReason(body: WorkspaceRecord, assessment: string) {
  const reason =
    body.reason === undefined
      ? ''
      : text(body.reason, 'reason', 1500, { required: false, trim: true });
  if (assessment !== 'contradiction' && !reason)
    throw badRequest(
      'A reason is required when the assessment is not contradiction.'
    );
  return reason;
}
function projectFinding(project: WorkspaceRecord, findingId: unknown) {
  if (typeof findingId !== 'string' || !findingId)
    throw badRequest('A finding id is required.');
  const finding = (Array.isArray(project.findings) ? project.findings : [])
    .filter(record)
    .find(row => row.id === findingId);
  if (!finding)
    throw badRequest('The requested finding was not found in this matter.');
  return finding;
}

function workspaceProjectFiles(
  state: WorkspaceCommandState,
  projectId: string
) {
  return arrayOfRecords(state, 'files').filter(
    file => file.projectId === projectId
  );
}
function workspaceFindingSourceState(
  finding: WorkspaceRecord,
  files: WorkspaceRecord[]
) {
  if (
    finding.sourceState === 'changed' ||
    finding.sourceState === 'unavailable'
  )
    return finding.sourceState;
  const hasFile = (id: unknown) =>
    typeof id === 'string' && files.some(file => file.id === id);
  if (typeof finding.fileId === 'string' && finding.fileId)
    return finding.sourceState !== 'unlinked' &&
      hasFile(finding.fileId) &&
      (!finding.secondFileId || hasFile(finding.secondFileId))
      ? 'current'
      : 'unavailable';
  if (
    finding.sourceState === 'current' ||
    (!finding.sourceState &&
      typeof finding.locator === 'string' &&
      finding.locator.trim())
  )
    return 'unavailable';
  return 'unlinked';
}

function statementPairs(project: WorkspaceRecord) {
  return Array.isArray(project.statementPairs)
    ? project.statementPairs.filter(record)
    : [];
}

/** Implements POST /v2/projects/{projectId}/statement-pairs. */
export function createStatementPair(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const { project, index } = projectEntry(state, projectId);
  if (bodyValue.priorFindingId === bodyValue.laterFindingId)
    throw badRequest('priorFindingId and laterFindingId must differ.');
  const prior = projectFinding(project, bodyValue.priorFindingId);
  const later = projectFinding(project, bodyValue.laterFindingId);
  const priorWitness =
    typeof prior.witness === 'string' ? prior.witness.trim() : '';
  const laterWitness =
    typeof later.witness === 'string' ? later.witness.trim() : '';
  if (!priorWitness || priorWitness !== laterWitness)
    throw badRequest('Select two sourced accounts for the same named witness.');
  const files = workspaceProjectFiles(state, projectId);
  if (
    [prior, later].some(
      finding => workspaceFindingSourceState(finding, files) !== 'current'
    )
  )
    throw badRequest('Both compared accounts need current linked originals.');
  const priorId = String(bodyValue.priorFindingId);
  const laterId = String(bodyValue.laterFindingId);
  if (
    statementPairs(project).some(pair => {
      const ids = new Set([pair.priorFindingId, pair.laterFindingId]);
      return ids.has(priorId) && ids.has(laterId);
    })
  )
    throw badRequest('These accounts already have a saved comparison.');
  const assessment = statementAssessment(bodyValue.assessment);
  const reason = statementReason(bodyValue, assessment);
  const now = commandNow(options);
  const review: WorkspaceRecord = { assessment, reviewedAt: now };
  if (reason) review.reason = reason;
  const pair: WorkspaceRecord = {
    id: commandId(options),
    witness: priorWitness,
    priorFindingId: bodyValue.priorFindingId,
    laterFindingId: bodyValue.laterFindingId,
    assessment,
    reason,
    createdAt: now,
    updatedAt: now,
    reviews: [review],
  };
  const nextProject = {
    ...project,
    statementPairs: [pair, ...statementPairs(project)],
    updatedAt: now,
  };
  return {
    status: 201,
    state: updateProject(state, index, nextProject),
    body: { pair, project: nextProject },
  };
}

/** Implements PATCH /v2/projects/{projectId}/statement-pairs/{pairId}. */
export function reviewStatementPair(
  state: WorkspaceCommandState,
  projectId: string,
  pairId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const { project, index } = projectEntry(state, projectId);
  const pairs = statementPairs(project);
  const pairIndex = pairs.findIndex(pair => pair.id === pairId);
  if (pairIndex < 0) throw notFound();
  const assessment = statementAssessment(bodyValue.assessment);
  const reason = statementReason(bodyValue, assessment);
  const now = commandNow(options);
  const original = pairs[pairIndex];
  const review: WorkspaceRecord = { assessment, reviewedAt: now };
  if (reason) review.reason = reason;
  const pair: WorkspaceRecord = {
    ...original,
    assessment,
    reason,
    updatedAt: now,
    reviews: [
      ...(Array.isArray(original.reviews)
        ? original.reviews.filter(record)
        : []),
      review,
    ],
  };
  const nextPairs = [...pairs];
  nextPairs[pairIndex] = pair;
  const nextProject = { ...project, statementPairs: nextPairs, updatedAt: now };
  return {
    status: 200,
    state: updateProject(state, index, nextProject),
    body: { pair, project: nextProject },
  };
}

function normalizedLegalText(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}
function legalPinpointName(pinpoint: WorkspaceRecord) {
  if (pinpoint.kind === 'reporter-page')
    return 'reporter page ' + pinpoint.label;
  if (pinpoint.kind === 'paragraph') return 'paragraph ' + pinpoint.label;
  return 'statute subsection ' + pinpoint.label;
}
function copyDefined(
  target: WorkspaceRecord,
  source: WorkspaceRecord,
  keys: string[]
) {
  for (const key of keys)
    if (source[key] !== undefined) target[key] = source[key];
}

/** Implements POST /v2/projects/{projectId}/findings/{findingId}/authorities. */
export function attachFindingAuthority(
  state: WorkspaceCommandState,
  projectId: string,
  findingId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const { project, index } = projectEntry(state, projectId);
  const findings = Array.isArray(project.findings)
    ? project.findings.filter(record)
    : [];
  const findingIndex = findings.findIndex(finding => finding.id === findingId);
  if (findingIndex < 0) throw notFound();
  const threadId = text(bodyValue.threadId, 'threadId', 128, { trim: true });
  const messageId = text(bodyValue.messageId, 'messageId', 128, { trim: true });
  if (
    !Number.isSafeInteger(bodyValue.sourceIndex) ||
    Number(bodyValue.sourceIndex) < 0 ||
    Number(bodyValue.sourceIndex) > 99
  )
    throw badRequest('sourceIndex must be an integer from 0 through 99.');
  const thread = arrayOfRecords(state, 'threads').find(
    row => row.id === threadId && row.projectId === projectId
  );
  const message = (Array.isArray(thread?.messages) ? thread.messages : [])
    .filter(record)
    .find(row => row.id === messageId);
  const source = (
    Array.isArray(message?.researchSources) ? message.researchSources : []
  ).filter(record)[Number(bodyValue.sourceIndex)];
  if (!thread || !message || !source)
    throw badRequest(
      'The requested research source was not found in this matter.'
    );
  if (
    typeof source.excerpt !== 'string' ||
    !source.excerpt.trim() ||
    source.excerptKind === 'search-snippet'
  )
    throw badRequest(
      'Only verified full-text research passages can be attached as authority.'
    );
  const passage = text(bodyValue.passage, 'passage', 6000, { trim: true });
  if (!source.excerpt.includes(passage))
    throw badRequest(
      'The pinpoint passage must be copied verbatim from the saved authority text.'
    );
  const posture = String(bodyValue.posture);
  if (!['supporting', 'adverse'].includes(posture))
    throw badRequest('posture must be supporting or adverse.');
  const weight = String(bodyValue.weight);
  if (!['binding', 'persuasive', 'unverified'].includes(weight))
    throw badRequest('weight must be binding, persuasive, or unverified.');
  const pinpoints = (Array.isArray(source.pinpoints) ? source.pinpoints : [])
    .filter(record)
    .filter(
      pinpoint =>
        typeof pinpoint.text === 'string' &&
        typeof pinpoint.label === 'string' &&
        typeof pinpoint.kind === 'string' &&
        typeof pinpoint.part === 'string'
    );
  const wanted = normalizedLegalText(passage);
  const matches = wanted
    ? pinpoints.filter(pinpoint =>
        normalizedLegalText(String(pinpoint.text)).includes(wanted)
      )
    : [];
  let located: WorkspaceRecord | undefined;
  let explicitlyUnverified = false;
  if (matches.length === 1) located = matches[0];
  if (matches.length > 1) {
    if (bodyValue.occurrence === 'unverified') explicitlyUnverified = true;
    else if (
      !Number.isSafeInteger(bodyValue.occurrence) ||
      Number(bodyValue.occurrence) < 0 ||
      Number(bodyValue.occurrence) >= matches.length
    )
      throw badRequest(
        'This wording occurs in more than one verified place. Choose the exact occurrence, or use occurrence unverified.'
      );
    else located = matches[Number(bodyValue.occurrence)];
  }
  const manualPinpoint =
    bodyValue.pinpoint === undefined
      ? ''
      : text(bodyValue.pinpoint, 'pinpoint', 240, {
          required: false,
          trim: true,
        });
  const manualKind = String(bodyValue.pinpointKind ?? '');
  const manualPart = String(bodyValue.sourcePart ?? 'unverified');
  const validKinds = ['reporter-page', 'paragraph', 'statute-subsection'];
  const validParts = [
    'majority',
    'lead',
    'plurality',
    'per_curiam',
    'concurrence',
    'dissent',
    'statute',
  ];
  const authority: WorkspaceRecord = {
    id: commandId(options),
    title: text(source.title, 'authority title', 500, { trim: true }),
    citation: text(bodyValue.citation, 'citation', 240, { trim: true }),
    court:
      bodyValue.court === undefined
        ? ''
        : text(bodyValue.court, 'court', 240, { required: false, trim: true }),
    date:
      bodyValue.date === undefined
        ? ''
        : text(bodyValue.date, 'date', 80, { required: false, trim: true }),
    publisher: typeof source.publisher === 'string' ? source.publisher : '',
    url: text(source.url, 'authority url', 2000, { trim: true }),
    passage,
    excerpt: source.excerpt,
    posture,
    weight,
    treatment:
      bodyValue.treatment === undefined
        ? ''
        : text(bodyValue.treatment, 'treatment', 1200, {
            required: false,
            trim: true,
          }),
    pinpoint: located
      ? legalPinpointName(located)
      : explicitlyUnverified
        ? ''
        : manualPinpoint,
    pinpointKind: located
      ? located.kind
      : !explicitlyUnverified &&
          manualPinpoint &&
          validKinds.includes(manualKind)
        ? manualKind
        : undefined,
    sourcePart: located
      ? located.part
      : !explicitlyUnverified && validParts.includes(manualPart)
        ? manualPart
        : 'unverified',
  };
  if (!authority.pinpointKind) delete authority.pinpointKind;
  if (located?.label !== undefined) authority.pinpointLabel = located.label;
  if (located?.fragment !== undefined)
    authority.pinpointFragment = located.fragment;
  copyDefined(authority, source, [
    'edition',
    'treatmentStatus',
    'treatmentDepth',
    'bindingRank',
    'topics',
    'holding',
  ]);
  const original = findings[findingIndex];
  const finding: WorkspaceRecord = {
    ...original,
    authorities: [
      ...(Array.isArray(original.authorities)
        ? original.authorities.filter(record)
        : []),
      authority,
    ],
  };
  const nextFindings = [...findings];
  nextFindings[findingIndex] = finding;
  const nextProject = {
    ...project,
    findings: nextFindings,
    updatedAt: commandNow(options),
  };
  return {
    status: 201,
    state: updateProject(state, index, nextProject),
    body: { authority, finding, project: nextProject },
  };
}

/** Implements PATCH /v2/projects/{projectId}/findings/{findingId}. */
export function patchFinding(
  state: WorkspaceCommandState,
  projectId: string,
  findingId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  if (own(bodyValue, 'authorities'))
    throw badRequest('authorities cannot be edited through this endpoint.');
  const { project, index } = projectEntry(state, projectId);
  const findings = Array.isArray(project.findings)
    ? project.findings.filter(record)
    : [];
  const findingIndex = findings.findIndex(finding => finding.id === findingId);
  if (findingIndex < 0) throw notFound();
  const next: WorkspaceRecord = { ...findings[findingIndex] };

  for (const key of findingTextFields) {
    if (!own(bodyValue, key)) continue;
    next[key] = text(bodyValue[key], key, 20000, { required: false });
  }
  for (const key of nullableFindingTextFields)
    optionalPatchedText(
      bodyValue,
      key,
      key === 'fileId' || key === 'secondFileId' ? 128 : 20000,
      next
    );
  if (own(bodyValue, 'direction')) {
    if (
      !['supports', 'undermines', 'unresolved'].includes(
        String(bodyValue.direction)
      )
    )
      throw badRequest(
        'direction must be supports, undermines, or unresolved.'
      );
    next.direction = bodyValue.direction;
  }
  if (own(bodyValue, 'status')) {
    if (
      !['proposed', 'confirmed', 'disputed'].includes(String(bodyValue.status))
    )
      throw badRequest('status must be proposed, confirmed, or disputed.');
    next.status = bodyValue.status;
  }
  if (own(bodyValue, 'privateNote')) {
    if (typeof bodyValue.privateNote !== 'boolean')
      throw badRequest('privateNote must be a boolean.');
    next.privateNote = bodyValue.privateNote;
  }
  if (own(bodyValue, 'comparisonKind')) {
    if (bodyValue.comparisonKind === null) delete next.comparisonKind;
    else if (bodyValue.comparisonKind !== 'cross-exhibit-contradiction')
      throw badRequest('comparisonKind must be cross-exhibit-contradiction.');
    else next.comparisonKind = bodyValue.comparisonKind;
  }

  if (typeof next.fileId === 'string') fileEntry(state, projectId, next.fileId);
  if (typeof next.secondFileId === 'string')
    fileEntry(state, projectId, next.secondFileId);
  if (typeof next.fileId === 'string' && next.sourceState === 'unlinked')
    next.sourceState = 'current';
  if (next.fileId === undefined && next.sourceState === 'current')
    next.sourceState = 'unlinked';
  for (const key of [
    'charge',
    'element',
    'observation',
    'correction',
    'witness',
    'nextStep',
    'locator',
  ])
    if (next[key] === undefined) next[key] = '';
  if (next.privateNote === undefined) next.privateNote = false;
  if (!validFindingShape(next))
    throw badRequest(
      'The finding patch violates the desktop defense-record shape.'
    );

  const nextFindings = [...findings];
  nextFindings[findingIndex] = next;
  const nextProject = {
    ...project,
    findings: nextFindings,
    updatedAt: commandNow(options),
  };
  return {
    status: 200,
    state: updateProject(state, index, nextProject),
    body: { finding: next, project: nextProject },
  };
}

/** Implements PATCH /v2/projects/{projectId}/plea-offers/{offerId}. */
export function decidePleaOffer(
  state: WorkspaceCommandState,
  projectId: string,
  offerId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  if (
    !['undecided', 'accept', 'reject'].includes(String(bodyValue.instruction))
  )
    throw badRequest('instruction must be undecided, accept, or reject.');
  const note =
    bodyValue.note === undefined
      ? undefined
      : text(bodyValue.note, 'note', 2000, { required: false, trim: true });
  const decidedBy = text(bodyValue.decidedBy, 'decidedBy', 180, {
    trim: true,
  });
  const { project, index } = projectEntry(state, projectId);
  const offers = Array.isArray(project.pleaOffers)
    ? project.pleaOffers.filter(record)
    : [];
  const offerIndex = offers.findIndex(offer => offer.id === offerId);
  if (offerIndex < 0) throw notFound();
  const original = offers[offerIndex];
  const offerRevision =
    typeof original.revision === 'number' &&
    Number.isSafeInteger(original.revision)
      ? original.revision
      : 1;
  const now = commandNow(options);
  const history = Array.isArray(original.decisionHistory)
    ? original.decisionHistory.filter(record).map(item => ({ ...item }))
    : [];
  const legacyInstruction =
    typeof original.clientInstruction === 'string'
      ? original.clientInstruction
      : undefined;
  if (
    legacyInstruction &&
    legacyInstruction !== 'undecided' &&
    ['accept', 'reject', 'counter', 'questions'].includes(legacyInstruction) &&
    !history.some(
      item =>
        item.offerRevision === offerRevision &&
        item.instruction === legacyInstruction
    )
  )
    history.push({
      instruction: legacyInstruction,
      offerRevision,
      recordedAt:
        typeof original.updatedAt === 'number' &&
        Number.isFinite(original.updatedAt)
          ? original.updatedAt
          : typeof original.createdAt === 'number' &&
              Number.isFinite(original.createdAt)
            ? original.createdAt
            : now,
    });
  const decision: WorkspaceRecord = {
    instruction: bodyValue.instruction,
    offerRevision,
    recordedAt: now,
    recordedBy: decidedBy,
  };
  if (note) decision.note = note;
  const offer: WorkspaceRecord = {
    ...original,
    clientInstruction: bodyValue.instruction,
    decisionRevision: offerRevision,
    decisionBy: decidedBy,
    decisionAt: now,
    decisionHistory: [...history, decision],
    updatedAt: now,
  };
  if (note) offer.decisionNote = note;
  else delete offer.decisionNote;
  const nextOffers = [...offers];
  nextOffers[offerIndex] = offer;
  const nextProject = {
    ...project,
    pleaOffers: nextOffers,
    updatedAt: now,
  };
  return {
    status: 200,
    state: updateProject(state, index, nextProject),
    body: { offer, project: nextProject },
  };
}

function auditPayload(event: WorkspaceRecord) {
  return JSON.stringify({
    id: event.id,
    at: event.at,
    action: event.action,
    subject: event.subject,
    previousDigest: event.previousDigest,
    projectId: event.projectId,
    contentDigest: event.contentDigest,
  });
}

const auditActions = new Set([
  'packet-previewed',
  'packet-exported',
  'workspace-backup-exported',
  'workspace-backup-restored',
  'redacted-pdf-previewed',
  'redacted-pdf-save-completed',
  'redacted-pdf-save-canceled',
  'redacted-pdf-save-failed',
]);

/** Returns only well-formed audit events in their stored order. */
export function publicAuditEvents(value: unknown): WorkspaceRecord[] {
  const rows = Array.isArray(value) ? value.filter(record) : [];
  return rows.flatMap(event => {
    if (
      typeof event.id !== 'string' ||
      event.id.length > 128 ||
      !Number.isFinite(event.at) ||
      !auditActions.has(String(event.action)) ||
      typeof event.subject !== 'string' ||
      event.subject.length > 500 ||
      typeof event.digest !== 'string' ||
      !/^[\da-f]{64}$/.test(event.digest) ||
      typeof event.previousDigest !== 'string' ||
      (event.previousDigest !== 'genesis' &&
        !/^[\da-f]{64}$/.test(event.previousDigest)) ||
      (event.projectId !== undefined &&
        (typeof event.projectId !== 'string' ||
          event.projectId.length > 128)) ||
      (event.contentDigest !== undefined &&
        (typeof event.contentDigest !== 'string' ||
          !/^[\da-f]{64}$/.test(event.contentDigest)))
    )
      return [];
    return [
      {
        id: event.id,
        at: event.at,
        action: event.action,
        subject: event.subject,
        previousDigest: event.previousDigest,
        ...(typeof event.projectId === 'string'
          ? { projectId: event.projectId }
          : {}),
        ...(typeof event.contentDigest === 'string'
          ? { contentDigest: event.contentDigest }
          : {}),
        digest: event.digest,
      },
    ];
  });
}

/** Verifies the same ordered hash chain as the desktop protection settings. */
export function verifyAuditEventChain(events: WorkspaceRecord[]) {
  let previousDigest = 'genesis';
  for (const event of events) {
    if (event.previousDigest !== previousDigest) return false;
    const unsigned = { ...event };
    delete unsigned.digest;
    if (sha256HexSync(auditPayload(unsigned)) !== event.digest) return false;
    previousDigest = String(event.digest);
  }
  return true;
}

/** Records the same append-only packet audit event as the desktop export surface. */
export function recordPacketAudit(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const project = projectEntry(state, projectId);
  const action = String(bodyValue.action);
  if (!['packet-previewed', 'packet-exported'].includes(action))
    throw badRequest('action must be packet-previewed or packet-exported.');
  const subject = text(bodyValue.subject, 'subject', 500, { trim: true });
  const contentDigest = text(bodyValue.contentDigest, 'contentDigest', 64, {
    trim: true,
  });
  if (!/^[\da-f]{64}$/.test(contentDigest))
    throw badRequest('contentDigest must be a lowercase SHA-256 hex digest.');
  const events = arrayOfRecords(state, 'auditLog');
  const unsigned: WorkspaceRecord = {
    id: commandId(options),
    at: commandNow(options),
    action,
    subject,
    previousDigest:
      typeof events.at(-1)?.digest === 'string'
        ? events.at(-1)?.digest
        : 'genesis',
    projectId,
    contentDigest,
  };
  const event = {
    ...unsigned,
    digest: sha256HexSync(auditPayload(unsigned)),
  };
  return {
    status: 200,
    state: {
      ...state,
      auditLog: [...events, event].slice(-1000),
    },
    body: { event, project },
  };
}

/** Implements PATCH /v2/projects/{projectId}/draft. */
export function patchProjectDraft(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  if (!own(bodyValue, 'draft') && !own(bodyValue, 'motionDraft'))
    throw badRequest('Draft editing requires draft or motionDraft.');
  const { project, index } = projectEntry(state, projectId);
  const next = { ...project };
  if (own(bodyValue, 'draft'))
    next.draft = text(bodyValue.draft, 'draft', 500000, { required: false });
  if (own(bodyValue, 'motionDraft'))
    next.motionDraft = text(bodyValue.motionDraft, 'motionDraft', 500000, {
      required: false,
    });
  next.updatedAt = commandNow(options);
  return {
    status: 200,
    state: updateProject(state, index, next),
    body: { project: next },
  };
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function captureFileRecord(value: unknown, projectId: string) {
  if (!record(value)) throw badRequest('A captured file object is required.');
  const file = jsonClone(value);
  if (
    typeof file.id !== 'string' ||
    !file.id ||
    file.projectId !== projectId ||
    typeof file.name !== 'string' ||
    !file.name ||
    typeof file.size !== 'number' ||
    !Number.isSafeInteger(file.size) ||
    typeof file.updatedAt !== 'number' ||
    !Number.isFinite(file.updatedAt)
  )
    throw badRequest('The captured file metadata is invalid.');
  return file;
}
function sameDigest(left: unknown, right: unknown) {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    left.toLocaleLowerCase() === right.toLocaleLowerCase()
  );
}
function mergeCapturedWorkspaceFile(
  existing: WorkspaceRecord,
  imported: WorkspaceRecord,
  projectId: string,
  now: number
) {
  const merged: WorkspaceRecord = { ...imported, ...existing };
  const importedKeys = [
    'size',
    'sourceFormat',
    'sourceStatus',
    'passageCount',
    'originalStorage',
    'sha256',
    'bates',
    'productionPath',
    'productionId',
    'productionName',
    'receivedAt',
    'replacesFileId',
    'imageOcr',
    'imageOcrVersion',
    'pdfCoverage',
    'textIndexed',
    'coverageNotes',
  ];
  for (const key of importedKeys) {
    if (
      existing.productionId !== undefined &&
      (key === 'productionId' ||
        key === 'productionName' ||
        key === 'receivedAt')
    )
      continue;
    if (imported[key] !== undefined) merged[key] = imported[key];
  }
  if (typeof existing.name !== 'string' || !existing.name)
    merged.name = imported.name;
  const existingUpdatedAt =
    typeof existing.updatedAt === 'number' &&
    Number.isFinite(existing.updatedAt)
      ? existing.updatedAt
      : 0;
  const importedUpdatedAt =
    typeof imported.updatedAt === 'number' &&
    Number.isFinite(imported.updatedAt)
      ? imported.updatedAt
      : now;
  merged.id = existing.id;
  merged.projectId = projectId;
  merged.updatedAt = Math.max(existingUpdatedAt, importedUpdatedAt);
  return merged;
}
function rewriteCaptureReceiptFileIds(
  productionValue: unknown,
  importedFileId: string,
  publicFileId: string
) {
  if (!record(productionValue)) return undefined;
  const production = jsonClone(productionValue);
  if (importedFileId === publicFileId || !Array.isArray(production.items))
    return production;
  production.items = production.items.map(item => {
    if (!record(item)) return item;
    const next = { ...item };
    if (next.fileId === importedFileId) next.fileId = publicFileId;
    if (next.duplicateOfFileId === importedFileId)
      next.duplicateOfFileId = publicFileId;
    return next;
  });
  return production;
}

/**
 * Records a completed phone capture in the authoritative workspace. This is
 * the workspace half of the desktop's normal import pipeline: the discovery
 * store owns extraction and originals, while the workspace owns the visible
 * file inventory and production receipt.
 */
export function recordCaptureImport(
  state: WorkspaceCommandState,
  projectId: string,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const imported = captureFileRecord(bodyValue.file, projectId);
  const importedFileId = imported.id as string;
  const now = commandNow(options);
  const { project, index } = projectEntry(state, projectId);
  const files = arrayOfRecords(state, 'files');
  let fileIndex = files.findIndex(
    file => file.id === importedFileId && file.projectId === projectId
  );
  if (fileIndex < 0 && typeof imported.sha256 === 'string' && imported.sha256)
    fileIndex = files.findIndex(
      file =>
        file.projectId === projectId && sameDigest(file.sha256, imported.sha256)
    );
  const existing = fileIndex >= 0 ? files[fileIndex] : undefined;
  const file = existing
    ? mergeCapturedWorkspaceFile(existing, imported, projectId, now)
    : { ...imported, projectId };
  const publicFileId = file.id as string;
  const nextFiles = [...files];
  if (fileIndex >= 0) nextFiles[fileIndex] = file;
  else nextFiles.push(file);
  nextFiles.sort((a, b) => {
    const left = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
    const right = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
    return right - left;
  });
  const production = rewriteCaptureReceiptFileIds(
    bodyValue.production,
    importedFileId,
    publicFileId
  );
  const productions = Array.isArray(project.productions)
    ? project.productions.filter(record)
    : [];
  const existingProduction =
    production && typeof production.id === 'string'
      ? productions.find(row => row.id === production.id)
      : undefined;
  const nextProductions =
    production && !existingProduction
      ? [production, ...productions]
      : productions;
  const nextProject = {
    ...project,
    ...(production ? { productions: nextProductions } : {}),
    updatedAt: now,
  };
  const nextState = replaceArrayItem(
    { ...state, files: nextFiles },
    'projects',
    index,
    nextProject
  );
  return {
    status: 200,
    state: nextState,
    body: {
      file,
      ...(production ? { production } : {}),
      project: nextProject,
    },
  };
}

const BUILT_IN_BOTS = new Set(['general', 'westlaw', 'lexis']);
const BOT_PROVIDERS = new Set(['courtlistener', 'westlaw', 'lexis']);

function validBotBody(bodyValue: unknown, existing?: WorkspaceRecord) {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const merged: WorkspaceRecord = { ...existing };
  if (bodyValue.name !== undefined || !existing)
    merged.name = text(bodyValue.name, 'name', 48, { trim: true });
  if (bodyValue.provider !== undefined) {
    if (
      bodyValue.provider !== null &&
      !BOT_PROVIDERS.has(String(bodyValue.provider))
    )
      throw badRequest('provider must be courtlistener, westlaw, or lexis.');
    if (bodyValue.provider === null) delete merged.provider;
    else merged.provider = bodyValue.provider;
  }
  for (const key of ['jurisdiction', 'instructions'] as const) {
    if (bodyValue[key] !== undefined) {
      const max = key === 'jurisdiction' ? 150 : 2000;
      const value = text(bodyValue[key], key, max, {
        required: false,
        trim: true,
      });
      if (value) merged[key] = value;
      else delete merged[key];
    }
  }
  return merged;
}

/** Implements POST /v2/bots and PATCH /v2/bots/{botId}. */
export function upsertBot(
  state: WorkspaceCommandState,
  botId: string | undefined,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  const bots = arrayOfRecords(state, 'bots');
  const existing = botId ? bots.find(bot => bot.id === botId) : undefined;
  if (botId && !existing) throw notFound('The requested bot was not found.');
  const merged = validBotBody(bodyValue, existing);
  if (
    bots.some(
      bot =>
        bot.id !== botId &&
        typeof bot.name === 'string' &&
        bot.name.toLocaleLowerCase() === String(merged.name).toLocaleLowerCase()
    )
  )
    throw badRequest('Choose a unique bot name.');
  const now = commandNow(options);
  const bot: WorkspaceRecord = {
    ...merged,
    id: botId ?? commandId(options),
    name: merged.name,
    updatedAt: now,
  };
  const nextBots = existing
    ? bots.map(item => (item.id === botId ? bot : item))
    : [...bots, bot];
  return {
    status: existing ? 200 : 201,
    state: { ...state, bots: nextBots },
    body: { bot },
  };
}

/** Implements POST /v2/bots/{botId}/delete. */
export function deleteBot(
  state: WorkspaceCommandState,
  botId: string,
  _bodyValue: unknown,
  _options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (BUILT_IN_BOTS.has(botId))
    throw badRequest('A built-in bot cannot be removed.');
  const bots = arrayOfRecords(state, 'bots');
  if (!bots.some(bot => bot.id === botId))
    throw notFound('The requested bot was not found.');
  const threads = arrayOfRecords(state, 'threads').map(thread =>
    thread.botId === botId ? { ...thread, botId: undefined } : thread
  );
  return {
    status: 200,
    state: {
      ...state,
      bots: bots.filter(bot => bot.id !== botId),
      threads,
    },
    body: { deleted: true, botId },
  };
}

const WORKFLOW_NAME_LIMIT = 180;
const WORKFLOW_PROMPT_LIMIT = 12000;

function validWorkflowBody(bodyValue: unknown, existing?: WorkspaceRecord) {
  if (!record(bodyValue)) throw badRequest('Request body must be an object.');
  const merged: WorkspaceRecord = { ...existing };
  if (bodyValue.name !== undefined || !existing)
    merged.name = text(bodyValue.name, 'name', WORKFLOW_NAME_LIMIT, {
      trim: true,
    });
  if (bodyValue.prompt !== undefined || !existing)
    merged.prompt = text(bodyValue.prompt, 'prompt', WORKFLOW_PROMPT_LIMIT, {
      trim: true,
    });
  return merged;
}

/** Implements POST /v2/workflows and PATCH /v2/workflows/{workflowId}. */
export function upsertWorkflow(
  state: WorkspaceCommandState,
  workflowId: string | undefined,
  bodyValue: unknown,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  const workflows = arrayOfRecords(state, 'workflows');
  const existing = workflowId
    ? workflows.find(workflow => workflow.id === workflowId)
    : undefined;
  if (workflowId && !existing)
    throw notFound('The requested workflow was not found.');
  const merged = validWorkflowBody(bodyValue, existing);
  const workflow: WorkspaceRecord = {
    ...merged,
    id: workflowId ?? commandId(options),
    name: merged.name,
    prompt: merged.prompt,
  };
  const nextWorkflows = existing
    ? workflows.map(item => (item.id === workflowId ? workflow : item))
    : [...workflows, workflow];
  return {
    status: existing ? 200 : 201,
    state: { ...state, workflows: nextWorkflows },
    body: { workflow },
  };
}

/** Implements POST /v2/workflows/{workflowId}/delete. */
export function deleteWorkflow(
  state: WorkspaceCommandState,
  workflowId: string,
  _bodyValue: unknown,
  _options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  const workflows = arrayOfRecords(state, 'workflows');
  if (!workflows.some(workflow => workflow.id === workflowId))
    throw notFound('The requested workflow was not found.');
  return {
    status: 200,
    state: {
      ...state,
      workflows: workflows.filter(workflow => workflow.id !== workflowId),
    },
    body: { deleted: true, workflowId },
  };
}

export type SynchronousWorkspaceCommand = {
  type: string;
  baseRevision?: unknown;
  input?: unknown;
  projectId?: unknown;
  reviewId?: unknown;
  threadId?: unknown;
  botId?: unknown;
  workflowId?: unknown;
  findingId?: unknown;
  pairId?: unknown;
  offerId?: unknown;
  action?: unknown;
  operations?: unknown;
  patch?: unknown;
  draft?: unknown;
  motionDraft?: unknown;
};

function commandIdentifier(value: unknown, field: string) {
  if (typeof value !== 'string' || !value)
    throw badRequest(`${field} must be a string.`);
  return value;
}

/**
 * Applies the command envelope used by the companion command executor.
 * The executor remains responsible for baseRevision validation, serialized
 * workspace coordination, persistence and snapshot construction.
 */
export function applySynchronousWorkspaceCommand(
  state: WorkspaceCommandState,
  command: SynchronousWorkspaceCommand,
  options: WorkspaceCommandOptions = {}
): WorkspaceCommandResult {
  if (!command || typeof command !== 'object')
    throw badRequest('Workspace command must be an object.');
  if (command.type === 'create-project')
    return createMatter(state, command.input ?? {}, options);
  if (command.type === 'upsert-bot')
    return upsertBot(
      state,
      command.botId !== undefined
        ? commandIdentifier(command.botId, 'botId')
        : undefined,
      command.input ?? {},
      options
    );
  if (command.type === 'delete-bot')
    return deleteBot(
      state,
      commandIdentifier(command.botId, 'botId'),
      command.input ?? {},
      options
    );
  if (command.type === 'upsert-workflow')
    return upsertWorkflow(
      state,
      command.workflowId !== undefined
        ? commandIdentifier(command.workflowId, 'workflowId')
        : undefined,
      command.input ?? {},
      options
    );
  if (command.type === 'delete-workflow')
    return deleteWorkflow(
      state,
      commandIdentifier(command.workflowId, 'workflowId'),
      command.input ?? {},
      options
    );
  if (command.type === 'update-project')
    return updateMatter(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'create-thread')
    return createMatterThread(
      state,
      command.projectId === undefined
        ? undefined
        : commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'patch-thread')
    return patchThread(
      state,
      commandIdentifier(command.threadId, 'threadId'),
      command.input ?? {},
      options
    );
  if (command.type === 'save-thread-prompt')
    return saveThreadPrompt(
      state,
      commandIdentifier(command.threadId, 'threadId'),
      options
    );
  if (command.type === 'update-quick-actions')
    return replaceQuickActions(state, command.input ?? {});
  if (command.type === 'delete-thread')
    return deleteThread(state, commandIdentifier(command.threadId, 'threadId'));
  if (command.type === 'file-action')
    return applyFileAction(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      { action: command.action },
      options
    );
  if (command.type === 'create-review')
    return createReview(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'patch-review')
    return patchReview(
      state,
      commandIdentifier(command.reviewId, 'reviewId'),
      { operations: command.operations },
      options
    );
  if (command.type === 'create-finding')
    return createFinding(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'create-statement-pair')
    return createStatementPair(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'review-statement-pair')
    return reviewStatementPair(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      commandIdentifier(command.pairId, 'pairId'),
      command.input ?? {},
      options
    );
  if (command.type === 'attach-finding-authority')
    return attachFindingAuthority(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      commandIdentifier(command.findingId, 'findingId'),
      command.input ?? {},
      options
    );
  if (command.type === 'patch-finding')
    return patchFinding(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      commandIdentifier(command.findingId, 'findingId'),
      command.patch ?? {},
      options
    );
  if (command.type === 'plea-offer-decision')
    return decidePleaOffer(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      commandIdentifier(command.offerId, 'offerId'),
      command.input ?? {},
      options
    );
  if (command.type === 'record-artifact')
    return recordArtifactRegistration(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      options
    );
  if (command.type === 'record-capture-import')
    return recordCaptureImport(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'record-packet-audit')
    return recordPacketAudit(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      command.input ?? {},
      options
    );
  if (command.type === 'patch-draft') {
    const body: WorkspaceRecord = {};
    if (Object.prototype.hasOwnProperty.call(command, 'draft'))
      body.draft = command.draft;
    if (Object.prototype.hasOwnProperty.call(command, 'motionDraft'))
      body.motionDraft = command.motionDraft;
    return patchProjectDraft(
      state,
      commandIdentifier(command.projectId, 'projectId'),
      body,
      options
    );
  }
  throw badRequest('Unsupported workspace command.');
}
