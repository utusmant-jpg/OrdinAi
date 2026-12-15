import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompanionPhoneActivity } from '../../shared/ordin-companion';

/**
 * One-time projection of the pre-journal companion command registries. It is
 * kept only so upgrading desktops do not lose the phone activity they could
 * already see; new activity is written directly to the durable journal.
 */

const maxActivityEntries = 100;
const maxLabelChars = 240;

type Row = Record<string, unknown>;
type IdempotencyRecord = {
  key: string;
  deviceId: string;
  method: string;
  path: string;
  bodyHash: string;
  status: number;
  body: unknown;
  createdAt: number;
};
type RunRecord = {
  id: string;
  kind: string;
  status: string;
  createdAt: number;
  startedAt?: number;
  updatedAt: number;
  finishedAt?: number;
  cancellable: boolean;
  result?: unknown;
};

function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function boundedText(value: unknown, max = maxLabelChars) {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}
function validIdempotencyRecord(value: unknown): value is IdempotencyRecord {
  const row = value as IdempotencyRecord;
  return (
    record(row) &&
    typeof row.key === 'string' &&
    row.key.length > 0 &&
    row.key.length <= 128 &&
    /^[\x21-\x7e]+$/.test(row.key) &&
    typeof row.deviceId === 'string' &&
    row.deviceId.length <= 128 &&
    typeof row.method === 'string' &&
    row.method.length <= 16 &&
    typeof row.path === 'string' &&
    row.path.length <= 1000 &&
    typeof row.bodyHash === 'string' &&
    /^[0-9a-f]{64}$/.test(row.bodyHash) &&
    Number.isSafeInteger(row.status) &&
    row.status >= 100 &&
    row.status <= 599 &&
    Number.isFinite(row.createdAt)
  );
}
function validRunRecord(value: unknown): value is RunRecord {
  const row = value as RunRecord;
  return (
    record(row) &&
    typeof row.id === 'string' &&
    row.id.length <= 128 &&
    typeof row.kind === 'string' &&
    row.kind.length <= 80 &&
    [
      'pending',
      'running',
      'waiting_approval',
      'succeeded',
      'failed',
      'cancelled',
    ].includes(String(row.status)) &&
    Number.isFinite(row.createdAt) &&
    (row.startedAt === undefined || Number.isFinite(row.startedAt)) &&
    Number.isFinite(row.updatedAt) &&
    (row.finishedAt === undefined || Number.isFinite(row.finishedAt)) &&
    typeof row.cancellable === 'boolean'
  );
}
async function readRegistry<T>(
  file: string,
  listKey: string,
  valid: (value: unknown) => value is T
): Promise<T[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw new Error('Companion phone activity records are unavailable.');
  }
  if (
    !record(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed[listKey])
  )
    throw new Error('Companion phone activity records are unavailable.');
  const rows = parsed[listKey] as unknown[];
  if (!rows.every(valid))
    throw new Error('Companion phone activity records are unavailable.');
  return rows;
}
function pathParts(requestPath: string) {
  try {
    return requestPath
      .replace(/\/+$/, '')
      .slice(1)
      .split('/')
      .map(part => decodeURIComponent(part));
  } catch {
    return [];
  }
}
function objectField(value: unknown, key: string) {
  if (!record(value)) return undefined;
  const child = value[key];
  return record(child) ? child : undefined;
}
function textField(value: unknown, key: string, max = maxLabelChars) {
  if (!record(value)) return undefined;
  return boundedText(value[key], max);
}
function countText(count: number, singular: string, plural = singular + 's') {
  return count + ' ' + (count === 1 ? singular : plural);
}
function arrayLength(value: unknown) {
  return Array.isArray(value) ? value.length : 0;
}
function projectSubject(body: Row) {
  return textField(body.project, 'name');
}
function syncActivity(
  row: IdempotencyRecord,
  parts: string[],
  body: Row
): Omit<CompanionPhoneActivity, 'deviceName'> | undefined {
  const id =
    'command:' +
    createHash('sha256')
      .update(JSON.stringify([row.deviceId, row.method, row.path, row.key]))
      .digest('hex');
  if (row.method === 'POST' && row.path === '/v2/projects') {
    const project = objectField(body, 'project');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'matter-created',
      action: 'Created matter',
      ...(textField(project, 'name')
        ? { subject: textField(project, 'name') }
        : {}),
      ...(textField(project, 'id', 128)
        ? { projectId: textField(project, 'id', 128) }
        : {}),
      ...(textField(project, 'name')
        ? { projectName: textField(project, 'name') }
        : {}),
    };
  }
  if (
    row.method === 'PATCH' &&
    parts.length === 3 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects'
  ) {
    const project = objectField(body, 'project');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'matter-updated',
      action: 'Updated matter',
      ...(textField(project, 'name')
        ? { subject: textField(project, 'name') }
        : {}),
      detail: 'Matter details changed',
      projectId: parts[2],
      ...(textField(project, 'name')
        ? { projectName: textField(project, 'name') }
        : {}),
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'threads'
  ) {
    const thread = objectField(body, 'thread');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'thread-created',
      action: 'Created chat',
      ...(textField(thread, 'title')
        ? { subject: textField(thread, 'title') }
        : {}),
      projectId: parts[2],
      ...(textField(thread, 'id', 128)
        ? { threadId: textField(thread, 'id', 128) }
        : {}),
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'file-actions'
  ) {
    const affected = Array.isArray(body.affectedFileIds)
      ? body.affectedFileIds.length
      : 0;
    if (!affected) return undefined;
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'files-updated',
      action: 'Updated files',
      ...(projectSubject(body) ? { subject: projectSubject(body) } : {}),
      detail: countText(affected, 'file') + ' affected',
      projectId: parts[2],
      ...(projectSubject(body) ? { projectName: projectSubject(body) } : {}),
    };
  }
  if (
    row.method === 'PATCH' &&
    parts.length === 3 &&
    parts[0] === 'v2' &&
    parts[1] === 'reviews'
  ) {
    const review = objectField(body, 'review');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'review-updated',
      action: 'Updated review',
      ...(textField(review, 'name')
        ? { subject: textField(review, 'name') }
        : {}),
      detail:
        countText(arrayLength(review?.rows), 'row') +
        ' · ' +
        countText(arrayLength(review?.cells), 'cell'),
      reviewId: parts[2],
      ...(textField(review, 'projectId', 128)
        ? { projectId: textField(review, 'projectId', 128) }
        : {}),
    };
  }
  if (
    row.method === 'PATCH' &&
    parts.length === 5 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'findings'
  ) {
    const finding = objectField(body, 'finding');
    const status = textField(finding, 'status', 40);
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'finding-updated',
      action: 'Updated finding',
      ...(textField(finding, 'element')
        ? { subject: textField(finding, 'element') }
        : {}),
      ...(projectSubject(body) || status
        ? {
            detail: boundedText(
              [projectSubject(body), status].filter(Boolean).join(' · ')
            ),
          }
        : {}),
      projectId: parts[2],
      findingId: parts[4],
      ...(projectSubject(body) ? { projectName: projectSubject(body) } : {}),
    };
  }
  if (
    row.method === 'PATCH' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'draft'
  ) {
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'draft-updated',
      action: 'Updated matter drafting',
      ...(projectSubject(body) ? { subject: projectSubject(body) } : {}),
      detail: 'Draft or motion text changed',
      projectId: parts[2],
      ...(projectSubject(body) ? { projectName: projectSubject(body) } : {}),
    };
  }
  if (
    row.method === 'PATCH' &&
    parts.length === 5 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'plea-offers'
  ) {
    const offer = objectField(body, 'offer');
    const instruction = textField(offer, 'clientInstruction', 40);
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'plea-offer-updated',
      action: 'Recorded plea instruction',
      ...(textField(offer, 'title') || textField(offer, 'summary')
        ? {
            subject: textField(offer, 'title') ?? textField(offer, 'summary'),
          }
        : {}),
      ...(instruction ? { detail: 'Instruction: ' + instruction } : {}),
      projectId: parts[2],
      ...(projectSubject(body) ? { projectName: projectSubject(body) } : {}),
    };
  }
  if (
    row.method === 'POST' &&
    row.status === 201 &&
    parts.length === 6 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'capture-uploads' &&
    parts[5] === 'complete'
  ) {
    const file = objectField(body, 'file');
    const upload = objectField(body, 'upload');
    const uploadId = textField(upload, 'id', 128);
    const bytes = file && typeof file.size === 'number' ? file.size : 0;
    return {
      id: uploadId ? 'capture-upload:' + uploadId : id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'capture-uploaded',
      action: 'Imported phone capture',
      ...(textField(file, 'name') ? { subject: textField(file, 'name') } : {}),
      ...(bytes ? { detail: countText(bytes, 'byte') } : {}),
      projectId: parts[2],
      ...(textField(file, 'id', 128)
        ? { fileId: textField(file, 'id', 128) }
        : {}),
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'redacted-pdf-artifacts'
  ) {
    const artifact = objectField(body, 'artifact');
    const bytes =
      artifact && typeof artifact.bytes === 'number' ? artifact.bytes : 0;
    return {
      id,
      deviceId: row.deviceId,
      occurredAt: row.createdAt,
      kind: 'redacted-pdf-artifact-created',
      action: 'Prepared redacted PDF',
      ...(textField(artifact, 'fileName')
        ? { subject: textField(artifact, 'fileName') }
        : {}),
      ...(bytes ? { detail: countText(bytes, 'byte') } : {}),
      projectId: parts[2],
    };
  }
  return undefined;
}
function runActivity(
  row: IdempotencyRecord,
  parts: string[],
  run: RunRecord
): Omit<CompanionPhoneActivity, 'deviceName'> | undefined {
  const result = record(run.result) ? run.result : {};
  const occurredAt = run.finishedAt ?? run.updatedAt;
  const id = 'run:' + run.id;
  const thread = objectField(result, 'thread');
  const threadTitle = textField(thread, 'title');
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'threads' &&
    parts[3] === 'messages'
  ) {
    return {
      id,
      deviceId: row.deviceId,
      occurredAt,
      kind: 'chat-message-completed',
      action: 'Completed chat message',
      ...(threadTitle ? { subject: threadTitle } : {}),
      runId: run.id,
      ...(textField(result, 'threadId', 128)
        ? { threadId: textField(result, 'threadId', 128) }
        : {}),
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 6 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'files' &&
    parts[5] === 'evidence-runs'
  ) {
    const file = objectField(result, 'file');
    const processing = objectField(result, 'processing');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt,
      kind: 'evidence-process-completed',
      action: 'Processed evidence',
      ...(textField(file, 'name') ? { subject: textField(file, 'name') } : {}),
      ...(textField(processing, 'mode', 40)
        ? { detail: 'Mode: ' + textField(processing, 'mode', 40) }
        : {}),
      projectId: parts[2],
      runId: run.id,
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'projects' &&
    parts[3] === 'binder-actions'
  ) {
    const project = objectField(result, 'project');
    return {
      id,
      deviceId: row.deviceId,
      occurredAt,
      kind: 'binder-action-completed',
      action: 'Completed binder action',
      ...(textField(project, 'name')
        ? { subject: textField(project, 'name') }
        : {}),
      projectId: parts[2],
      ...(textField(project, 'name')
        ? { projectName: textField(project, 'name') }
        : {}),
      runId: run.id,
    };
  }
  if (
    row.method === 'POST' &&
    parts.length === 4 &&
    parts[0] === 'v2' &&
    parts[1] === 'workflows' &&
    parts[3] === 'runs'
  ) {
    return {
      id,
      deviceId: row.deviceId,
      occurredAt,
      kind: 'workflow-run-completed',
      action: 'Completed workflow run',
      ...(threadTitle ? { subject: threadTitle } : {}),
      runId: run.id,
      ...(textField(result, 'threadId', 128)
        ? { threadId: textField(result, 'threadId', 128) }
        : {}),
    };
  }
  return undefined;
}

export async function readLegacyCompanionPhoneActivity(
  companionDirectory: string
): Promise<CompanionPhoneActivity[]> {
  const [commands, runs, devices] = await Promise.all([
    readRegistry(
      path.join(companionDirectory, 'idempotency.json'),
      'responses',
      validIdempotencyRecord
    ),
    readRegistry(
      path.join(companionDirectory, 'runs.json'),
      'runs',
      validRunRecord
    ),
    readRegistry(
      path.join(companionDirectory, 'devices.json'),
      'devices',
      (value): value is Row => {
        const row = value as Row;
        return (
          record(row) &&
          typeof row.id === 'string' &&
          row.id.length <= 128 &&
          typeof row.name === 'string' &&
          row.name.length > 0 &&
          row.name.length <= 120 &&
          row.platform === 'ios' &&
          typeof row.appVersion === 'string' &&
          row.appVersion.length > 0 &&
          row.appVersion.length <= 40 &&
          Number.isFinite(row.createdAt) &&
          typeof row.tokenHash === 'string' &&
          /^[0-9a-f]{64}$/.test(row.tokenHash)
        );
      }
    ),
  ]);
  const deviceNames = new Map(
    devices
      .filter(device => typeof device.id === 'string')
      .map(device => [
        String(device.id),
        boundedText(device.name, 120) ?? 'Paired phone',
      ])
  );
  const runIds = new Map(runs.map(run => [run.id, run]));
  const activity: CompanionPhoneActivity[] = [];
  for (const row of commands) {
    if (row.status < 200 || row.status >= 300) continue;
    const body = record(row.body) ? row.body : {};
    const parts = pathParts(row.path);
    let item: Omit<CompanionPhoneActivity, 'deviceName'> | undefined;
    if (row.status === 202) {
      const runId = typeof body.id === 'string' ? body.id : '';
      const run = runIds.get(runId);
      if (run?.status === 'succeeded') item = runActivity(row, parts, run);
    } else {
      item = syncActivity(row, parts, body);
    }
    if (!item) continue;
    activity.push({
      ...item,
      deviceName: deviceNames.get(row.deviceId) ?? 'Unknown phone',
    });
  }
  activity.sort(
    (first, second) =>
      second.occurredAt - first.occurredAt || first.id.localeCompare(second.id)
  );
  return activity.slice(0, maxActivityEntries);
}
