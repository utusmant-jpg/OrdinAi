import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import type { CompanionDeviceInfo } from '../../shared/ordin-companion';
import type { ModelResult, ModelSettings } from '../../shared/ordin-models';
import { isProviderId, PROVIDER_IDS } from '../../shared/ordin-models';
import type { PresentationWindowState } from '../../shared/ordin-presentation';
import { recordingKind } from '../../shared/ordin-recordings';
import type { DiscoveryStore } from '../discovery/store';
import { probeRecording } from '../evidence/recording-plan';
import type { CompanionPhoneActivityStore } from './activity';
import { companionCommandActivity } from './activity-events';
import {
  CompanionArtifactError,
  type CompanionArtifactStore,
} from './artifacts';
import {
  CAPTURE_CHUNK_BYTES,
  CAPTURE_MAX_FILE_BYTES,
  type CompanionCaptureUploadStore,
  validateCaptureUploadMetadata,
} from './capture-uploads';
import type {
  CompanionEntityChange,
  CompanionRunCompletionMetadata,
  CompanionRunCompletionNotice,
} from './change-feed';
import {
  CompanionCommandError,
  type CompanionCommandExecutor,
} from './command-executor';
import {
  buildDraftPacket,
  buildMotionPacket,
  draftingOriginals,
  draftingProject,
  draftMotionText,
  draftPacketFindingIds,
  draftPacketKind,
  draftRedactionText,
  motionDraftChecks,
  motionEvidenceIds,
  packetAuditSubject,
  selectDraftFindings,
  validateDraftPacketSelection,
  verifyDraftingDigests,
  verifyMotionDigests,
} from './drafting';
import {
  badRequest,
  CompanionHttpError,
  notFound,
  readBinaryBody,
  readJsonBody,
  writeJson,
} from './http';
import {
  type CompanionIdempotencyStore,
  validIdempotencyKey,
} from './idempotency-store';
import type { CompanionWorkspaceSnapshot } from './projection';
import {
  findProject,
  findReview,
  findThread,
  projectCounts,
  projectFileInventory,
  snapshotInfo,
} from './projection';
import type { CompanionRunStore } from './run-store';
import { unicodeLength } from './unicode';
import { publicAuditEvents, verifyAuditEventChain } from './workspace-commands';

type HandlerResult = { status: number; body: Record<string, unknown> };
export type CompanionV2Context = {
  discovery: DiscoveryStore;
  commands?: CompanionCommandExecutor;
  idempotency?: CompanionIdempotencyStore;
  runs?: CompanionRunStore;
  artifacts?: CompanionArtifactStore;
  activity?: CompanionPhoneActivityStore;
  activityCommandId?: string;
  captureUploads?: CompanionCaptureUploadStore;
  modelSettings?: () => Promise<ModelResult<ModelSettings>>;
  presentation?: () => PresentationWindowState;
  device?: CompanionDeviceInfo;
  workspace(): Promise<CompanionWorkspaceSnapshot>;
  observeWorkspace?(snapshot: CompanionWorkspaceSnapshot): void;
  changesSince?(
    sinceRevision: number,
    currentRevision: number,
    sinceRunSequence?: number
  ): {
    changes: CompanionEntityChange[];
    truncated: boolean;
    completedRuns?: CompanionRunCompletionNotice[];
    runSequence?: number;
    runsTruncated?: boolean;
  };
  waitForWorkspaceChange?(timeoutMs: number): Promise<boolean>;
  noteRunCommitted?(runId: string, revision: number): void;
  noteRunFinished?(
    run: {
      id: string;
      kind: string;
      status: string;
      finishedAt?: number;
    },
    metadata: CompanionRunCompletionMetadata
  ): void;
  revalidateDevice?(): Promise<CompanionDeviceInfo | undefined>;
};

const commandFeatures = {
  chat: true,
  threadEditing: true,
  createMatter: true,
  matterEditing: true,
  fileActions: true,
  research: true,
  reviewEditing: true,
  reviewCreation: true,
  findingEditing: true,
  findingCreation: true,
  statementPairReview: true,
  authorityPinning: true,
  draftEditing: true,
  draftDocument: true,
  draftPackets: true,
  motionCitationReview: true,
  auditLogRead: true,
  auditLogFiltering: true,
  presentationStatus: true,
  pleaOfferDecisions: true,
  evidenceProcessing: true,
  evidenceFrameInspection: true,
  redactedPdfArtifacts: true,
  binderActions: true,
  binderReordering: true,
  workflowRuns: true,
  changeFeed: true,
  bootstrap: true,
  captureUploads: true,
  botEditing: true,
  workflowEditing: true,
  quickActionEditing: true,
} as const;

export function capabilitiesBody(
  device: CompanionDeviceInfo,
  snapshot: CompanionWorkspaceSnapshot
) {
  return {
    protocol: 2,
    features: commandFeatures,
    scopes: device.scopes ?? ['companion.read'],
    execution: {
      chatModelConfigured: true,
      researchProviders: ['courtlistener', 'westlaw-saved'],
    },
    limits: {
      bodyBytes: 1048576,
      textChars: 20000,
      operations: 100,
      fileIds: 200,
      runRetentionMs: 900000,
      captureUploadBytes: CAPTURE_MAX_FILE_BYTES,
      captureChunkBytes: CAPTURE_CHUNK_BYTES,
    },
    serverTime: Date.now(),
    snapshot: snapshotInfo(snapshot),
  };
}

const fileIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function requireFileIdFormat(value: unknown) {
  if (typeof value === 'string' && !fileIdPattern.test(value))
    throw badRequest('Invalid file id.');
}
function hasWrite(device: CompanionDeviceInfo) {
  return device.scopes?.includes('companion.write') === true;
}
function requireWrite(device: CompanionDeviceInfo) {
  if (!hasWrite(device))
    throw new CompanionHttpError(
      403,
      'forbidden',
      'This paired device does not have companion write access.'
    );
}
function asObject(value: unknown, field: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw badRequest(`${field} must be an object.`);
  return value as Record<string, unknown>;
}
function optionalString(value: unknown, field: string, max: number) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || unicodeLength(value) > max)
    throw badRequest(`${field} must be a string of at most ${max} characters.`);
  return value;
}
function requiredString(value: unknown, field: string, max: number) {
  const text = optionalString(value, field, max);
  if (!text?.trim()) throw badRequest(`${field} is required.`);
  return text.trim();
}
function convertError(error: unknown): never {
  if (error instanceof CompanionArtifactError)
    throw new CompanionHttpError(
      error.status,
      error.code,
      error.message,
      error.retryable
    );
  if (error instanceof CompanionCommandError)
    throw new CompanionHttpError(
      error.status,
      error.code,
      error.message,
      error.retryable,
      error.currentRevision
    );
  throw error;
}
function captureProductionId(uploadId: string) {
  const hex = createHash('sha256')
    .update('ordin-capture-production:' + uploadId)
    .digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function bodyHash(raw: string | Buffer) {
  return createHash('sha256').update(raw).digest('hex');
}
function idempotencyLockKey(input: {
  deviceId: string;
  method?: string;
  path: string;
  key: string;
}) {
  return [input.deviceId, input.method ?? '', input.path, input.key].join('\0');
}
const idempotencyLocks = new WeakMap<
  CompanionIdempotencyStore,
  Map<string, Promise<unknown>>
>();
async function withIdempotency(
  store: CompanionIdempotencyStore,
  input: {
    device: CompanionDeviceInfo;
    method?: string;
    path: string;
    key: unknown;
    raw: string | Buffer;
  },
  execute: () => Promise<HandlerResult>,
  response: ServerResponse
) {
  if (!validIdempotencyKey(input.key))
    throw badRequest(
      'A valid Idempotency-Key header is required for this companion command.'
    );
  let locks = idempotencyLocks.get(store);
  if (!locks) {
    locks = new Map();
    idempotencyLocks.set(store, locks);
  }
  const lockKey = idempotencyLockKey({
    deviceId: input.device.id,
    method: input.method,
    path: input.path,
    key: input.key,
  });
  const previous = locks.get(lockKey) ?? Promise.resolve();
  const operation = previous.then(async () => {
    const stored = await store.lookup({
      key: input.key as string,
      deviceId: input.device.id,
      method: input.method ?? '',
      path: input.path,
      bodyHash: bodyHash(input.raw),
    });
    if (stored?.conflict)
      throw new CompanionHttpError(
        409,
        'conflict',
        'This Idempotency-Key was already used with a different request body.'
      );
    if (stored) {
      writeJson(response, stored.status, stored.body, {
        'idempotency-replayed': 'true',
      });
      return;
    }
    const result = await execute();
    await store.store({
      key: input.key as string,
      deviceId: input.device.id,
      method: input.method ?? '',
      path: input.path,
      bodyHash: bodyHash(input.raw),
      status: result.status,
      body: result.body,
    });
    writeJson(response, result.status, result.body);
  });
  const storedOperation = operation.catch(() => {});
  locks.set(lockKey, storedOperation);
  try {
    await operation;
  } finally {
    if (locks.get(lockKey) === storedOperation) locks.delete(lockKey);
  }
}
function requireCommandInfrastructure(ctx: CompanionV2Context) {
  if (!ctx.commands || !ctx.idempotency || !ctx.runs)
    throw new CompanionHttpError(
      503,
      'workspace_unavailable',
      'Companion command support is not initialized on this desktop.',
      true
    );
  return {
    commands: ctx.commands,
    idempotency: ctx.idempotency,
    runs: ctx.runs,
  };
}
function requireArtifactStore(ctx: CompanionV2Context) {
  if (!ctx.artifacts)
    throw new CompanionHttpError(
      503,
      'workspace_unavailable',
      'Companion artifact support is not initialized on this desktop.',
      true
    );
  return ctx.artifacts;
}
function requireCaptureUploadStore(ctx: CompanionV2Context) {
  if (!ctx.captureUploads)
    throw new CompanionHttpError(
      503,
      'workspace_unavailable',
      'Companion capture upload support is not initialized on this desktop.',
      true
    );
  return ctx.captureUploads;
}
function artifactDisposition(filename: string) {
  const fallback =
    filename
      .replace(/[\\"/\r\n]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_')
      .slice(0, 180) || 'redacted.pdf';
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    character => '%' + character.charCodeAt(0).toString(16).toUpperCase()
  );
  return (
    'attachment; filename="' + fallback + "\"; filename*=UTF-8''" + encoded
  );
}
async function streamArtifact(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: CompanionV2Context,
  artifactId: string
) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw notFound();
  let found;
  try {
    found = await requireArtifactStore(ctx).get(artifactId);
  } catch (error) {
    convertError(error);
  }
  if (!found)
    throw new CompanionHttpError(
      410,
      'artifact_unavailable',
      'The requested artifact is unavailable or expired.',
      true
    );
  const { artifact, file } = found;
  const etag = '"' + artifact.sha256 + '"';
  const headers: Record<string, string | number> = {
    'content-type': 'application/pdf',
    'content-length': artifact.bytes,
    'cache-control': 'private, no-store',
    'content-disposition': artifactDisposition(artifact.fileName),
    etag,
  };
  if (request.headers['if-none-match'] === etag) {
    response.writeHead(304, {
      etag,
      'cache-control': 'private, no-store',
    });
    response.end();
    return;
  }
  response.writeHead(200, headers);
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => response.destroy());
  response.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(response);
}
async function resolveEvidenceFile(
  ctx: CompanionV2Context,
  projectId: string,
  fileId: unknown
) {
  if (typeof fileId !== 'string' || !fileId)
    throw badRequest('A file id is required.');
  requireFileIdFormat(fileId);
  const workspace = await ctx.workspace();
  const discoveryFiles = (await ctx.discovery.list(
    projectId
  )) as unknown as Record<string, unknown>[];
  const item = projectFileInventory(
    workspace.state,
    projectId,
    discoveryFiles
  ).find(row => row.id === fileId);
  if (!item) throw notFound('The requested file was not found in this matter.');
  const discoveryFile = item.discoveryFile;
  if (!discoveryFile || typeof discoveryFile.id !== 'string')
    throw new CompanionHttpError(
      410,
      'original_unavailable',
      'The original exhibit is unavailable at the desktop.',
      true
    );
  return {
    fileId,
    discoveryFileId: discoveryFile.id,
    originalName:
      typeof discoveryFile.name === 'string'
        ? discoveryFile.name
        : typeof item.file.name === 'string'
          ? item.file.name
          : '',
  };
}
function requireEvidenceModeForFile(mode: unknown, originalName: string) {
  const mediaKind = recordingKind(originalName);
  const image = /\.(?:jpe?g|png|webp)$/i.test(originalName);
  if (
    (mode === 'audio' && !mediaKind) ||
    (mode === 'frame' && mediaKind !== 'video') ||
    (mode === 'image' && !image)
  )
    throw new CompanionHttpError(
      422,
      'unprocessable_entity',
      'The selected evidence processing mode does not match this file type. Audio requires an audio or video original, frame requires a video original, and image requires an image original.'
    );
}
function validEvidenceInput(body: Record<string, unknown>) {
  const mode = requiredString(body.mode, 'mode', 40);
  if (!['audio', 'frame', 'image'].includes(mode))
    throw badRequest('mode must be audio, frame, or image.');
  const numberField = (value: unknown, field: string) => {
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw badRequest(`${field} must be a finite number.`);
    return value;
  };
  const input: Record<string, unknown> = { mode };
  if (body.track !== undefined) {
    const track = numberField(body.track, 'track');
    if (!Number.isSafeInteger(track) || track < 0 || track > 1024)
      throw badRequest('track must be an integer from 0 through 1024.');
    input.track = track;
  }
  if (mode === 'image') {
    if (
      body.start !== undefined ||
      body.seconds !== undefined ||
      body.frames !== undefined ||
      body.track !== undefined
    )
      throw badRequest(
        'image evidence processing does not accept start, seconds, frames, or track.'
      );
    return input;
  }
  if (body.frames !== undefined && mode !== 'frame')
    throw badRequest('frames is accepted only for frame evidence processing.');
  const start = body.start === undefined ? 0 : numberField(body.start, 'start');
  if (start < 0 || start > 86400)
    throw badRequest('start must be between 0 and 86400 seconds.');
  input.start = start;
  if (mode === 'frame') {
    if (body.seconds !== undefined)
      throw badRequest('frame evidence processing does not accept seconds.');
    const frames =
      body.frames === undefined ? 1 : numberField(body.frames, 'frames');
    if (!Number.isSafeInteger(frames) || frames < 1 || frames > 15)
      throw badRequest('frames must be an integer from 1 through 15.');
    input.frames = frames;
    return input;
  }
  const seconds =
    body.seconds === undefined ? 20 : numberField(body.seconds, 'seconds');
  if (seconds < 1 || seconds > 60)
    throw badRequest('seconds must be between 1 and 60.');
  input.seconds = seconds;
  return input;
}
function originalAccessError(error: unknown) {
  const state = (error as { state?: unknown }).state;
  return new CompanionHttpError(
    state === 'changed' ? 409 : 410,
    state === 'changed' ? 'original_changed' : 'original_unavailable',
    state === 'changed'
      ? 'The original exhibit changed since import.'
      : 'The original exhibit is unavailable at the desktop.',
    state !== 'changed'
  );
}
function snapshotAfter(revision: number) {
  return { revision, writtenAt: Date.now() };
}
function commandActivityId(input: {
  deviceId: string;
  method: string;
  path: string;
  key: string;
}) {
  return (
    'command:' +
    createHash('sha256')
      .update(
        JSON.stringify([input.deviceId, input.method, input.path, input.key])
      )
      .digest('hex')
  );
}
function activityText(value: unknown, max = 240) {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}
type CompanionActivityEvent = Omit<
  Parameters<CompanionPhoneActivityStore['record']>[0],
  'deviceId' | 'deviceName'
>;
async function recordPhoneActivity(
  ctx: CompanionV2Context,
  event: CompanionActivityEvent
) {
  if (!ctx.activity || !ctx.device) return;
  try {
    await ctx.activity.record({
      ...event,
      deviceId: ctx.device.id,
      deviceName: activityText(ctx.device.name, 120) ?? 'Paired phone',
      id: event.id ?? ctx.activityCommandId ?? randomUUID(),
      occurredAt: Date.now(),
    });
  } catch (error) {
    console.error('Could not record companion phone activity', error);
  }
}
async function recordCommandActivity(
  ctx: CompanionV2Context,
  command: Record<string, unknown> & { type: string },
  result: Record<string, unknown>,
  runId?: string
) {
  if (!ctx.activity || !ctx.device) return;
  try {
    const snapshot = await ctx.workspace();
    const event = companionCommandActivity(
      command,
      result,
      snapshot.state,
      runId
    );
    if (event)
      await recordPhoneActivity(ctx, {
        ...event,
        ...(runId ? { id: 'run:' + runId } : {}),
      });
  } catch (error) {
    console.error('Could not record companion phone activity', error);
  }
}
function threadMetadata(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const row = value as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const key of [
    'id',
    'title',
    'projectId',
    'botId',
    'modelOverride',
    'updatedAt',
  ])
    if (row[key] !== undefined) metadata[key] = row[key];
  return metadata;
}
function projectMetadata(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const row = value as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const key of [
    'id',
    'name',
    'updatedAt',
    'jurisdiction',
    'hearingTitle',
    'hearingDate',
  ])
    if (row[key] !== undefined) metadata[key] = row[key];
  return metadata;
}
async function slimCommandResult(
  ctx: CompanionV2Context,
  commandType: string,
  result: Record<string, unknown>
) {
  const slim = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
  if (slim.project) {
    slim.project = projectMetadata(slim.project);
    const projectId =
      slim.project && typeof slim.project === 'object'
        ? (slim.project as Record<string, unknown>).id
        : undefined;
    if (typeof projectId === 'string')
      slim.project = {
        ...(slim.project as Record<string, unknown>),
        counts: projectCounts((await ctx.workspace()).state, projectId),
      };
  }
  if (
    commandType === 'patch-thread' ||
    commandType === 'delete-thread' ||
    commandType === 'save-thread-prompt'
  )
    slim.thread = threadMetadata(slim.thread);
  if (commandType === 'chat-message' || commandType === 'workflow-run') {
    delete slim.thread;
    for (const key of Object.keys(slim))
      if (
        ![
          'threadId',
          'userMessageId',
          'assistantMessageId',
          'notice',
          'workflowId',
        ].includes(key)
      )
        delete slim[key];
  }
  return slim;
}
async function checkBaseRevision(
  ctx: CompanionV2Context,
  command: Record<string, unknown> & { type: string }
) {
  if (!('baseRevision' in command)) return;
  const revision = (await ctx.workspace()).revision;
  if (
    typeof command.baseRevision !== 'number' ||
    !Number.isInteger(command.baseRevision) ||
    command.baseRevision !== revision
  )
    throw new CompanionHttpError(
      409,
      'conflict',
      'The workspace changed after the phone loaded it. Refresh before retrying.',
      true,
      revision
    );
}
function admissionChecked(command: Record<string, unknown> & { type: string }) {
  return { ...command, revisionCheckedAtAdmission: true };
}
async function executeCommand(
  ctx: CompanionV2Context,
  command: Record<string, unknown> & { type: string },
  beforeExecute?: () => Promise<void>
): Promise<HandlerResult> {
  const { commands } = requireCommandInfrastructure(ctx);
  try {
    await checkBaseRevision(ctx, command);
    await beforeExecute?.();
    const output = await commands.execute(
      beforeExecute ? command : admissionChecked(command)
    );
    const result = await slimCommandResult(ctx, command.type, output.result);
    await recordCommandActivity(ctx, command, result);
    return {
      status: [
        'create-project',
        'create-thread',
        'save-thread-prompt',
        'create-finding',
        'create-statement-pair',
        'attach-finding-authority',
        'create-review',
      ].includes(command.type)
        ? 201
        : 200,
      body: {
        ...result,
        snapshot: snapshotAfter(output.revision),
      },
    };
  } catch (error) {
    convertError(error);
  }
}
async function prepareGeneratedPacket(
  ctx: CompanionV2Context,
  snapshot: CompanionWorkspaceSnapshot,
  projectId: string,
  body: Record<string, unknown>
) {
  const project = findProject(snapshot.state, projectId);
  if (!project) throw notFound('The requested matter was not found.');
  const kind = draftPacketKind(body.kind);
  const findingIds = draftPacketFindingIds(body.findingIds);
  const redactions = draftRedactionText(body.redactions);
  const selected = selectDraftFindings(project, findingIds);
  const originals = draftingOriginals(snapshot.state, projectId);
  const { statementPairs } = draftingProject(project);
  validateDraftPacketSelection(kind, selected, originals, statementPairs);
  const digests = await verifyDraftingDigests(
    ctx.discovery,
    projectId,
    selected,
    originals
  );
  const packet = buildDraftPacket({
    kind,
    projectName: project.name,
    rows: selected,
    originals,
    digests,
    pairs: statementPairs,
    redactions,
  });
  return { kind, selected, redactions, packet };
}
async function prepareMotionPacket(
  ctx: CompanionV2Context,
  snapshot: CompanionWorkspaceSnapshot,
  projectId: string,
  body: Record<string, unknown>
) {
  const project = findProject(snapshot.state, projectId);
  if (!project) throw notFound('The requested matter was not found.');
  const redactions = draftRedactionText(body.redactions);
  const draft =
    draftMotionText(body.text) ??
    (typeof project.motionDraft === 'string' ? project.motionDraft : '');
  const packet = buildMotionPacket({
    projectName: project.name,
    draft,
    redactions,
  });
  const originals = draftingOriginals(snapshot.state, projectId);
  const { findings } = draftingProject(project);
  const digests = await verifyMotionDigests(
    ctx.discovery,
    projectId,
    packet.text,
    findings,
    originals
  );
  const checks = motionDraftChecks(packet.text, findings, originals, digests);
  if (checks.some(check => check.level === 'error'))
    throw new CompanionHttpError(
      422,
      'unprocessable_entity',
      'Motion packet failed citation verification. Run a motion recheck for details.'
    );
  const auditFindingIds =
    body.findingIds === undefined
      ? undefined
      : selectDraftFindings(project, draftPacketFindingIds(body.findingIds));
  const findingIds =
    auditFindingIds?.map(row => row.id) ?? motionEvidenceIds(packet.text);
  return {
    packet,
    findingIds,
    findingCount: findingIds.length,
  };
}
async function prepareMotionRecheck(
  ctx: CompanionV2Context,
  snapshot: CompanionWorkspaceSnapshot,
  projectId: string,
  body: Record<string, unknown>
) {
  const project = findProject(snapshot.state, projectId);
  if (!project) throw notFound('The requested matter was not found.');
  const draft =
    draftMotionText(body.text) ??
    (typeof project.motionDraft === 'string' ? project.motionDraft : '');
  const originals = draftingOriginals(snapshot.state, projectId);
  const { findings } = draftingProject(project);
  const digests = await verifyMotionDigests(
    ctx.discovery,
    projectId,
    draft,
    findings,
    originals
  );
  return motionDraftChecks(draft, findings, originals, digests);
}
function linkedThreadId(command: Record<string, unknown> & { type: string }) {
  if (typeof command.threadId === 'string') return command.threadId;
  const input = command.input;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const threadId = (input as Record<string, unknown>).threadId;
    if (typeof threadId === 'string') return threadId;
  }
  return undefined;
}

function objectField(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function stringField(value: unknown) {
  return typeof value === 'string' && value ? value : undefined;
}
function runCompletionMetadata(
  command: Record<string, unknown> & { type: string },
  threadId: string | undefined,
  snapshot: CompanionWorkspaceSnapshot
): CompanionRunCompletionMetadata {
  const input = objectField(command.input);
  const caseSelection = objectField(input?.caseSelection);
  let projectId =
    stringField(command.projectId) ??
    stringField(input?.projectId) ??
    stringField(caseSelection?.projectId);
  if (!projectId && threadId) {
    const thread = findThread(snapshot.state, threadId);
    projectId = stringField(thread?.projectId);
  }
  return {
    ...(projectId ? { projectId } : {}),
    ...(threadId ? { threadId } : {}),
    ...(stringField(command.workflowId)
      ? { workflowId: stringField(command.workflowId) }
      : {}),
    ...(stringField(command.fileId)
      ? { fileId: stringField(command.fileId) }
      : {}),
  };
}
async function startRun(
  ctx: CompanionV2Context,
  kind: string,
  command: Record<string, unknown> & { type: string },
  extra: Record<string, unknown> = {},
  initialProgress?: { step: string; threadId?: string }
): Promise<HandlerResult> {
  const { commands, runs } = requireCommandInfrastructure(ctx);
  await checkBaseRevision(ctx, command);
  const admitted = admissionChecked(command);
  const threadId = linkedThreadId(command);
  const noticeMetadata = runCompletionMetadata(
    command,
    threadId,
    await ctx.workspace()
  );
  const run = await runs.start(
    kind,
    async context => {
      const executionRevision = (await ctx.workspace()).revision;
      const output = await commands.execute(admitted, {
        signal: context.signal,
        progress: context.progress,
        approval: context.approval,
      });
      if (
        typeof output.revision === 'number' &&
        output.revision > executionRevision
      )
        ctx.noteRunCommitted?.(context.id, output.revision);
      const result = await slimCommandResult(ctx, command.type, output.result);
      return {
        result,
        snapshot: snapshotAfter(output.revision),
      };
    },
    initialProgress,
    async (runId, result) => {
      if (result && typeof result === 'object' && !Array.isArray(result))
        await recordCommandActivity(
          ctx,
          command,
          result as Record<string, unknown>,
          runId
        );
    },
    threadId ? { threadId } : undefined,
    finishedRun => ctx.noteRunFinished?.(finishedRun, noticeMetadata)
  );
  return { status: 202, body: { ...run, ...extra } };
}
function validDecision(value: unknown) {
  if (value !== 'share' && value !== 'keep-local')
    throw badRequest('decision must be share or keep-local.');
  return value;
}
function validCaseSelection(value: unknown) {
  if (value === undefined) return undefined;
  const row = asObject(value, 'caseSelection');
  const projectId = requiredString(
    row.projectId,
    'caseSelection.projectId',
    128
  );
  const fileIds = row.fileIds === undefined ? [] : row.fileIds;
  if (
    !Array.isArray(fileIds) ||
    fileIds.length > 200 ||
    fileIds.some(item => typeof item !== 'string' || !item)
  )
    throw badRequest(
      'caseSelection.fileIds must contain at most 200 file ids.'
    );
  for (const fileId of fileIds) requireFileIdFormat(fileId);
  if (!fileIds.length && row.wholeCase !== true)
    throw badRequest('caseSelection requires fileIds or wholeCase.');
  return {
    projectId,
    fileIds: [...new Set(fileIds as string[])],
    ...(row.wholeCase === true ? { wholeCase: true as const } : {}),
  };
}
function validateModel(value: unknown) {
  if (value === undefined) return undefined;
  const row = asObject(value, 'model');
  const provider = row.provider;
  if (!isProviderId(provider))
    throw badRequest('model.provider must name a configured desktop provider.');
  return {
    provider,
    model: requiredString(row.model, 'model.model', 200),
  };
}
function validateAttachments(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 20)
    throw badRequest('attachments must contain at most 20 file references.');
  return value.map((item, index) => {
    const row = asObject(item, `attachments[${index}]`);
    const size = row.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)
      throw badRequest(
        `attachments[${index}].size must be a non-negative integer.`
      );
    return {
      ...(row.id !== undefined
        ? { id: requiredString(row.id, `attachments[${index}].id`, 128) }
        : {}),
      name: requiredString(row.name, `attachments[${index}].name`, 240),
      size,
    };
  });
}
async function validateConfiguredModel(
  ctx: CompanionV2Context,
  value: unknown
) {
  const selection = validateModel(value);
  if (!selection) throw badRequest('modelOverride must be an object or null.');
  const settings = await ctx.modelSettings?.();
  if (!settings?.ok)
    throw new CompanionHttpError(
      503,
      'provider_unavailable',
      settings?.error || 'Desktop model settings are unavailable.',
      true
    );
  const provider = settings.value.providers[selection.provider];
  if (!(provider?.connected && provider.models.includes(selection.model)))
    throw new CompanionHttpError(
      503,
      'provider_unavailable',
      'That model is not configured on the desktop.',
      true
    );
  return selection;
}
async function revalidateWriteDevice(
  ctx: CompanionV2Context,
  device: CompanionDeviceInfo
) {
  if (!ctx.revalidateDevice) return;
  const fresh = await ctx.revalidateDevice();
  if (!fresh || fresh.id !== device.id)
    throw new CompanionHttpError(
      401,
      'device_revoked',
      'This companion device was revoked at the desktop.'
    );
  if (!hasWrite(fresh))
    throw new CompanionHttpError(
      403,
      'forbidden',
      'This paired device does not have companion write access.'
    );
}

async function importCaptureOriginal(
  ctx: CompanionV2Context,
  projectId: string,
  originalPath: string,
  expectedSha256: string,
  uploadId: string
) {
  const result = await ctx.discovery.importPaths(
    projectId,
    [originalPath],
    expectedSha256,
    false
  );
  for (const file of result.files) ctx.discovery.schedulePdf(file);
  const item = result.production?.items[0];
  const fileId = result.files[0]?.id ?? item?.duplicateOfFileId ?? item?.fileId;
  if (!fileId)
    throw new CompanionHttpError(
      422,
      'unprocessable_entity',
      'The desktop could not import the captured file.'
    );
  let file = (await ctx.discovery.list(projectId)).find(
    row => row.id === fileId
  );
  if (!file)
    throw new CompanionHttpError(
      500,
      'server_error',
      'The desktop import finished but the captured file could not be read back.',
      true
    );
  let retainOriginal = false;
  if (item?.status === 'duplicate' && item.duplicateOfFileId) {
    let originalAvailable = false;
    try {
      const original = await ctx.discovery.openOriginal(
        projectId,
        item.duplicateOfFileId
      );
      await original.handle.close();
      originalAvailable = true;
    } catch {
      originalAvailable = false;
    }
    if (!originalAvailable) {
      const relinked = await ctx.discovery.relinkOriginal(
        projectId,
        item.duplicateOfFileId,
        originalPath,
        expectedSha256
      );
      if (!relinked)
        throw new CompanionHttpError(
          500,
          'server_error',
          'The desktop could not repair the existing exhibit with the verified capture.',
          true
        );
      file = relinked;
      retainOriginal = true;
    }
  }
  const production = result.production
    ? { ...result.production, id: captureProductionId(uploadId) }
    : undefined;
  if (
    production &&
    result.production &&
    file.productionId === result.production.id
  )
    file = { ...file, productionId: production.id };
  const { commands } = requireCommandInfrastructure(ctx);
  const command = {
    type: 'record-capture-import',
    revisionCheckedAtAdmission: true,
    projectId,
    input: {
      file,
      uploadId,
      ...(production ? { production } : {}),
    },
  };
  let output: { revision: number; result: Record<string, unknown> };
  try {
    output = await commands.execute(command);
  } catch (error) {
    convertError(error);
  }
  await recordCommandActivity(ctx, command, output.result);
  const publicFile = output.result.file as typeof file;
  ctx.noteRunFinished?.(
    {
      id: uploadId,
      kind: 'capture.import',
      status: 'succeeded',
      finishedAt: Date.now(),
    },
    { projectId, fileId: publicFile.id }
  );
  return {
    id: publicFile.id,
    projectId: publicFile.projectId,
    name: publicFile.name,
    size: publicFile.size,
    updatedAt: publicFile.updatedAt,
    sourceFormat: publicFile.sourceFormat,
    sourceStatus: publicFile.sourceStatus,
    passageCount: publicFile.passageCount,
    ...(publicFile.sha256 ? { sha256: publicFile.sha256 } : {}),
    duplicate: item?.status === 'duplicate' || result.files.length === 0,
    ...(retainOriginal ? { captureOriginalRetained: true as const } : {}),
  };
}

async function validateFileActionTargets(
  ctx: CompanionV2Context,
  projectId: string,
  action: Record<string, unknown>
) {
  const ids = new Set<string>();
  if (Array.isArray(action.fileIds))
    for (const id of action.fileIds) if (typeof id === 'string') ids.add(id);
  if (typeof action.fileId === 'string') ids.add(action.fileId);
  for (const id of ids) requireFileIdFormat(id);
  if (!ids.size) return;
  const workspace = await ctx.workspace();
  const owned = new Set(
    workspace.state.files
      .filter(file => file.projectId === projectId)
      .map(file => file.id)
  );
  for (const file of await ctx.discovery.list(projectId)) owned.add(file.id);
  for (const id of ids) {
    if (!owned.has(id))
      throw badRequest('File actions may only target files in this matter.');
  }
}

async function handleChangeFeed(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  device: CompanionDeviceInfo,
  ctx: CompanionV2Context
) {
  const rawRevision = url.searchParams.get('sinceRevision');
  if (rawRevision === null || !/^\d+$/.test(rawRevision))
    throw badRequest('sinceRevision must be a nonnegative integer.');
  const sinceRevision = Number(rawRevision);
  if (!Number.isSafeInteger(sinceRevision))
    throw badRequest('sinceRevision must be a nonnegative integer.');
  const rawWait = url.searchParams.get('waitMs');
  if (rawWait !== null && !/^\d+$/.test(rawWait))
    throw badRequest('waitMs must be a nonnegative integer.');
  const parsedWait = rawWait === null ? 25000 : Number(rawWait);
  if (!Number.isSafeInteger(parsedWait))
    throw badRequest('waitMs must be a nonnegative integer.');
  const waitMs = Math.min(parsedWait, 25000);
  const rawRunSequence = url.searchParams.get('sinceRunSequence');
  if (
    rawRunSequence !== null &&
    (!/^\d+$/.test(rawRunSequence) ||
      !Number.isSafeInteger(Number(rawRunSequence)))
  )
    throw badRequest('sinceRunSequence must be a nonnegative integer.');
  const sinceRunSequence =
    rawRunSequence === null ? undefined : Number(rawRunSequence);
  const deadline = Date.now() + waitMs;
  let snapshot: CompanionWorkspaceSnapshot | undefined;
  for (;;) {
    if (request.destroyed || response.writableEnded) return;
    if (ctx.revalidateDevice) {
      const fresh = await ctx.revalidateDevice();
      if (!fresh || fresh.id !== device.id)
        throw new CompanionHttpError(
          401,
          'device_revoked',
          'This companion device was revoked at the desktop.'
        );
    }
    snapshot ??= await ctx.workspace();
    ctx.observeWorkspace?.(snapshot);
    const feed = ctx.changesSince?.(
      sinceRevision,
      snapshot.revision,
      sinceRunSequence
    ) ?? {
      changes: [],
      truncated: true,
      completedRuns: [],
      runSequence: 0,
      runsTruncated: sinceRunSequence !== undefined,
    };
    const completedRuns = feed.completedRuns ?? [];
    const runSequence = feed.runSequence ?? 0;
    const runsTruncated = feed.runsTruncated === true;
    const hasRunNotices =
      sinceRunSequence !== undefined &&
      (completedRuns.length > 0 || runsTruncated);
    if (
      snapshot.revision !== sinceRevision ||
      sinceRevision > snapshot.revision ||
      hasRunNotices
    ) {
      writeJson(response, 200, {
        revision: snapshot.revision,
        changes: feed.changes,
        truncated: feed.truncated,
        timedOut: false,
        runSequence,
        completedRuns,
        runsTruncated,
        snapshot: snapshotInfo(snapshot),
      });
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      writeJson(response, 200, {
        revision: snapshot.revision,
        changes: [],
        truncated: feed.truncated,
        timedOut: true,
        runSequence,
        completedRuns: [],
        runsTruncated,
        snapshot: snapshotInfo(snapshot),
      });
      return;
    }
    if (ctx.waitForWorkspaceChange) {
      const changed = await ctx.waitForWorkspaceChange(
        Math.min(250, remaining)
      );
      if (changed) snapshot = undefined;
    } else {
      await delay(Math.min(250, remaining));
      snapshot = undefined;
    }
  }
}

export async function handleCompanionV2(
  request: IncomingMessage,
  response: ServerResponse,
  parts: string[],
  url: URL,
  device: CompanionDeviceInfo,
  v2Context: CompanionV2Context
): Promise<boolean> {
  if (parts[0] !== 'v2') return false;
  let ctx = { ...v2Context, device };
  if (ctx.commands && ctx.revalidateDevice) {
    const commands = ctx.commands;
    const revalidate = ctx.revalidateDevice;
    ctx = {
      ...ctx,
      commands: {
        async execute(command, context) {
          const fresh = await revalidate();
          if (!fresh || fresh.id !== device.id)
            throw new CompanionCommandError(
              401,
              'device_revoked',
              'This companion device was revoked at the desktop.'
            );
          if (!hasWrite(fresh))
            throw new CompanionCommandError(
              403,
              'forbidden',
              'This paired device does not have companion write access.'
            );
          return commands.execute(command, context);
        },
      },
    };
  }
  const method = request.method ?? 'GET';
  const path = url.pathname;

  if (parts.length === 2 && parts[1] === 'changes' && method === 'GET') {
    await handleChangeFeed(request, response, url, device, ctx);
    return true;
  }
  if (parts.length === 2 && parts[1] === 'capabilities' && method === 'GET') {
    const snapshot = await ctx.workspace();
    writeJson(response, 200, capabilitiesBody(device, snapshot));
    return true;
  }
  if (parts.length === 2 && parts[1] === 'presentation' && method === 'GET') {
    const snapshot = await ctx.workspace();
    const presentation = ctx.presentation?.() ?? ({ state: 'closed' } as const);
    const body: Record<string, unknown> = { ...presentation };
    if (presentation.state === 'open') {
      const project = findProject(snapshot.state, presentation.projectId);
      const exhibits =
        project && Array.isArray(project.hearingExhibits)
          ? project.hearingExhibits
          : [];
      const exhibit = exhibits.find(
        row =>
          row &&
          typeof row === 'object' &&
          (row as { fileId?: unknown }).fileId === presentation.fileId &&
          (row as { locator?: unknown }).locator === presentation.locator
      ) as { id?: unknown } | undefined;
      if (typeof exhibit?.id === 'string') body.exhibitId = exhibit.id;
    }
    body.snapshot = snapshotInfo(snapshot);
    writeJson(response, 200, body);
    return true;
  }
  if (parts.length === 2 && parts[1] === 'audit-events' && method === 'GET') {
    const snapshot = await ctx.workspace();
    const rawEvents = Array.isArray(snapshot.state.auditLog)
      ? snapshot.state.auditLog
      : [];
    const events = publicAuditEvents(snapshot.state.auditLog);
    const projectId = url.searchParams.get('projectId') ?? undefined;
    if (
      projectId !== undefined &&
      (!projectId ||
        projectId.length > 128 ||
        !findProject(snapshot.state, projectId))
    )
      throw notFound('The requested matter was not found.');
    const action = url.searchParams.get('action') ?? undefined;
    if (action !== undefined && (!action || Array.from(action).length > 80))
      throw badRequest('action must be 1 through 80 characters.');
    const limitValue = url.searchParams.get('limit');
    const offsetValue = url.searchParams.get('offset');
    const limit = limitValue === null ? 50 : Number(limitValue);
    const offset = offsetValue === null ? 0 : Number(offsetValue);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw badRequest('limit must be an integer from 1 through 100.');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000)
      throw badRequest('offset must be an integer from 0 through 1000.');
    const filtered = events.filter(
      event =>
        (!projectId || event.projectId === projectId) &&
        (!action || event.action === action)
    );
    const newestFirst = [...filtered].reverse();
    writeJson(response, 200, {
      items: newestFirst.slice(offset, offset + limit),
      total: filtered.length,
      offset,
      limit,
      hasMore: offset + limit < filtered.length,
      chainValid:
        rawEvents.length === events.length && verifyAuditEventChain(events),
      snapshot: snapshotInfo(snapshot),
    });
    return true;
  }
  if (parts.length === 2 && parts[1] === 'models' && method === 'GET') {
    const snapshot = await ctx.workspace();
    const empty: ModelSettings = {
      providers: Object.fromEntries(
        PROVIDER_IDS.map(id => [
          id,
          { connected: false, models: [] as string[] },
        ])
      ) as unknown as ModelSettings['providers'],
      defaultModel: null,
      botModel: null,
    };
    const settings = ctx.modelSettings
      ? await ctx.modelSettings().catch(() => undefined)
      : { ok: true as const, value: empty };
    if (!settings?.ok)
      throw new CompanionHttpError(
        503,
        'provider_unavailable',
        settings?.error || 'Desktop model settings are unavailable.',
        true
      );
    writeJson(response, 200, {
      ...settings.value,
      snapshot: snapshotInfo(snapshot),
    });
    return true;
  }
  if (
    parts.length === 3 &&
    parts[1] === 'research' &&
    parts[2] === 'providers' &&
    method === 'GET'
  ) {
    const snapshot = await ctx.workspace();
    writeJson(response, 200, {
      items: [
        {
          id: 'courtlistener',
          name: 'CourtListener',
          kind: 'public-opinions',
          available: true,
          note: 'Public opinion research through the desktop.',
        },
        {
          id: 'westlaw-saved',
          name: 'Westlaw saved material',
          kind: 'saved-research',
          available: true,
          note: 'Searches material already saved in the workspace; no publisher session is used.',
        },
        {
          id: 'westlaw',
          name: 'Westlaw',
          kind: 'publisher',
          available: false,
          note: 'Publisher automation and cookies remain on the desktop.',
        },
        {
          id: 'lexis',
          name: 'Lexis',
          kind: 'publisher',
          available: false,
          note: 'Publisher automation and cookies remain on the desktop.',
        },
      ],
      snapshot: snapshotInfo(snapshot),
    });
    return true;
  }
  if (
    parts.length === 4 &&
    parts[1] === 'projects' &&
    parts[3] === 'redacted-pdfs' &&
    method === 'GET'
  ) {
    const snapshot = await ctx.workspace();
    if (!findProject(snapshot.state, parts[2]))
      throw notFound('The requested matter was not found.');
    const derivatives = await ctx.discovery.listRedactedDerivatives(parts[2]);
    writeJson(response, 200, {
      items: derivatives.map(derivative => ({
        id: derivative.id,
        sourceFileId: derivative.sourceFileId,
        fileName: derivative.fileName,
        sha256: derivative.sha256,
        bytes: derivative.bytes,
        originalSha256: derivative.originalSha256,
        includedPages: derivative.includedPages,
        createdAt: derivative.createdAt,
      })),
      snapshot: snapshotInfo(snapshot),
    });
    return true;
  }
  if (
    parts.length === 6 &&
    parts[1] === 'projects' &&
    parts[3] === 'files' &&
    parts[5] === 'recording-tracks' &&
    method === 'GET'
  ) {
    const snapshot = await ctx.workspace();
    if (!findProject(snapshot.state, parts[2]))
      throw notFound('The requested matter was not found.');
    const evidenceFile = await resolveEvidenceFile(ctx, parts[2], parts[4]);
    if (!recordingKind(evidenceFile.originalName))
      throw new CompanionHttpError(
        422,
        'unprocessable_entity',
        'Recording tracks are available only for audio or video originals.'
      );
    let original;
    try {
      original = await ctx.discovery.openOriginal(
        parts[2],
        evidenceFile.discoveryFileId,
        true,
        true
      );
    } catch (error) {
      throw originalAccessError(error);
    }
    try {
      try {
        await original.checkLink();
      } catch (error) {
        throw originalAccessError(error);
      }
      const plan = await probeRecording(
        original.path,
        AbortSignal.timeout(10000)
      ).catch(() => {
        throw new CompanionHttpError(
          422,
          'unprocessable_entity',
          'The recording tracks could not be read from this original.'
        );
      });
      writeJson(response, 200, {
        projectId: parts[2],
        fileId: evidenceFile.fileId,
        duration: plan.duration,
        tracks: plan.tracks.map(track => ({
          index: track.index,
          kind: track.kind,
          start: track.start,
          end: track.end,
          ...(track.channels !== undefined ? { channels: track.channels } : {}),
          ...(track.codec ? { codec: track.codec } : {}),
          ...(track.language ? { language: track.language } : {}),
          ...(track.channelLayout
            ? { channelLayout: track.channelLayout }
            : {}),
        })),
        snapshot: snapshotInfo(snapshot),
      });
    } finally {
      await original.handle.close().catch(() => {});
    }
    return true;
  }
  if (
    parts.length === 5 &&
    parts[1] === 'projects' &&
    parts[3] === 'capture-uploads' &&
    method === 'GET'
  ) {
    const snapshot = await ctx.workspace();
    if (!findProject(snapshot.state, parts[2]))
      throw notFound('The requested matter was not found.');
    const upload = await requireCaptureUploadStore(ctx).get(
      device.id,
      parts[2],
      parts[4]
    );
    writeJson(response, 200, {
      upload,
      snapshot: snapshotInfo(snapshot),
    });
    return true;
  }
  if (
    parts.length === 7 &&
    parts[1] === 'projects' &&
    parts[3] === 'capture-uploads' &&
    parts[5] === 'chunks' &&
    method === 'PUT'
  ) {
    requireWrite(device);
    const infrastructure = requireCommandInfrastructure(ctx);
    const raw = await readBinaryBody(request, CAPTURE_CHUNK_BYTES);
    await withIdempotency(
      infrastructure.idempotency,
      {
        device,
        method,
        path,
        key: request.headers['idempotency-key'],
        raw,
      },
      async () => {
        const snapshot = await ctx.workspace();
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const chunkIndex = /^\d{1,4}$/.test(parts[6]) ? Number(parts[6]) : -1;
        await revalidateWriteDevice(ctx, device);
        const result = await requireCaptureUploadStore(ctx).writeChunk(
          device.id,
          parts[2],
          parts[4],
          chunkIndex,
          raw
        );
        return {
          status: 200,
          body: {
            upload: result.upload,
            snapshot: snapshotInfo(snapshot),
          },
        };
      },
      response
    );
    return true;
  }
  if (parts.length === 3 && parts[1] === 'artifacts' && method !== 'POST') {
    await streamArtifact(request, response, ctx, parts[2]);
    return true;
  }
  if (parts.length === 3 && parts[1] === 'runs' && method === 'GET') {
    const { runs } = requireCommandInfrastructure(ctx);
    const run = await runs.poll(parts[2]);
    if (!run)
      throw new CompanionHttpError(
        410,
        'run_unavailable',
        'The requested companion run is unavailable or expired.'
      );
    writeJson(response, 200, run);
    return true;
  }
  if (
    parts.length === 4 &&
    parts[1] === 'runs' &&
    parts[3] === 'cancel' &&
    method === 'POST'
  ) {
    requireWrite(device);
    const { runs } = requireCommandInfrastructure(ctx);
    const run = await runs.cancel(parts[2]);
    if (!run)
      throw new CompanionHttpError(
        410,
        'run_unavailable',
        'The requested companion run is unavailable or expired.'
      );
    writeJson(response, 200, run);
    return true;
  }

  const isWrite =
    (parts.length === 2 && parts[1] === 'quick-actions' && method === 'PUT') ||
    (parts.length === 2 && parts[1] === 'projects' && method === 'POST') ||
    (parts.length === 3 && parts[1] === 'projects' && method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'threads' &&
      method === 'POST') ||
    (parts.length === 2 && parts[1] === 'threads' && method === 'POST') ||
    (parts.length === 3 && parts[1] === 'threads' && method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'threads' &&
      parts[3] === 'delete' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'threads' &&
      parts[3] === 'saved-prompts' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'threads' &&
      parts[3] === 'messages' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'file-actions' &&
      method === 'POST') ||
    (parts.length === 3 &&
      parts[1] === 'research' &&
      parts[2] === 'runs' &&
      method === 'POST') ||
    (parts.length === 3 && parts[1] === 'reviews' && method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'reviews' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'findings' &&
      method === 'POST') ||
    (parts.length === 5 &&
      parts[1] === 'projects' &&
      parts[3] === 'findings' &&
      method === 'PATCH') ||
    (parts.length === 6 &&
      parts[1] === 'projects' &&
      parts[3] === 'findings' &&
      parts[5] === 'authorities' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'statement-pairs' &&
      method === 'POST') ||
    (parts.length === 5 &&
      parts[1] === 'projects' &&
      parts[3] === 'statement-pairs' &&
      method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'draft' &&
      method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      ['packet-previews', 'packet-exports', 'motion-rechecks'].includes(
        parts[3]
      ) &&
      method === 'POST') ||
    (parts.length === 5 &&
      parts[1] === 'projects' &&
      parts[3] === 'plea-offers' &&
      method === 'PATCH') ||
    (parts.length === 6 &&
      parts[1] === 'projects' &&
      parts[3] === 'files' &&
      parts[5] === 'evidence-runs' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'redacted-pdf-artifacts' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'capture-uploads' &&
      method === 'POST') ||
    (parts.length === 6 &&
      parts[1] === 'projects' &&
      parts[3] === 'capture-uploads' &&
      parts[5] === 'complete' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'binder-actions' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'workflows' &&
      parts[3] === 'runs' &&
      method === 'POST') ||
    (parts.length === 4 &&
      parts[1] === 'runs' &&
      parts[3] === 'decision' &&
      method === 'POST') ||
    (parts.length === 2 && parts[1] === 'bots' && method === 'POST') ||
    (parts.length === 2 && parts[1] === 'workflows' && method === 'POST') ||
    (parts.length === 3 && parts[1] === 'workflows' && method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'workflows' &&
      parts[3] === 'delete' &&
      method === 'POST') ||
    (parts.length === 3 && parts[1] === 'bots' && method === 'PATCH') ||
    (parts.length === 4 &&
      parts[1] === 'bots' &&
      parts[3] === 'delete' &&
      method === 'POST');
  if (!isWrite) throw notFound();
  requireWrite(device);
  const infrastructure = requireCommandInfrastructure(ctx);
  const { value: body, raw } = await readJsonBody(request);

  await withIdempotency(
    infrastructure.idempotency,
    {
      device,
      method,
      path,
      key: request.headers['idempotency-key'],
      raw,
    },
    async () => {
      ctx = {
        ...ctx,
        activityCommandId: commandActivityId({
          deviceId: device.id,
          method,
          path,
          key: request.headers['idempotency-key'] as string,
        }),
      };
      const snapshot = await ctx.workspace();
      if (parts.length === 2 && parts[1] === 'projects') {
        return executeCommand(ctx, {
          type: 'create-project',
          baseRevision: body.baseRevision,
          input: {
            name: requiredString(body.name, 'name', 240),
            ...(optionalString(body.jurisdiction, 'jurisdiction', 240) !==
            undefined
              ? {
                  jurisdiction: optionalString(
                    body.jurisdiction,
                    'jurisdiction',
                    240
                  ),
                }
              : {}),
            ...(optionalString(body.hearingTitle, 'hearingTitle', 240) !==
            undefined
              ? {
                  hearingTitle: optionalString(
                    body.hearingTitle,
                    'hearingTitle',
                    240
                  ),
                }
              : {}),
            ...(optionalString(body.hearingDate, 'hearingDate', 40) !==
            undefined
              ? {
                  hearingDate: optionalString(
                    body.hearingDate,
                    'hearingDate',
                    40
                  ),
                }
              : {}),
          },
        });
      }
      if (
        parts.length === 2 &&
        parts[1] === 'quick-actions' &&
        method === 'PUT'
      ) {
        if (!Array.isArray(body.names))
          throw badRequest('names must contain at most 100 saved prompts.');
        return executeCommand(ctx, {
          type: 'update-quick-actions',
          baseRevision: body.baseRevision,
          input: { names: body.names },
        });
      }
      if (parts.length === 2 && parts[1] === 'bots' && method === 'POST') {
        const created = await executeCommand(ctx, {
          type: 'upsert-bot',
          baseRevision: body.baseRevision,
          input: body,
        });
        return { ...created, status: 201 };
      }
      if (parts.length === 3 && parts[1] === 'bots' && method === 'PATCH') {
        return executeCommand(ctx, {
          type: 'upsert-bot',
          baseRevision: body.baseRevision,
          botId: parts[2],
          input: body,
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'bots' &&
        parts[3] === 'delete' &&
        method === 'POST'
      ) {
        return executeCommand(ctx, {
          type: 'delete-bot',
          baseRevision: body.baseRevision,
          botId: parts[2],
          input: {},
        });
      }
      if (parts.length === 2 && parts[1] === 'workflows' && method === 'POST') {
        const created = await executeCommand(ctx, {
          type: 'upsert-workflow',
          baseRevision: body.baseRevision,
          input: body,
        });
        return { ...created, status: 201 };
      }
      if (
        parts.length === 3 &&
        parts[1] === 'workflows' &&
        method === 'PATCH'
      ) {
        return executeCommand(ctx, {
          type: 'upsert-workflow',
          baseRevision: body.baseRevision,
          workflowId: parts[2],
          input: body,
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'workflows' &&
        parts[3] === 'delete' &&
        method === 'POST'
      ) {
        return executeCommand(ctx, {
          type: 'delete-workflow',
          baseRevision: body.baseRevision,
          workflowId: parts[2],
          input: {},
        });
      }
      if (parts.length === 3 && parts[1] === 'projects' && method === 'PATCH') {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        return executeCommand(ctx, {
          type: 'update-project',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input: {
            ...(body.name !== undefined
              ? { name: requiredString(body.name, 'name', 240) }
              : {}),
            ...(body.jurisdiction !== undefined
              ? {
                  jurisdiction: optionalString(
                    body.jurisdiction,
                    'jurisdiction',
                    240
                  ),
                }
              : {}),
            ...(body.hearingTitle !== undefined
              ? {
                  hearingTitle: optionalString(
                    body.hearingTitle,
                    'hearingTitle',
                    240
                  ),
                }
              : {}),
            ...(body.hearingDate !== undefined
              ? {
                  hearingDate: optionalString(
                    body.hearingDate,
                    'hearingDate',
                    40
                  ),
                }
              : {}),
          },
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'threads'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        return executeCommand(ctx, {
          type: 'create-thread',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input: {
            ...(body.title !== undefined
              ? { title: optionalString(body.title, 'title', 240) }
              : {}),
            ...(body.botId !== undefined
              ? { botId: optionalString(body.botId, 'botId', 128) }
              : {}),
            ...(body.draft !== undefined
              ? { draft: optionalString(body.draft, 'draft', 20000) }
              : {}),
            ...(validateAttachments(body.attachments)
              ? { attachments: validateAttachments(body.attachments) }
              : {}),
            ...(body.modelOverride !== undefined && body.modelOverride !== null
              ? {
                  modelOverride: await validateConfiguredModel(
                    ctx,
                    body.modelOverride
                  ),
                }
              : {}),
          },
        });
      }
      if (parts.length === 2 && parts[1] === 'threads' && method === 'POST') {
        return executeCommand(ctx, {
          type: 'create-thread',
          baseRevision: body.baseRevision,
          input: {
            ...(body.title !== undefined
              ? { title: optionalString(body.title, 'title', 240) }
              : {}),
            ...(body.botId !== undefined
              ? { botId: optionalString(body.botId, 'botId', 128) }
              : {}),
            ...(body.draft !== undefined
              ? { draft: optionalString(body.draft, 'draft', 20000) }
              : {}),
            ...(validateAttachments(body.attachments)
              ? { attachments: validateAttachments(body.attachments) }
              : {}),
            ...(body.modelOverride !== undefined && body.modelOverride !== null
              ? {
                  modelOverride: await validateConfiguredModel(
                    ctx,
                    body.modelOverride
                  ),
                }
              : {}),
          },
        });
      }
      if (parts.length === 3 && parts[1] === 'threads' && method === 'PATCH') {
        const thread = findThread(snapshot.state, parts[2]);
        if (!thread)
          throw notFound('The requested conversation was not found.');
        const hasModelOverride = Object.prototype.hasOwnProperty.call(
          body,
          'modelOverride'
        );
        const hasProjectId = Object.prototype.hasOwnProperty.call(
          body,
          'projectId'
        );
        const hasBotId = Object.prototype.hasOwnProperty.call(body, 'botId');
        const hasAttachments = Object.prototype.hasOwnProperty.call(
          body,
          'attachments'
        );
        if (
          body.title === undefined &&
          body.draft === undefined &&
          !hasAttachments &&
          !hasModelOverride &&
          !hasProjectId &&
          !hasBotId
        )
          throw badRequest(
            'At least one of title, draft, attachments, projectId, botId or modelOverride is required.'
          );
        if (
          hasProjectId &&
          body.projectId !== null &&
          !findProject(
            snapshot.state,
            requiredString(body.projectId, 'projectId', 128)
          )
        )
          throw notFound('The requested matter was not found.');
        if (
          hasBotId &&
          body.botId !== null &&
          !snapshot.state.bots.some(
            bot => bot.id === requiredString(body.botId, 'botId', 128)
          )
        )
          throw notFound('The requested bot was not found.');
        return executeCommand(ctx, {
          type: 'patch-thread',
          baseRevision: body.baseRevision,
          threadId: thread.id,
          input: {
            ...(body.title !== undefined
              ? { title: requiredString(body.title, 'title', 240) }
              : {}),
            ...(body.draft !== undefined
              ? { draft: optionalString(body.draft, 'draft', 20000) }
              : {}),
            ...(hasAttachments
              ? { attachments: validateAttachments(body.attachments) ?? [] }
              : {}),
            ...(hasProjectId
              ? {
                  projectId:
                    body.projectId === null
                      ? null
                      : requiredString(body.projectId, 'projectId', 128),
                }
              : {}),
            ...(hasBotId
              ? {
                  botId:
                    body.botId === null
                      ? null
                      : requiredString(body.botId, 'botId', 128),
                }
              : {}),
            ...(hasModelOverride
              ? {
                  modelOverride:
                    body.modelOverride === null
                      ? null
                      : await validateConfiguredModel(ctx, body.modelOverride),
                }
              : {}),
          },
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'threads' &&
        parts[3] === 'saved-prompts'
      ) {
        const thread = findThread(snapshot.state, parts[2]);
        if (!thread)
          throw notFound('The requested conversation was not found.');
        return executeCommand(ctx, {
          type: 'save-thread-prompt',
          baseRevision: body.baseRevision,
          threadId: thread.id,
          input: {},
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'threads' &&
        parts[3] === 'delete'
      ) {
        const thread = findThread(snapshot.state, parts[2]);
        if (!thread)
          throw notFound('The requested conversation was not found.');
        return executeCommand(
          ctx,
          {
            type: 'delete-thread',
            baseRevision: body.baseRevision,
            threadId: thread.id,
            input: {
              ...(typeof thread.title === 'string'
                ? { title: thread.title }
                : {}),
              ...(typeof thread.projectId === 'string'
                ? { projectId: thread.projectId }
                : {}),
            },
          },
          async () => {
            await requireCommandInfrastructure(ctx).runs.cancelForThread(
              thread.id
            );
          }
        );
      }
      if (
        parts.length === 4 &&
        parts[1] === 'threads' &&
        parts[3] === 'messages'
      ) {
        const thread = findThread(snapshot.state, parts[2]);
        if (!thread)
          throw notFound('The requested conversation was not found.');
        const text = requiredString(body.text, 'text', 20000);
        const model =
          body.model === undefined
            ? undefined
            : await validateConfiguredModel(ctx, body.model);
        return startRun(
          ctx,
          'chat.message',
          {
            type: 'chat-message',
            baseRevision: body.baseRevision,
            threadId: thread.id,
            input: {
              text,
              ...(model ? { model } : {}),
              ...(validCaseSelection(body.caseSelection)
                ? { caseSelection: validCaseSelection(body.caseSelection) }
                : {}),
              ...(body.includeProjectDraft === true
                ? { includeProjectDraft: true }
                : {}),
              ...(body.omitHistory === true ? { omitHistory: true } : {}),
            },
          },
          { threadId: thread.id, snapshot: snapshotInfo(snapshot) }
        );
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'file-actions'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const action = asObject(body.action, 'action');
        await validateFileActionTargets(ctx, parts[2], action);
        return executeCommand(ctx, {
          type: 'file-action',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          action,
        });
      }
      if (
        parts.length === 3 &&
        parts[1] === 'research' &&
        parts[2] === 'runs'
      ) {
        const provider = requiredString(body.provider, 'provider', 80);
        if (['westlaw', 'lexis'].includes(provider))
          throw new CompanionHttpError(
            400,
            'provider_unavailable',
            'That research provider is not available to the companion.'
          );
        if (!['courtlistener', 'westlaw-saved'].includes(provider))
          throw badRequest(
            'provider must name an available research provider.'
          );
        const query = requiredString(body.query, 'query', 4000);
        const limit = body.limit === undefined ? 10 : Number(body.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25)
          throw badRequest('limit must be an integer from 1 through 25.');
        return startRun(ctx, 'research', {
          type: 'research-run',
          input: {
            provider,
            query,
            limit,
            ...(optionalString(body.projectId, 'projectId', 128)
              ? { projectId: optionalString(body.projectId, 'projectId', 128) }
              : {}),
          },
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'reviews' &&
        method === 'POST'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const input = { ...body };
        delete input.baseRevision;
        if (input.rows !== undefined) {
          if (
            !Array.isArray(input.rows) ||
            input.rows.some(row => typeof row !== 'string')
          )
            throw badRequest('rows must be file ids.');
          for (const row of input.rows) requireFileIdFormat(row);
        }
        // Rows are validated and name-enriched inside beforeExecute, which runs
        // after the admission revision check: a desktop-side removal surfaces as
        // a revision conflict telling the phone to refresh, not a bare 400.
        // Existence uses the merged file inventory because workspace records
        // alone do not cover discovery-only exhibits, and the synchronous
        // command path cannot reach discovery.
        const enrichRows = async () => {
          if (!Array.isArray(input.rows)) return;
          const workspace = await ctx.workspace();
          const discoveryFiles = (await ctx.discovery.list(
            parts[2]
          )) as unknown as Record<string, unknown>[];
          const inventory = projectFileInventory(
            workspace.state,
            parts[2],
            discoveryFiles
          );
          input.rows = (input.rows as string[]).map(fileId => {
            const item = inventory.find(row => row.id === fileId);
            if (!item)
              throw badRequest('Every row must be a file in this matter.');
            const name =
              typeof item.file.name === 'string' ? item.file.name : fileId;
            return { fileId, name };
          });
        };
        return executeCommand(
          ctx,
          {
            type: 'create-review',
            baseRevision: body.baseRevision,
            projectId: parts[2],
            input,
          },
          enrichRows
        );
      }
      if (parts.length === 3 && parts[1] === 'reviews') {
        if (!findReview(snapshot.state, parts[2]))
          throw notFound('The requested review was not found.');
        if (!Array.isArray(body.operations))
          throw badRequest('operations must be an array.');
        for (const operation of body.operations)
          if (
            operation &&
            typeof operation === 'object' &&
            !Array.isArray(operation)
          )
            requireFileIdFormat((operation as Record<string, unknown>).fileId);
        return executeCommand(ctx, {
          type: 'patch-review',
          baseRevision: body.baseRevision,
          reviewId: parts[2],
          operations: body.operations,
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'findings' &&
        method === 'POST'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const input = { ...body };
        delete input.baseRevision;
        requireFileIdFormat(input.fileId);
        requireFileIdFormat(input.secondFileId);
        return executeCommand(ctx, {
          type: 'create-finding',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input,
        });
      }
      if (
        parts.length === 6 &&
        parts[1] === 'projects' &&
        parts[3] === 'findings' &&
        parts[5] === 'authorities' &&
        method === 'POST'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const findings = Array.isArray(project.findings)
          ? project.findings
          : [];
        if (
          !findings.some(
            row =>
              row &&
              typeof row === 'object' &&
              (row as { id?: unknown }).id === parts[4]
          )
        )
          throw notFound('The requested finding was not found.');
        const input = { ...body };
        delete input.baseRevision;
        return executeCommand(ctx, {
          type: 'attach-finding-authority',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          findingId: parts[4],
          input,
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'statement-pairs' &&
        method === 'POST'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const input = { ...body };
        delete input.baseRevision;
        return executeCommand(ctx, {
          type: 'create-statement-pair',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input,
        });
      }
      if (
        parts.length === 5 &&
        parts[1] === 'projects' &&
        parts[3] === 'statement-pairs' &&
        method === 'PATCH'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const pairs = Array.isArray(project.statementPairs)
          ? project.statementPairs
          : [];
        if (
          !pairs.some(
            row =>
              row &&
              typeof row === 'object' &&
              (row as { id?: unknown }).id === parts[4]
          )
        )
          throw notFound('The requested statement comparison was not found.');
        const input = { ...body };
        delete input.baseRevision;
        return executeCommand(ctx, {
          type: 'review-statement-pair',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          pairId: parts[4],
          input,
        });
      }
      if (
        parts.length === 5 &&
        parts[1] === 'projects' &&
        parts[3] === 'findings'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const findings = Array.isArray(project.findings)
          ? project.findings
          : [];
        if (
          !findings.some(
            row =>
              row &&
              typeof row === 'object' &&
              (row as { id?: unknown }).id === parts[4]
          )
        )
          throw notFound('The requested finding was not found.');
        const patch = { ...body };
        delete patch.baseRevision;
        requireFileIdFormat(patch.fileId);
        requireFileIdFormat(patch.secondFileId);
        return executeCommand(ctx, {
          type: 'patch-finding',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          findingId: parts[4],
          patch,
        });
      }
      if (
        parts.length === 5 &&
        parts[1] === 'projects' &&
        parts[3] === 'plea-offers'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const offers = Array.isArray(project.pleaOffers)
          ? project.pleaOffers
          : [];
        if (
          !offers.some(
            row =>
              row &&
              typeof row === 'object' &&
              (row as { id?: unknown }).id === parts[4]
          )
        )
          throw notFound('The requested plea offer was not found.');
        const instruction = requiredString(body.instruction, 'instruction', 40);
        if (!['undecided', 'accept', 'reject'].includes(instruction))
          throw badRequest('instruction must be undecided, accept, or reject.');
        return executeCommand(ctx, {
          type: 'plea-offer-decision',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          offerId: parts[4],
          input: {
            instruction,
            ...(body.note !== undefined
              ? { note: optionalString(body.note, 'note', 2000) }
              : {}),
            decidedBy: device.name,
          },
        });
      }
      if (
        parts.length === 6 &&
        parts[1] === 'projects' &&
        parts[3] === 'files' &&
        parts[5] === 'evidence-runs'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const evidenceFile = await resolveEvidenceFile(ctx, parts[2], parts[4]);
        const input = validEvidenceInput(body);
        requireEvidenceModeForFile(input.mode, evidenceFile.originalName);
        return startRun(
          ctx,
          'evidence.process',
          {
            type: 'evidence-process',
            baseRevision: body.baseRevision,
            projectId: parts[2],
            fileId: evidenceFile.fileId,
            discoveryFileId: evidenceFile.discoveryFileId,
            input,
          },
          {
            projectId: parts[2],
            fileId: evidenceFile.fileId,
            snapshot: snapshotInfo(snapshot),
          },
          { step: 'queued' }
        );
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'capture-uploads'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        await checkBaseRevision(ctx, {
          type: 'capture-upload-create',
          baseRevision: body.baseRevision,
        });
        const metadata = validateCaptureUploadMetadata(body);
        await revalidateWriteDevice(ctx, device);
        const created = await requireCaptureUploadStore(ctx).create({
          ...metadata,
          deviceId: device.id,
          projectId: parts[2],
        });
        return {
          status: created.reused ? 200 : 201,
          body: {
            upload: created.upload,
            snapshot: snapshotAfter(snapshot.revision),
          },
        };
      }
      if (
        parts.length === 6 &&
        parts[1] === 'projects' &&
        parts[3] === 'capture-uploads' &&
        parts[5] === 'complete'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const captureUploads = requireCaptureUploadStore(ctx);
        const existingUpload = await captureUploads.get(
          device.id,
          parts[2],
          parts[4]
        );
        if (existingUpload.status !== 'completed')
          await checkBaseRevision(ctx, {
            type: 'capture-upload-complete',
            baseRevision: body.baseRevision,
          });
        await revalidateWriteDevice(ctx, device);
        const completed = await captureUploads.complete(
          device.id,
          parts[2],
          parts[4],
          async (originalPath, upload) => {
            await revalidateWriteDevice(ctx, device);
            return importCaptureOriginal(
              ctx,
              parts[2],
              originalPath,
              upload.sha256,
              upload.id
            );
          }
        );
        const completionRevision = (await ctx.workspace()).revision;
        return {
          status: completed.alreadyCompleted ? 200 : 201,
          body: {
            upload: completed.upload,
            file: completed.file,
            snapshot: snapshotAfter(completionRevision),
          },
        };
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'redacted-pdf-artifacts'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        const derivativeId = requiredString(
          body.derivativeId,
          'derivativeId',
          128
        );
        await checkBaseRevision(ctx, {
          type: 'redacted-pdf-artifact',
          baseRevision: body.baseRevision,
        });
        let artifact;
        try {
          artifact = await requireArtifactStore(ctx).createReviewedRedactedPdf(
            ctx.discovery,
            parts[2],
            derivativeId
          );
        } catch (error) {
          convertError(error);
        }
        const project = findProject(snapshot.state, parts[2]);
        await recordPhoneActivity(ctx, {
          kind: 'redacted-pdf-artifact-created',
          action: 'Prepared redacted PDF',
          ...(activityText(artifact.fileName)
            ? { subject: activityText(artifact.fileName) }
            : {}),
          ...(typeof artifact.bytes === 'number'
            ? {
                detail:
                  artifact.bytes + (artifact.bytes === 1 ? ' byte' : ' bytes'),
              }
            : {}),
          projectId: parts[2],
          ...(activityText(project?.name)
            ? { projectName: activityText(project?.name) }
            : {}),
          ...(activityText(artifact.id, 128)
            ? { artifactId: activityText(artifact.id, 128) }
            : {}),
          ...(activityText(artifact.sourceFileId, 128)
            ? { fileId: activityText(artifact.sourceFileId, 128) }
            : {}),
        });
        // Artifact registration lives outside the workspace, but the mutation
        // still advances the revision and surfaces the project in /v2/changes
        // so phones revalidate project-scoped artifact reads.
        const recorded = await executeCommand(ctx, {
          type: 'record-artifact',
          baseRevision: body.baseRevision,
          projectId: parts[2],
        });

        return {
          status: 201,
          body: {
            artifact,
            snapshot: (recorded.body as Record<string, unknown>).snapshot,
          },
        };
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'packet-previews'
      ) {
        const kind = draftPacketKind(body.kind);
        let packet:
          | ReturnType<typeof buildDraftPacket>
          | ReturnType<typeof buildMotionPacket>
          | undefined;
        let findingIds: string[] = [];
        const command: Record<string, unknown> & { type: string } = {
          type: 'record-packet-audit',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input: {},
        };
        const motionEditorPreview =
          kind === 'motion' &&
          ((body.text !== undefined && body.text !== null) ||
            body.findingIds === undefined);
        const result = await executeCommand(ctx, command, async () => {
          if (motionEditorPreview) {
            const prepared = await prepareMotionPacket(
              ctx,
              snapshot,
              parts[2],
              body
            );
            packet = prepared.packet;
            findingIds = prepared.findingIds;
          } else {
            const prepared = await prepareGeneratedPacket(
              ctx,
              snapshot,
              parts[2],
              body
            );
            packet = prepared.packet;
            findingIds = prepared.selected.map(row => row.id);
          }
          if (!packet)
            throw badRequest('The packet preview could not be prepared.');
          command.input = {
            action: 'packet-previewed',
            subject: packetAuditSubject(
              kind,
              findingIds.length,
              packet.redactions
            ),
            contentDigest: packet.contentDigest,
          };
        });
        if (!packet)
          throw badRequest('The packet preview could not be prepared.');
        return {
          status: 200,
          body: {
            ...result.body,
            preview: {
              ...packet,
              findingIds,
            },
          },
        };
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'packet-exports'
      ) {
        const kind = draftPacketKind(body.kind);
        let packet:
          | ReturnType<typeof buildDraftPacket>
          | ReturnType<typeof buildMotionPacket>
          | undefined;
        let findingCount = 0;
        const command: Record<string, unknown> & { type: string } = {
          type: 'record-packet-audit',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          input: {},
        };
        const result = await executeCommand(ctx, command, async () => {
          if (kind === 'motion') {
            const prepared = await prepareMotionPacket(
              ctx,
              snapshot,
              parts[2],
              body
            );
            packet = prepared.packet;
            findingCount = prepared.findingCount;
          } else {
            const prepared = await prepareGeneratedPacket(
              ctx,
              snapshot,
              parts[2],
              body
            );
            packet = prepared.packet;
            findingCount = prepared.selected.length;
          }
          if (!packet)
            throw badRequest('The packet export could not be prepared.');
          command.input = {
            action: 'packet-exported',
            subject: packetAuditSubject(kind, findingCount, packet.redactions),
            contentDigest: packet.contentDigest,
          };
        });
        if (!packet)
          throw badRequest('The packet export could not be prepared.');
        return {
          status: 200,
          body: {
            ...result.body,
            export: packet,
          },
        };
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'motion-rechecks'
      ) {
        await checkBaseRevision(ctx, {
          type: 'motion-recheck',
          baseRevision: body.baseRevision,
        });
        const checks = await prepareMotionRecheck(
          ctx,
          snapshot,
          parts[2],
          body
        );
        return {
          status: 200,
          body: {
            checks,
            summary: {
              errors: checks.filter(check => check.level === 'error').length,
              warnings: checks.filter(check => check.level === 'warning')
                .length,
              passes: checks.filter(check => check.level === 'pass').length,
            },
            snapshot: snapshotAfter(snapshot.revision),
          },
        };
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'draft'
      ) {
        if (!findProject(snapshot.state, parts[2]))
          throw notFound('The requested matter was not found.');
        return executeCommand(ctx, {
          type: 'patch-draft',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          ...(body.draft !== undefined ? { draft: body.draft } : {}),
          ...(body.motionDraft !== undefined
            ? { motionDraft: body.motionDraft }
            : {}),
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'projects' &&
        parts[3] === 'binder-actions'
      ) {
        const project = findProject(snapshot.state, parts[2]);
        if (!project) throw notFound('The requested matter was not found.');
        const action = asObject(body.action, 'action');
        requireFileIdFormat(action.fileId);
        if (String(action.type) === 'reorder-hearing-exhibits') {
          if (
            !Array.isArray(action.exhibitIds) ||
            action.exhibitIds.length > 500 ||
            action.exhibitIds.some(id => typeof id !== 'string')
          )
            throw badRequest('exhibitIds must be at most 500 id strings.');
          // Admission-time permutation check against the snapshot, matching
          // the execution-time backstop: obvious non-permutations are 400s,
          // not accepted runs that fail later.
          const exhibits = Array.isArray(project.hearingExhibits)
            ? project.hearingExhibits
            : [];
          const currentIds = exhibits
            .map(row =>
              row && typeof row === 'object'
                ? (row as { id?: unknown }).id
                : undefined
            )
            .filter((id): id is string => typeof id === 'string');
          const ids = action.exhibitIds as string[];
          const sameSet =
            ids.length === currentIds.length &&
            new Set(ids).size === ids.length &&
            ids.every(id => currentIds.includes(id));
          if (!sameSet)
            throw badRequest(
              'exhibitIds must be exactly the current exhibits in a new order.'
            );
        }
        if (
          [
            'update-hearing-exhibit',
            'remove-hearing-exhibit',
            'present-hearing-exhibit',
          ].includes(String(action.type))
        ) {
          const exhibits = Array.isArray(project.hearingExhibits)
            ? project.hearingExhibits
            : [];
          if (
            !exhibits.some(
              row =>
                row &&
                typeof row === 'object' &&
                (row as { id?: unknown }).id === action.exhibitId
            )
          )
            throw notFound('The requested hearing exhibit was not found.');
        }
        return startRun(ctx, 'binder', {
          type: 'binder-action',
          baseRevision: body.baseRevision,
          projectId: parts[2],
          action,
        });
      }
      if (
        parts.length === 4 &&
        parts[1] === 'workflows' &&
        parts[3] === 'runs'
      ) {
        const workflow = snapshot.state.workflows.find(
          row => row.id === parts[2]
        );
        if (!workflow) throw notFound('The requested workflow was not found.');
        const explicitThreadId = optionalString(body.threadId, 'threadId', 128);
        const threadId = explicitThreadId ?? randomUUID();
        return startRun(
          ctx,
          'workflow',
          {
            type: 'workflow-run',
            baseRevision: body.baseRevision,
            workflowId: parts[2],
            input: {
              ...(optionalString(body.projectId, 'projectId', 128)
                ? {
                    projectId: optionalString(body.projectId, 'projectId', 128),
                  }
                : {}),
              threadId,
              ...(explicitThreadId ? {} : { createThreadIfMissing: true }),
              ...(optionalString(body.botId, 'botId', 128)
                ? { botId: optionalString(body.botId, 'botId', 128) }
                : {}),
              ...(validCaseSelection(body.caseSelection)
                ? { caseSelection: validCaseSelection(body.caseSelection) }
                : {}),
            },
          },
          { workflowId: parts[2], snapshot: snapshotInfo(snapshot) },
          { step: 'queued', threadId }
        );
      }
      if (
        parts.length === 4 &&
        parts[1] === 'runs' &&
        parts[3] === 'decision'
      ) {
        const decision = validDecision(body.decision);
        const outcome = await infrastructure.runs.decide(parts[2], decision);
        if (outcome?.missing)
          throw new CompanionHttpError(
            410,
            'run_unavailable',
            'The requested companion run is unavailable or expired.'
          );
        if (!outcome || outcome.conflict)
          throw new CompanionHttpError(
            409,
            'conflict',
            'The requested run is not waiting for a sharing decision.'
          );
        return { status: 200, body: outcome.run as Record<string, unknown> };
      }
      throw notFound();
    },
    response
  );
  return true;
}
