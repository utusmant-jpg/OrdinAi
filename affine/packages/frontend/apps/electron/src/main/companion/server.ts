import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type {
  CompanionDeviceInfo,
  CompanionHost,
  CompanionPairingPayload,
} from '../../shared/ordin-companion';
import {
  type DiscoveryFile,
  usesTextIndex,
} from '../../shared/ordin-discovery';
import {
  hasIdentifierText,
  identifierMatches,
  type IdentifierSource,
  parseIdentifier,
} from '../../shared/ordin-identifier-matches';
import {
  type ScanDocument,
  scanForUnstatedIssues,
  scanPassages,
} from '../../shared/ordin-issue-scan';
import type { ModelResult, ModelSettings } from '../../shared/ordin-models';
import type { PresentationWindowState } from '../../shared/ordin-presentation';
import type { DiscoveryStore } from '../discovery/store';
import { validProjectId } from '../discovery/store';
import type { WorkspaceSnapshotStore } from '../workspace-store';
import type { CompanionPhoneActivityStore } from './activity';
import type { CompanionArtifactStore } from './artifacts';
import type { CompanionCaptureUploadStore } from './capture-uploads';
import type { CompanionCertificate } from './certificate';
import { CompanionWorkspaceChangeFeed } from './change-feed';
import type { CompanionCommandExecutor } from './command-executor';
import type { CompanionDeviceStore } from './device-store';
import { projectDraftDocument } from './draft-document';
import {
  badRequest,
  CompanionHttpError,
  notFound,
  prepareCompanionResponse,
  readJsonBody,
  setCompanionRevisionEtag,
  writeError,
  writeJson,
} from './http';
import type { CompanionIdempotencyStore } from './idempotency-store';
import type { CompanionPresenceStore } from './presence';
import {
  type CompanionProjectFile,
  type CompanionWorkspaceSnapshot,
  type CompanionWorkspaceState,
  findProject,
  findReview,
  findThread,
  page,
  projectDetail,
  projectFileInventory,
  projectFolderRecords,
  projectReviews,
  projectSummaries,
  readWorkspaceSnapshot,
  snapshotInfo,
  threadSummaries,
  workflowSummaries,
  workspaceCounts,
  workspaceSummary,
} from './projection';
import type { CompanionRunStore } from './run-store';
import { unicodeLength } from './unicode';
import { capabilitiesBody, handleCompanionV2 } from './v2';

const protocolVersion = 1;
const pairingBodyBytes = 16 * 1024;
const pairingLifetimeMs = 5 * 60 * 1000;
const fileIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function safeEqual(first: string, second: string) {
  const a = Buffer.from(first, 'utf8');
  const b = Buffer.from(second, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function missingDiscoverySource(error: unknown) {
  return (
    (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ||
    (error instanceof Error && error.message === 'Unknown source')
  );
}
// Passage reads treat a missing or changed original the same as a missing
// record: the file contributes no passages rather than failing the read.
function unavailableForPassageRead(error: unknown) {
  if (missingDiscoverySource(error)) return true;
  const state = (error as { state?: unknown } | null)?.state;
  return state === 'unavailable' || state === 'changed';
}
function validSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}
function validUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  );
}
function boundedText(
  value: unknown,
  max: number,
  required = true
): value is string {
  return (
    typeof value === 'string' &&
    unicodeLength(value) <= max &&
    (!required || value.trim().length > 0)
  );
}
function pagination(url: URL) {
  const parse = (name: string, fallback: number, max: number) => {
    const raw = url.searchParams.get(name);
    if (raw === null) return fallback;
    if (!/^\d{1,6}$/.test(raw)) throw badRequest(`Invalid ${name}.`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value > max)
      throw badRequest(`Invalid ${name}.`);
    return value;
  };
  const limit = parse('limit', 100, 1_000_000);
  if (limit < 1) throw badRequest('Invalid limit.');
  return {
    offset: parse('offset', 0, 1_000_000),
    limit: Math.min(200, limit),
  };
}
function boundedPositiveQueryParam(
  url: URL,
  name: string,
  fallback: number,
  max: number
) {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  if (!/^\d{1,6}$/.test(raw)) throw badRequest(`Invalid ${name}.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1)
    throw badRequest(`Invalid ${name}.`);
  return Math.min(max, value);
}
function decodePathParts(pathname: string) {
  try {
    return pathname
      .replace(/\/+$/, '')
      .slice(1)
      .split('/')
      .map(part => decodeURIComponent(part));
  } catch {
    throw badRequest('The request path is not valid UTF-8.');
  }
}
function sourceAddress(request: IncomingMessage) {
  return request.socket.remoteAddress ?? 'unknown';
}
function bearerToken(request: IncomingMessage) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    request.headers.authorization ?? ''
  )?.[1];
}
function mimeType(filename: string) {
  const extension = path.extname(filename).toLowerCase();
  const types: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.json': 'application/json',
    '.docx':
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx':
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
  };
  return types[extension] ?? 'application/octet-stream';
}
function contentDisposition(filename: string) {
  const encoded = encodeURIComponent(filename).replace(/'/g, '%27');
  return `inline; filename*=UTF-8''${encoded}`;
}
function sanitizeFile(file: DiscoveryFile) {
  return {
    id: file.id,
    projectId: file.projectId,
    name: file.name,
    size: file.size,
    updatedAt: file.updatedAt,
    sourceFormat: file.sourceFormat,
    sourceStatus: file.sourceStatus,
    passageCount: file.passageCount,
    ...(file.originalStorage ? { originalStorage: file.originalStorage } : {}),
    ...(file.sha256 ? { sha256: file.sha256 } : {}),
    ...(file.bates ? { bates: file.bates } : {}),
    ...(file.productionPath ? { productionPath: file.productionPath } : {}),
    ...(file.productionId ? { productionId: file.productionId } : {}),
    ...(file.productionName ? { productionName: file.productionName } : {}),
    ...(file.receivedAt !== undefined ? { receivedAt: file.receivedAt } : {}),
    ...(file.replacesFileId ? { replacesFileId: file.replacesFileId } : {}),
    ...(file.imageOcr ? { imageOcr: file.imageOcr } : {}),
    ...(file.pdfCoverage ? { pdfCoverage: file.pdfCoverage } : {}),
    ...(file.textIndexed ? { textIndexed: file.textIndexed } : {}),
    ...(file.coverageNotes ? { coverageNotes: file.coverageNotes } : {}),
  };
}
function publicHosts(port: number): CompanionHost[] {
  const addresses: { host: string; rank: number }[] = [];
  const virtualAdapter =
    /(?:vethernet|hyper-v|wsl|vmware|virtualbox|docker|tailscale|utun|tun|tap|vpn)/i;
  const ipv4Rank = (address: string) => {
    if (address.startsWith('192.168.')) return 0;
    if (address.startsWith('10.')) return 1;
    if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(address)) return 2;
    if (address.startsWith('169.254.')) return 8;
    return 4;
  };
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    const virtualPenalty = virtualAdapter.test(name) ? 20 : 0;
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      const family = entry.family;
      const ipv4 = family === 'IPv4';
      const ipv6 = family === 'IPv6';
      if (!ipv4 && !ipv6) continue;
      if (ipv6 && entry.address.toLowerCase().startsWith('fe80:')) continue;
      addresses.push({
        host: entry.address,
        rank: (ipv4 ? ipv4Rank(entry.address) : 10) + virtualPenalty,
      });
    }
  }
  addresses.sort((a, b) => a.rank - b.rank || a.host.localeCompare(b.host));
  return [...new Set(addresses.map(row => row.host))]
    .slice(0, 8)
    .map(host => ({ host, port }));
}
type SearchType = 'projects' | 'threads' | 'reviews' | 'files' | 'passages';
const searchTypes: SearchType[] = [
  'projects',
  'threads',
  'reviews',
  'files',
  'passages',
];
function skippedSearchKey(key: string) {
  const lower = key.toLowerCase();
  return (
    lower.includes('password') ||
    lower.includes('secret') ||
    lower.includes('token') ||
    lower.includes('cookie') ||
    lower.includes('apikey') ||
    lower.endsWith('path') ||
    lower.endsWith('paths')
  );
}
function valueSnippet(
  value: unknown,
  query: string,
  depth = 0
): string | undefined {
  if (depth > 32) return undefined;
  if (typeof value === 'string') return snippetAround(value, query);
  if (Array.isArray(value)) {
    for (const item of value) {
      const snippet = valueSnippet(item, query, depth + 1);
      if (snippet) return snippet;
    }
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  for (const [childKey, child] of Object.entries(value)) {
    if (skippedSearchKey(childKey)) continue;
    const snippet = valueSnippet(child, query, depth + 1);
    if (snippet) return snippet;
  }
  return undefined;
}
function snippetAround(text: string, query: string) {
  const index = text.toLowerCase().indexOf(query);
  if (index < 0) return undefined;
  const start = Math.max(0, index - 100);
  const end = Math.min(text.length, index + query.length + 220);
  return (
    (start > 0 ? '…' : '') +
    text.slice(start, end) +
    (end < text.length ? '…' : '')
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}
function firstSnippet(candidates: string[], query: string) {
  for (const candidate of candidates) {
    const snippet = snippetAround(candidate, query);
    if (snippet) return snippet;
  }
  return undefined;
}
function matchSnippet(before: string, text: string, after: string) {
  return (before + text + after).replace(/\s+/g, ' ').trim().slice(0, 500);
}
function parseSearchTypes(url: URL) {
  const raw = url.searchParams.get('types');
  if (raw === null) return new Set(searchTypes);
  const values = raw.split(',').map(value => value.trim());
  if (!values.length || values.some(value => !value))
    throw badRequest('Invalid search types.');
  const unknown = values.find(
    value => !searchTypes.includes(value as SearchType)
  );
  if (unknown) throw badRequest('Invalid search types.');
  return new Set(values as SearchType[]);
}
function searchLimit(url: URL) {
  const raw = url.searchParams.get('limit');
  if (raw === null) return 50;
  if (!/^\d{1,3}$/.test(raw)) throw badRequest('Invalid limit.');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1)
    throw badRequest('Invalid limit.');
  return Math.min(100, value);
}
function updatedField(row: Record<string, unknown>) {
  return typeof row.updatedAt === 'number' ? { updatedAt: row.updatedAt } : {};
}
function validHostHeader(value: unknown, advertisedHosts: CompanionHost[]) {
  if (typeof value !== 'string' || !value || value.length > 255) return false;
  if (/[\s/?#\\]/.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL('https://' + value);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  const normalized = host.startsWith('[') ? host.slice(1, -1) : host;
  if (['localhost', '127.0.0.1', '::1'].includes(normalized)) return true;
  if (isIP(normalized)) return true;
  return advertisedHosts.some(row => row.host.toLowerCase() === normalized);
}
function hitRateLimit(
  table: Map<string, { count: number; resetAt: number }>,
  key: string,
  limit: number,
  windowMs: number
) {
  const now = Date.now();
  const current = table.get(key);
  if (!current || current.resetAt <= now) {
    table.set(key, { count: 1, resetAt: now + windowMs });
    return 0;
  }
  current.count++;
  if (current.count <= limit) return 0;
  return Math.max(1, Math.ceil((current.resetAt - now) / 1000));
}
type PairingSession = {
  id: string;
  secret: string;
  expiresAt: number;
};

// Workspace storage keys saved citations as `sources` on messages and review
// cells; the v1 protocol exposes them as `citations`. Rename on the way out,
// dropping the storage key so clients see exactly one shape.
function citationsOut<T>(value: T): T {
  if (Array.isArray(value)) return value.map(row => citationsOut(row)) as T;
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(input)) {
      if (key === 'sources') {
        if (out.citations === undefined) out.citations = citationsOut(entry);
        continue;
      }
      out[key] = citationsOut(entry);
    }
    return out as T;
  }
  return value;
}

// Canonical desktop cells are keyed by fileId and columnId; rowId is a legacy
// artifact. Normalize on the way out so v1 clients always read the canonical
// shape regardless of how the record was originally written.
function reviewCellsOut<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const review = { ...(value as Record<string, unknown>) };
  // `name` is the canonical review title; storage may carry a duplicate
  // `title` from older writes, which never belongs on the wire.
  delete review.title;
  const rows = Array.isArray(review.rows)
    ? (review.rows as Record<string, unknown>[])
    : [];
  const fileIdByRowId = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.id !== 'string') continue;
    fileIdByRowId.set(
      row.id,
      typeof row.fileId === 'string' ? row.fileId : row.id
    );
  }
  if (!Array.isArray(review.cells)) return value;
  return {
    ...review,
    cells: (review.cells as Record<string, unknown>[]).map(cell => {
      if (!cell || typeof cell !== 'object') return cell;
      const out = { ...cell };
      if (typeof out.fileId !== 'string' && typeof out.rowId === 'string') {
        const resolved = fileIdByRowId.get(out.rowId) ?? out.rowId;
        out.fileId = resolved;
      }
      delete out.rowId;
      return out;
    }),
  } as T;
}

export class OrdinCompanionServer {
  private readonly server: https.Server;
  private pairing?: PairingSession;
  private readonly pairingRateLimits = new Map<
    string,
    { count: number; resetAt: number }
  >();
  private readonly pairingFailureLimits = new Map<
    string,
    { count: number; resetAt: number }
  >();
  private readonly authRateLimits = new Map<
    string,
    { count: number; resetAt: number }
  >();
  private readonly changeFeed = new CompanionWorkspaceChangeFeed();
  constructor(
    private readonly options: {
      certificate: CompanionCertificate;
      devices: CompanionDeviceStore;
      workspace: WorkspaceSnapshotStore;
      discovery: DiscoveryStore;
      desktopName: string;
      appVersion: string;
      commands?: CompanionCommandExecutor;
      idempotency?: CompanionIdempotencyStore;
      runs?: CompanionRunStore;
      artifacts?: CompanionArtifactStore;
      activity?: CompanionPhoneActivityStore;
      captureUploads?: CompanionCaptureUploadStore;
      modelSettings?: () => Promise<ModelResult<ModelSettings>>;
      presentation?: () => PresentationWindowState;
      presence?: CompanionPresenceStore;
    }
  ) {
    this.server = https.createServer(
      {
        key: options.certificate.keyPem,
        cert: options.certificate.certPem,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.3',
      },
      (request, response) => {
        this.handle(request, response).catch(error =>
          writeError(response, error)
        );
      }
    );
  }
  get listening() {
    return this.server.listening;
  }
  get port() {
    const address = this.server.address();
    return address && typeof address === 'object' ? address.port : undefined;
  }
  hosts() {
    const port = this.port;
    return port ? publicHosts(port) : [];
  }
  async start(preferredPort = 0) {
    if (this.server.listening) return;
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const error = (cause: unknown) => reject(cause);
        this.server.once('error', error);
        this.server.listen(port, () => {
          this.server.off('error', error);
          resolve();
        });
      });
    try {
      await listen(preferredPort);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!preferredPort || (code !== 'EADDRINUSE' && code !== 'EACCES'))
        throw error;
      await listen(0);
    }
  }
  async stop() {
    this.pairing = undefined;
    if (!this.server.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.server.close(error => (error ? reject(error) : resolve()));
      this.server.closeAllConnections();
    });
  }
  async status() {
    const pairing = this.activePairing();
    return {
      listening: this.listening,
      ...(this.port ? { port: this.port } : {}),
      hosts: this.hosts(),
      certificateFingerprint: this.options.certificate.fingerprint,
      deviceCount: await this.options.devices.activeCount(),
      ...(pairing
        ? {
            activePairing: {
              pairingId: pairing.id,
              expiresAt: pairing.expiresAt,
            },
          }
        : {}),
    };
  }
  private activePairing() {
    if (!this.pairing) return undefined;
    if (this.pairing.expiresAt <= Date.now()) {
      this.pairing = undefined;
      return undefined;
    }
    return this.pairing;
  }
  beginPairing(): CompanionPairingPayload {
    if (!this.listening)
      throw new CompanionHttpError(
        409,
        'conflict',
        'Enable the companion server before pairing a device.'
      );
    const hosts = this.hosts();
    if (!hosts.length)
      throw new CompanionHttpError(
        409,
        'conflict',
        'No local network address is available for companion pairing.'
      );
    const now = Date.now();
    const session: PairingSession = {
      id: randomUUID(),
      secret: randomBytes(32).toString('base64url'),
      expiresAt: now + pairingLifetimeMs,
    };
    this.pairing = session;
    return {
      type: 'ordin.companion.pairing',
      version: protocolVersion,
      pairingId: session.id,
      secret: session.secret,
      desktopName: this.options.desktopName,
      hosts,
      certificateFingerprint: this.options.certificate.fingerprint,
      expiresAt: session.expiresAt,
    };
  }
  cancelPairing(pairingId: string) {
    if (!validUuid(pairingId) || this.pairing?.id !== pairingId) return false;
    this.pairing = undefined;
    return true;
  }
  listDevices() {
    return this.options.devices.list();
  }
  async revokeDevice(deviceId: string) {
    if (!validUuid(deviceId)) return false;
    const revoked = await this.options.devices.revoke(deviceId);
    if (revoked && this.options.captureUploads)
      await this.options.captureUploads.removeDevice(deviceId).catch(error => {
        console.error(
          'Could not remove revoked companion device upload staging',
          error
        );
      });
    return revoked;
  }
  private async authenticate(request: IncomingMessage) {
    const token = bearerToken(request);
    if (!token)
      throw new CompanionHttpError(
        401,
        'unauthorized',
        'A valid companion bearer token is required.'
      );
    const result = await this.options.devices.authenticate(token);
    if (!result) {
      const retryAfter = hitRateLimit(
        this.authRateLimits,
        sourceAddress(request),
        20,
        60_000
      );
      if (retryAfter)
        throw new CompanionHttpError(
          429,
          'rate_limited',
          'Too many invalid companion credentials.',
          true
        );
      throw new CompanionHttpError(
        401,
        'unauthorized',
        'A valid companion bearer token is required.'
      );
    }
    if (result.revoked)
      throw new CompanionHttpError(
        401,
        'device_revoked',
        'This companion device was revoked at the desktop.'
      );
    return result.device;
  }
  private async workspace(): Promise<CompanionWorkspaceSnapshot> {
    try {
      return await readWorkspaceSnapshot(this.options.workspace);
    } catch {
      throw new CompanionHttpError(
        503,
        'workspace_unavailable',
        'The desktop workspace is unavailable or damaged.',
        true
      );
    }
  }
  private observeWorkspace(snapshot: CompanionWorkspaceSnapshot) {
    this.changeFeed.observe({
      revision: snapshot.revision,
      state: snapshot.state as unknown as Record<string, unknown>,
    });
  }
  private async waitForWorkspaceChange(timeoutMs: number) {
    const file = this.options.workspace.filePath;
    const before = await stat(file).catch(() => undefined);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await delay(Math.min(200, remaining));
      const current = await stat(file).catch(() => undefined);
      if (
        current?.mtimeMs !== before?.mtimeMs ||
        current?.ctimeMs !== before?.ctimeMs ||
        current?.ino !== before?.ino ||
        current?.size !== before?.size
      )
        return true;
    }
  }
  private withRunActivity<T extends { id?: unknown }>(summaries: T[]): T[] {
    const byThread = this.options.runs?.activeByThread();
    if (!byThread || byThread.size === 0) return summaries;
    return summaries.map(summary => {
      const active =
        typeof summary.id === 'string' ? byThread.get(summary.id) : undefined;
      return active ? { ...summary, activeRun: active } : summary;
    });
  }

  private requireProject(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string
  ) {
    if (!validProjectId(projectId)) throw badRequest('Invalid project id.');
    const project = findProject(snapshot.state, projectId);
    if (!project) throw notFound('The requested matter was not found.');
    return project;
  }
  private requireFileId(fileId: string) {
    if (!fileIdPattern.test(fileId)) throw badRequest('Invalid file id.');
    return fileId;
  }
  private statusBody(snapshot: CompanionWorkspaceSnapshot) {
    return {
      protocol: protocolVersion,
      app: 'Ordin',
      appVersion: this.options.appVersion,
      desktopName: this.options.desktopName,
      serverTime: Date.now(),
      snapshot: snapshotInfo(snapshot),
      counts: workspaceCounts(snapshot.state),
    };
  }
  private threadReadBody(
    thread: CompanionWorkspaceState['threads'][number],
    input: {
      offset?: number;
      limit: number;
      latest?: boolean;
      sinceMessageId?: string | null;
    }
  ) {
    const messages = thread.messages ?? [];
    let offset = input.offset ?? 0;
    if (input.sinceMessageId != null) {
      const index = messages.findIndex(
        message => message.id === input.sinceMessageId
      );
      if (index < 0) throw badRequest('Invalid sinceMessageId.');
      offset = index + 1;
    } else if (input.latest === true) {
      offset = Math.max(0, messages.length - input.limit);
    }
    const pageItems = messages.slice(offset, offset + input.limit);
    return {
      ...citationsOut(thread),
      projectId: typeof thread.projectId === 'string' ? thread.projectId : null,
      messages: citationsOut(pageItems),
      messageCount: messages.length,
      messagesOffset: offset,
      messagesLimit: input.limit,
      messagesTotal: messages.length,
      hasMoreMessages:
        input.latest === true && input.sinceMessageId == null
          ? offset > 0
          : offset + pageItems.length < messages.length,
    };
  }
  private async bootstrapBody(
    snapshot: CompanionWorkspaceSnapshot,
    url: URL,
    device: CompanionDeviceInfo
  ) {
    const projectLimit = boundedPositiveQueryParam(
      url,
      'projectLimit',
      100,
      200
    );
    const threadLimit = boundedPositiveQueryParam(url, 'threadLimit', 30, 200);
    const requestedProjectId = url.searchParams.get('projectId');
    const requestedThreadId = url.searchParams.get('threadId');
    if (requestedProjectId !== null && !validProjectId(requestedProjectId))
      throw badRequest('Invalid projectId.');
    if (
      requestedThreadId !== null &&
      (requestedThreadId.trim().length === 0 || requestedThreadId.length > 256)
    )
      throw badRequest('Invalid threadId.');

    const project = requestedProjectId
      ? findProject(snapshot.state, requestedProjectId)
      : undefined;
    let detail: Record<string, unknown> | null = null;
    if (project) {
      const inventory = await this.fileInventory(snapshot, project.id);
      detail = projectDetail(
        project,
        inventory.map(row => row.file)
      );
    }

    let thread: CompanionWorkspaceState['threads'][number] | undefined;
    if (requestedThreadId) {
      const candidate = findThread(snapshot.state, requestedThreadId);
      if (candidate && (!project || candidate.projectId === project.id))
        thread = candidate;
    } else if (project) {
      const summary = threadSummaries(snapshot.state, project.id)[0];
      if (summary) thread = findThread(snapshot.state, summary.id);
    }

    return {
      status: this.statusBody(snapshot),
      capabilities: capabilitiesBody(device, snapshot),
      projects: page(projectSummaries(snapshot.state), 0, projectLimit),
      selection: {
        requestedProjectId,
        projectId: project?.id ?? null,
        requestedThreadId,
        threadId: thread?.id ?? null,
      },
      project: detail,
      thread: thread
        ? this.threadReadBody(thread, { limit: threadLimit, latest: true })
        : null,
      snapshot: snapshotInfo(snapshot),
    };
  }
  private readonly inventoryCache = new Map<
    string,
    {
      fingerprint: string;
      revision: number;
      originals: string;
      inventory: CompanionProjectFile[];
    }
  >();
  // The discovery record for a 240-exhibit case is hundreds of small reads.
  // Every mutation of the store writes atomically (rename) or creates/removes
  // entries, all of which update the containing directory's mtime — so a
  // fingerprint of directory mtimes invalidates the cache exactly when the
  // underlying records change, and listings are otherwise served without
  // touching disk.
  private async discoveryFingerprint(projectId: string) {
    const directory = this.options.discovery.directory(projectId);
    const { readdir, stat } = await import('node:fs/promises');
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      () => []
    );
    const parts: string[] = [];
    const dirStat = await stat(directory).catch(() => null);
    parts.push(String(dirStat?.mtimeMs ?? 0));
    const stats = await Promise.all(
      entries.map(async entry => {
        const entryPath = path.join(directory, entry.name);
        const own = await stat(entryPath)
          .then(result => `${entry.name}:${result.mtimeMs}`)
          .catch(() => `${entry.name}:missing`);
        if (!entry.isDirectory()) return own;
        // Nested writes — recording journal checkpoints live one level below
        // the exhibit directory — never update the exhibit directory's own
        // mtime, so fingerprint the first level of subdirectories as well.
        const children = await readdir(entryPath, {
          withFileTypes: true,
        }).catch(() => []);
        const nested = await Promise.all(
          children
            .filter(child => child.isDirectory())
            .map(child =>
              stat(path.join(entryPath, child.name))
                .then(result => `${entry.name}/${child.name}:${result.mtimeMs}`)
                .catch(() => `${entry.name}/${child.name}:missing`)
            )
        );
        return [own, ...nested].join(',');
      })
    );
    return parts.concat(stats.sort()).join('|');
  }
  // Original availability is not part of the discovery fingerprint: linked
  // originals live outside the store (including removable drives), and their
  // appearance, disappearance or replacement changes what scans can cite.
  // Revalidate existence, size and mtime — cheap parallel stats — so a
  // disconnected or restored drive flips results at the next request.
  private async originalsFingerprint(inventory: CompanionProjectFile[]) {
    const { stat } = await import('node:fs/promises');
    const paths: { id: string; original: string }[] = [];
    for (const row of inventory) {
      // The discovery row carries the original link as a non-enumerable
      // property so it never reaches a wire payload or shape assertion.
      const link = (row.discoveryFile as Record<string, unknown> | undefined)
        ?.originalLink as Record<string, unknown> | undefined;
      const candidate =
        link && typeof link.path === 'string' && path.isAbsolute(link.path)
          ? link.path
          : undefined;
      if (candidate) paths.push({ id: row.id, original: candidate });
    }
    const stats = await Promise.all(
      paths.map(async entry => {
        const result = await stat(entry.original).catch(() => null);
        return `${entry.id}:${result ? `${result.size}:${result.mtimeMs}` : 'missing'}`;
      })
    );
    return stats.sort().join('|');
  }
  private readonly scanCache = new Map<
    string,
    {
      fingerprint: string;
      revision: number;
      originals: string;
      result: Record<string, unknown>;
    }
  >();
  // Bounded: identifier searches key on the query text, so an unbounded map
  // would let a paired device grow desktop memory one result per query.
  private static readonly scanCacheEntries = 64;
  // Issue scans and identifier searches re-read every passage in the matter;
  // memoize the result until the discovery records or the workspace revision
  // change. The fingerprint costs single-digit milliseconds versus a scan
  // over hundreds of files.
  private async memoizedScan(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string,
    kind: string,
    query: string,
    compute: () => Promise<Record<string, unknown>>
  ) {
    const key = `${projectId}:${kind}:${query}`;
    const fingerprint = await this.discoveryFingerprint(projectId);
    // Scan results cite originals whose availability can change without any
    // store write, so validate the originals fingerprint as well. The
    // inventory itself is cached, making this a handful of parallel stats.
    const inventory = await this.fileInventory(snapshot, projectId);
    const originals = await this.originalsFingerprint(inventory);
    const cached = this.scanCache.get(key);
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      cached.revision === snapshot.revision &&
      cached.originals === originals
    ) {
      // Refresh recency so hot keys survive eviction.
      this.scanCache.delete(key);
      this.scanCache.set(key, cached);
      return cached.result;
    }
    const result = (await compute()) as Record<string, unknown>;
    this.scanCache.set(key, {
      fingerprint,
      revision: snapshot.revision,
      originals,
      result,
    });
    while (this.scanCache.size > OrdinCompanionServer.scanCacheEntries) {
      const oldest = this.scanCache.keys().next().value;
      if (oldest === undefined) break;
      this.scanCache.delete(oldest);
    }
    return result;
  }
  private async fileInventory(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string
  ) {
    const fingerprint = await this.discoveryFingerprint(projectId);
    const cached = this.inventoryCache.get(projectId);
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      cached.revision === snapshot.revision
    ) {
      const originals = await this.originalsFingerprint(cached.inventory);
      if (originals === cached.originals) return cached.inventory;
    }
    const discoveryFiles = (await this.options.discovery.list(
      projectId
    )) as unknown as Record<string, unknown>[];
    const inventory = projectFileInventory(
      snapshot.state,
      projectId,
      discoveryFiles
    );
    const originals = await this.originalsFingerprint(inventory);
    // Unknown projects answer 404 downstream; caching their empty inventory
    // would let a paired client grow desktop memory one entry per random id.
    if (findProject(snapshot.state, projectId)) {
      this.inventoryCache.delete(projectId);
      this.inventoryCache.set(projectId, {
        fingerprint,
        revision: snapshot.revision,
        originals,
        inventory,
      });
      // Bounded like the scan cache: desktop memory must not scale with the
      // number of distinct matters a client touches.
      while (this.inventoryCache.size > 32) {
        const oldest = this.inventoryCache.keys().next().value;
        if (oldest === undefined) break;
        this.inventoryCache.delete(oldest);
      }
    }
    return inventory;
  }
  private async resolveProjectFile(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string,
    fileId: string
  ) {
    this.requireProject(snapshot, projectId);
    this.requireFileId(fileId);
    const item = (await this.fileInventory(snapshot, projectId)).find(
      row => row.id === fileId
    );
    if (!item)
      throw notFound('The requested file was not found in this matter.');
    const discoveryId =
      typeof item.discoveryFile?.id === 'string'
        ? item.discoveryFile.id
        : undefined;
    return { item, discoveryId };
  }
  private async projectIssueScan(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string
  ) {
    this.requireProject(snapshot, projectId);
    const inventory = await this.fileInventory(snapshot, projectId);
    const findings = Array.isArray(
      (this.requireProject(snapshot, projectId) as { findings?: unknown })
        .findings
    )
      ? (
          this.requireProject(snapshot, projectId) as unknown as {
            findings: Record<string, unknown>[];
          }
        ).findings
      : [];
    const identified = findings.map(row => ({
      charge: typeof row.charge === 'string' ? row.charge : '',
      element: typeof row.element === 'string' ? row.element : '',
    }));
    const documents: ScanDocument[] = [];
    let partialFiles = 0;
    for (const row of inventory) {
      const discoveryId =
        typeof row.discoveryFile?.id === 'string'
          ? row.discoveryFile.id
          : undefined;
      const doc: ScanDocument = {
        id: row.id,
        name: typeof row.file.name === 'string' ? row.file.name : '',
        sha256:
          typeof row.discoveryFile?.sha256 === 'string'
            ? row.discoveryFile.sha256
            : undefined,
        passages: [],
      };
      documents.push(doc);
      if (discoveryId) {
        try {
          // Indexed-text exhibits (CSV, TSV, large TXT) keep no saved passages;
          // the desktop scan reads them through the text index with an empty
          // term list. Mirror that here so their evidence is scanned too.
          const indexedText = row.discoveryFile
            ? usesTextIndex(row.discoveryFile as never)
            : false;
          const content = indexedText
            ? await this.options.discovery.read(projectId, discoveryId, [])
            : await this.options.discovery.read(projectId, discoveryId);
          if (
            content.id !== discoveryId ||
            content.projectId !== projectId ||
            content.sourceStatus === 'failed' ||
            row.discoveryFile?.sourceStatus === 'failed'
          ) {
            doc.unreadable = true;
            partialFiles++;
            continue;
          }
          doc.passages = scanPassages(content.passages ?? []);
          if (
            indexedText ||
            content.sourceStatus === 'partial' ||
            (Array.isArray(content.coverageNotes) &&
              content.coverageNotes.length > 0)
          )
            partialFiles++;
        } catch {
          // A file whose original is unavailable or changed contributes no
          // passages and counts as partial, matching the desktop scan.
          doc.unreadable = true;
          partialFiles++;
        }
      }
    }
    return {
      candidates: scanForUnstatedIssues(documents, identified),
      inventoryFiles: documents.length,
      scannedFiles: documents.filter(doc => doc.passages.length).length,
      scannedPassages: documents.reduce((n, doc) => n + doc.passages.length, 0),
      partialFiles,
    };
  }
  // Full-text passage search across a matter's indexed files. Unlike the
  // workspace search (which scans at most 25 files once), this scans every
  // searchable file in the matter and returns the complete match list for the
  // caller to page through; the memoized scan makes repeat pages cheap.
  private async projectPassageSearch(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string,
    query: string
  ) {
    this.requireProject(snapshot, projectId);
    const inventory = await this.fileInventory(snapshot, projectId);
    const radius = 90;
    const perFileCap = 50;
    const items: Record<string, unknown>[] = [];
    let searched = 0;
    let failed = 0;
    let limited = false;

    // Case-insensitive matching must not case-fold the searched text: folding
    // can change string length (e.g. dotted capital I), which would shift every
    // later offset. A Unicode-aware regex over the original text keeps match
    // positions and lengths exact, and the match length comes from the match
    // itself rather than the query.
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, 'giu');
    const occurrences = (text: string) => {
      const ranges: [number, number][] = [];
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) && ranges.length < 200) {
        if (match[0].length === 0) break;
        ranges.push([match.index, match.index + match[0].length]);
      }
      return ranges;
    };
    const snippetWindow = (text: string, index: number, length: number) => {
      const start = Math.max(0, index - radius);
      const end = Math.min(text.length, index + length + radius);
      return (
        (start > 0 ? '\u2026' : '') +
        text.slice(start, end).replace(/\s+/g, ' ').trim() +
        (end < text.length ? '\u2026' : '')
      );
    };
    // Snippet windows are cut and cleaned before highlighting, so a query that
    // itself spans whitespace the cleanup would collapse can never re-highlight.
    // Collapse whitespace in the query the same way when re-scanning the snippet.
    const highlightsInWindow = (snippet: string) => {
      const collapsed = query.replace(/\s+/g, ' ');
      const folded = new RegExp(
        collapsed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'giu'
      );
      const ranges: [number, number][] = [];
      let match: RegExpExecArray | null;
      while ((match = folded.exec(snippet)) && ranges.length < 20) {
        if (match[0].length === 0) break;
        ranges.push([match.index, match.index + match[0].length]);
      }
      return ranges;
    };

    for (const row of inventory) {
      const discoveryId =
        typeof row.discoveryFile?.id === 'string' ? row.discoveryFile.id : undefined;
      if (!discoveryId) continue;
      const fileName = typeof row.file.name === 'string' ? row.file.name : '';
      let fileMatches = 0;
      let fileOverflow = false;
      if (usesTextIndex(row.discoveryFile as never)) {
        try {
          const found = (await this.options.discovery.findText(
            projectId, discoveryId, query
          )) as { matches?: { locator?: unknown; before?: unknown; text?: unknown; after?: unknown }[]; limited?: boolean };
          searched++;
          if (found.limited) limited = true;
          for (const match of found.matches ?? []) {
            if (fileMatches >= perFileCap) { fileOverflow = true; break; }
            if (typeof match.locator !== 'string' || typeof match.text !== 'string') continue;
            const snippet = matchSnippet(
              typeof match.before === 'string' ? match.before : '',
              match.text,
              typeof match.after === 'string' ? match.after : ''
            );
            items.push({
              fileId: row.id,
              fileName,
              locator: match.locator,
              snippet,
              highlights: highlightsInWindow(snippet),
            });
            fileMatches++;
          }
        } catch {
          failed++;
        }
        if (fileOverflow) limited = true;
        continue;
      }
      let passages;
      try {
        passages = (await this.options.discovery.read(projectId, discoveryId)).passages ?? [];
      } catch {
        failed++;
        continue;
      }
      searched++;
      for (const passage of passages) {
        if (fileMatches >= perFileCap) { fileOverflow = true; break; }
        if (typeof passage.locator !== 'string' || typeof passage.text !== 'string') continue;
        for (const [index, rangeEnd] of occurrences(passage.text)) {
          if (fileMatches >= perFileCap) { fileOverflow = true; break; }
          const snippet = snippetWindow(passage.text, index, rangeEnd - index);
          items.push({
            fileId: row.id,
            fileName,
            locator: passage.locator,
            snippet,
            highlights: highlightsInWindow(snippet),
          });
          fileMatches++;
        }
        if (fileOverflow) break;
      }
      if (fileOverflow) limited = true;
    }
    return { items, searched, failed, total: inventory.length, ...(limited ? { limited: true } : {}) };
  }

  private async projectIdentifierSearch(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string,
    url: URL
  ) {
    this.requireProject(snapshot, projectId);
    const raw = url.searchParams.get('q') ?? '';
    const query = parseIdentifier(raw);
    if (!query)
      throw badRequest(
        'q must be an identifier of at most 64 characters: letters, digits, separators -._/ and spaces.'
      );
    const inventory = await this.fileInventory(snapshot, projectId);
    const exact: unknown[] = [];
    const candidate: unknown[] = [];
    let searched = 0;
    let failed = 0;
    let limited = false;
    for (const row of inventory) {
      const discoveryId =
        typeof row.discoveryFile?.id === 'string'
          ? row.discoveryFile.id
          : undefined;
      if (!discoveryId) continue;
      const format =
        typeof row.discoveryFile?.sourceFormat === 'string'
          ? row.discoveryFile.sourceFormat
          : '';
      const source: IdentifierSource =
        format === 'pdf' ? 'pdf' : format === 'image' ? 'image' : 'other';
      // Indexed-text exhibits have no saved passages; the desktop searches
      // them through the text index in identifier mode. Mirror that here.
      if (usesTextIndex(row.discoveryFile as never)) {
        try {
          const found = (await this.options.discovery.findText(
            projectId,
            discoveryId,
            query,
            undefined,
            'identifier'
          )) as { value?: { matches?: unknown[] }; matches?: unknown[] };
          if (
            (found as { value?: { limited?: boolean } }).value?.limited ||
            (found as { limited?: boolean }).limited
          )
            limited = true;
          const matches = (found.value?.matches ?? found.matches ?? []) as {
            locator?: unknown;
            text?: unknown;
            before?: unknown;
            after?: unknown;
          }[];
          searched++;
          for (const match of matches) {
            if (
              typeof match.locator !== 'string' ||
              typeof match.text !== 'string'
            )
              continue;
            exact.push({
              fileId: row.id,
              fileName: typeof row.file.name === 'string' ? row.file.name : '',
              locator: match.locator,
              machineRead: false,
              before: match.before,
              text: match.text,
              after: match.after,
              kind: 'exact',
            });
          }
        } catch {
          failed++;
        }
        continue;
      }
      let passages;
      try {
        passages =
          (await this.options.discovery.read(projectId, discoveryId))
            .passages ?? [];
      } catch {
        failed++;
        continue;
      }
      let readable = false;
      for (const passage of passages) {
        if (
          typeof passage.locator !== 'string' ||
          typeof passage.text !== 'string'
        )
          continue;
        if (
          !readable &&
          !hasIdentifierText(
            { locator: passage.locator, text: passage.text },
            source
          )
        )
          continue;
        readable = true;
        for (const match of identifierMatches(
          passage as never,
          query,
          source
        )) {
          const hit = {
            fileId: row.id,
            fileName: typeof row.file.name === 'string' ? row.file.name : '',
            locator: match.locator,
            machineRead: match.machineRead,
            ...(match.unconfirmedSpeech ? { unconfirmedSpeech: true } : {}),
            before: match.before,
            text: match.text,
            after: match.after,
            kind: match.kind,
          };
          (match.kind === 'exact' ? exact : candidate).push(hit);
        }
      }
      if (readable) searched++;
    }
    return {
      query,
      exact,
      candidate,
      searched,
      failed,
      total: inventory.length,
      ...(limited ? { limited: true } : {}),
    };
  }
  private async completePairing(
    request: IncomingMessage,
    response: ServerResponse
  ) {
    if (request.method !== 'POST') throw notFound();
    const retryAfter = hitRateLimit(
      this.pairingRateLimits,
      sourceAddress(request),
      10,
      60_000
    );
    if (retryAfter) {
      response.setHeader('Retry-After', retryAfter);
      throw new CompanionHttpError(
        429,
        'rate_limited',
        'Too many pairing attempts. Wait before trying again.',
        true
      );
    }
    const { value: body } = await readJsonBody(request, pairingBodyBytes);
    const session = this.activePairing();
    if (!session || body.pairingId !== session.id)
      throw new CompanionHttpError(
        410,
        'pairing_expired',
        'Start a new pairing session at the desktop.'
      );
    if (!validSecret(body.secret) || !safeEqual(body.secret, session.secret)) {
      const failureRetryAfter = hitRateLimit(
        this.pairingFailureLimits,
        sourceAddress(request),
        5,
        pairingLifetimeMs
      );
      if (failureRetryAfter) {
        response.setHeader('Retry-After', failureRetryAfter);
        throw new CompanionHttpError(
          429,
          'rate_limited',
          'Too many pairing attempts from this network address. Wait before trying again.',
          true
        );
      }
      throw new CompanionHttpError(
        403,
        'pairing_rejected',
        'The pairing secret did not match the desktop pairing session.'
      );
    }
    this.pairingFailureLimits.delete(sourceAddress(request));
    const device = body.device as Record<string, unknown> | undefined;
    if (
      !device ||
      typeof device !== 'object' ||
      !boundedText(device.name, 120) ||
      device.platform !== 'ios' ||
      (device.model !== undefined && !boundedText(device.model, 120, false)) ||
      !boundedText(device.appVersion, 40)
    )
      throw badRequest('The pairing device description is invalid.');
    this.pairing = undefined;
    const issued = await this.options.devices.issue({
      name: device.name.trim(),
      platform: 'ios',
      ...(typeof device.model === 'string' && device.model.trim()
        ? { model: device.model }
        : {}),
      appVersion: device.appVersion,
    });
    writeJson(response, 201, {
      protocol: protocolVersion,
      deviceId: issued.device.id,
      accessToken: issued.accessToken,
      scopes: issued.device.scopes ?? ['companion.read'],
      desktop: {
        name: this.options.desktopName,
        app: 'Ordin',
        appVersion: this.options.appVersion,
      },
      serverTime: Date.now(),
    });
  }
  private async readPassages(
    snapshot: CompanionWorkspaceSnapshot,
    projectId: string,
    fileId: string,
    url: URL
  ) {
    const resolved = await this.resolveProjectFile(snapshot, projectId, fileId);
    if (!resolved.discoveryId)
      throw new CompanionHttpError(
        410,
        'original_unavailable',
        'The original exhibit is unavailable at the desktop.'
      );
    const discoveryId = resolved.discoveryId;
    const { offset, limit } = pagination(url);
    let file;
    try {
      file = await this.options.discovery.getFile(projectId, discoveryId);
    } catch (error) {
      if (missingDiscoverySource(error))
        throw notFound('The requested file was not found in this matter.');
      throw error;
    }
    const publicFile = {
      ...file,
      ...resolved.item.file,
      id: fileId,
      projectId,
    };
    if (usesTextIndex(file)) {
      const batch = await this.options.discovery.textPages(
        projectId,
        discoveryId,
        offset,
        limit
      );
      const indexedFile = await this.options.discovery.getFile(
        projectId,
        discoveryId
      );
      return {
        file: sanitizeFile({
          ...indexedFile,
          ...publicFile,
          id: fileId,
          projectId,
        } as DiscoveryFile),
        items: batch.items.map(passage => ({
          kind: 'text' as const,
          locator: passage.locator,
          text: passage.text,
        })),
        offset,
        limit,
        total: batch.total,
        coverageNotes: indexedFile.coverageNotes ?? [],
        pdfCoverage: null,
        textLocations: batch.total,
        snapshot: snapshotInfo(snapshot),
      };
    }
    let content;
    try {
      content = await this.options.discovery.read(projectId, discoveryId);
    } catch (error) {
      if (!unavailableForPassageRead(error)) throw error;
      content = { passages: [] };
    }
    const passages = content.passages.map(passage => ({
      kind: 'text' as const,
      ...passage,
    }));
    return {
      file: sanitizeFile(publicFile as DiscoveryFile),
      ...page(passages, offset, limit),
      coverageNotes: content.coverageNotes ?? [],
      pdfCoverage: content.pdfCoverage ?? null,
      textLocations: content.textLocations ?? null,
      snapshot: snapshotInfo(snapshot),
    };
  }
  private async searchWorkspace(
    snapshot: CompanionWorkspaceSnapshot,
    url: URL
  ) {
    const rawQuery = url.searchParams.get('q');
    const query = rawQuery?.trim() ?? '';
    if (!query) throw badRequest('A non-empty search query is required.');
    if (unicodeLength(query) > 240)
      throw badRequest('The search query is limited to 240 characters.');
    const normalizedQuery = query.toLowerCase();
    const types = parseSearchTypes(url);
    const limit = searchLimit(url);
    const state = snapshot.state;
    const projectsById = new Map(
      state.projects.map(project => [project.id, project] as const)
    );
    const projectName = (projectId: unknown) => {
      const project =
        typeof projectId === 'string' ? projectsById.get(projectId) : undefined;
      return typeof project?.name === 'string' ? project.name : undefined;
    };
    const items: Record<string, unknown>[] = [];
    let total = 0;
    const add = (item: Record<string, unknown>) => {
      total++;
      if (items.length < limit) items.push(item);
    };

    if (types.has('projects')) {
      for (const project of state.projects) {
        const snippet = valueSnippet(project, normalizedQuery);
        if (!snippet) continue;
        const name =
          typeof project.name === 'string' ? project.name : 'Untitled matter';
        add({
          type: 'project',
          id: project.id,
          projectId: project.id,
          projectName: name,
          title: name,
          snippet,
          ...updatedField(project),
        });
      }
    }

    if (types.has('threads')) {
      for (const thread of state.threads) {
        const snippet = valueSnippet(thread, normalizedQuery);
        if (!snippet) continue;
        add({
          type: 'thread',
          id: thread.id,
          threadId: thread.id,
          ...(typeof thread.projectId === 'string'
            ? { projectId: thread.projectId }
            : {}),
          ...(projectName(thread.projectId)
            ? { projectName: projectName(thread.projectId) }
            : {}),
          title:
            typeof thread.title === 'string' && thread.title.trim()
              ? thread.title
              : 'Untitled conversation',
          snippet,
          ...updatedField(thread),
        });
      }
    }

    if (types.has('reviews')) {
      for (const review of state.reviews) {
        const snippet = valueSnippet(review, normalizedQuery);
        if (!snippet) continue;
        add({
          type: 'review',
          id: review.id,
          reviewId: review.id,
          ...(typeof review.projectId === 'string'
            ? { projectId: review.projectId }
            : {}),
          ...(projectName(review.projectId)
            ? { projectName: projectName(review.projectId) }
            : {}),
          title:
            typeof review.name === 'string' && review.name.trim()
              ? review.name
              : 'Untitled review',
          snippet,
          ...updatedField(review),
        });
      }
    }

    const projectFiles: {
      project: Record<string, unknown> & { id: string };
      file: Record<string, unknown> & { id: string };
      discoveryId?: string;
    }[] = [];
    if (types.has('files') || types.has('passages')) {
      for (const project of state.projects) {
        for (const row of await this.fileInventory(snapshot, project.id))
          projectFiles.push({
            project,
            file: row.file as Record<string, unknown> & { id: string },
            ...(typeof row.discoveryFile?.id === 'string'
              ? { discoveryId: row.discoveryFile.id }
              : {}),
          });
      }
      projectFiles.sort((a, b) => {
        const first =
          typeof a.file.updatedAt === 'number' ? a.file.updatedAt : 0;
        const second =
          typeof b.file.updatedAt === 'number' ? b.file.updatedAt : 0;
        return second - first || a.file.id.localeCompare(b.file.id);
      });
    }

    if (types.has('files')) {
      for (const { project, file } of projectFiles) {
        const candidates = [
          file.name,
          file.sha256,
          file.bates,
          file.productionId,
          file.productionName,
          ...(Array.isArray(file.coverageNotes) ? file.coverageNotes : []),
        ].filter((value): value is string => typeof value === 'string');
        const snippet = firstSnippet(candidates, normalizedQuery);
        if (!snippet) continue;
        const name =
          typeof project.name === 'string' ? project.name : undefined;
        add({
          type: 'file',
          id: file.id,
          fileId: file.id,
          fileName: file.name,
          projectId: project.id,
          ...(name ? { projectName: name } : {}),
          title: file.name,
          snippet,
          updatedAt: file.updatedAt,
        });
      }
    }

    const passageFiles = projectFiles.filter(
      ({ file, discoveryId }) =>
        discoveryId &&
        ((typeof file.passageCount === 'number' && file.passageCount !== 0) ||
          usesTextIndex(file as DiscoveryFile))
    );
    let passageFilesSearched = 0;
    let passageMatchLimited = false;
    if (types.has('passages')) {
      for (const { project, file, discoveryId } of passageFiles.slice(0, 25)) {
        if (!discoveryId) continue;
        const name =
          typeof project.name === 'string' ? project.name : undefined;
        if (usesTextIndex(file as DiscoveryFile)) {
          let found;
          try {
            found = await this.options.discovery.findText(
              project.id,
              discoveryId,
              query
            );
          } catch {
            continue;
          }
          passageFilesSearched++;
          passageMatchLimited ||= found.limited;
          found.matches.forEach((match, index) => {
            add({
              type: 'passage',
              id: `${file.id}:text:${index}`,
              projectId: project.id,
              ...(name ? { projectName: name } : {}),
              title: `${file.name} — ${match.locator}`,
              snippet: matchSnippet(match.before, match.text, match.after),
              updatedAt: file.updatedAt,
              fileId: file.id,
              fileName: file.name,
              locator: match.locator,
            });
          });
          continue;
        }
        let content;
        try {
          content = await this.options.discovery.read(project.id, discoveryId);
        } catch {
          continue;
        }
        passageFilesSearched++;
        content.passages.forEach((passage, index) => {
          const snippet = snippetAround(passage.text, normalizedQuery);
          if (!snippet) return;
          add({
            type: 'passage',
            id: `${file.id}:${index}`,
            projectId: project.id,
            ...(name ? { projectName: name } : {}),
            title: `${file.name} — ${passage.locator}`,
            snippet,
            updatedAt: file.updatedAt,
            fileId: file.id,
            fileName: file.name,
            locator: passage.locator,
          });
        });
      }
    }
    const passageFilesSkipped = types.has('passages')
      ? passageFiles.length - passageFilesSearched
      : 0;
    return {
      query,
      types: searchTypes.filter(type => types.has(type)),
      items,
      limit,
      total,
      truncated:
        total > items.length || passageFilesSkipped > 0 || passageMatchLimited,
      coverage: {
        projects: state.projects.length,
        threads: types.has('threads') ? state.threads.length : 0,
        reviews: types.has('reviews') ? state.reviews.length : 0,
        files: projectFiles.length,
        passageFilesConsidered: types.has('passages') ? passageFiles.length : 0,
        passageFilesSearched,
        passageFilesSkipped,
      },
      snapshot: snapshotInfo(snapshot),
    };
  }
  private async streamOriginal(
    request: IncomingMessage,
    response: ServerResponse,
    projectId: string,
    fileId: string
  ) {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw notFound();
    const originalError = (error: unknown) => {
      const state = (error as { state?: unknown }).state;
      if (state === 'changed')
        return new CompanionHttpError(
          409,
          'original_changed',
          'The original exhibit changed since import.'
        );
      return new CompanionHttpError(
        410,
        'original_unavailable',
        'The original exhibit is unavailable at the desktop.'
      );
    };
    const snapshot = await this.workspace();
    const resolved = await this.resolveProjectFile(snapshot, projectId, fileId);
    if (!resolved.discoveryId)
      throw new CompanionHttpError(
        410,
        'original_unavailable',
        'The original exhibit is unavailable at the desktop.'
      );
    let original;
    try {
      original = await this.options.discovery.openOriginal(
        projectId,
        resolved.discoveryId,
        true,
        // Range streaming reopens the original on every chunk; the
        // fingerprint-validated digest cache keeps playback of large
        // recordings fast while edits still bust the fingerprint.
        true
      );
    } catch (error) {
      throw originalError(error);
    }
    const closeOriginal = () => {
      void original.handle.close().catch(() => {});
    };
    try {
      await original.checkLink();
    } catch (error) {
      closeOriginal();
      throw originalError(error);
    }
    const size = original.size;
    const etag = original.file.sha256 ? `"${original.file.sha256}"` : undefined;
    const headers: Record<string, string | number> = {
      'content-type': mimeType(original.file.name),
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'content-disposition': contentDisposition(original.file.name),
    };
    if (etag) headers.etag = etag;
    if (etag && request.headers['if-none-match'] === etag) {
      closeOriginal();
      response.writeHead(304, headers);
      response.end();
      return;
    }
    let start = 0;
    let end = Math.max(0, size - 1);
    let partial = false;
    const range = request.headers.range;
    if (range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) {
        closeOriginal();
        response.writeHead(416, {
          ...headers,
          'content-range': `bytes */${size}`,
          'content-length': 0,
        });
        response.end();
        return;
      }
      if (!match[1]) {
        const suffix = Number(match[2]);
        if (!Number.isSafeInteger(suffix) || suffix < 1) {
          closeOriginal();
          response.writeHead(416, {
            ...headers,
            'content-range': `bytes */${size}`,
            'content-length': 0,
          });
          response.end();
          return;
        }
        start = Math.max(0, size - suffix);
      } else {
        start = Number(match[1]);
      }
      end =
        match[2] && match[1] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start >= size ||
        end < start
      ) {
        closeOriginal();
        response.writeHead(416, {
          ...headers,
          'content-range': `bytes */${size}`,
          'content-length': 0,
        });
        response.end();
        return;
      }
      partial = true;
    }
    const length = size === 0 ? 0 : end - start + 1;
    if (partial) headers['content-range'] = `bytes ${start}-${end}/${size}`;
    headers['content-length'] = length;
    response.writeHead(partial ? 206 : 200, headers);
    if (request.method === 'HEAD' || length === 0) {
      closeOriginal();
      response.end();
      return;
    }
    let stream: ReadStream;
    try {
      stream = original.handle.createReadStream({ start, end });
    } catch (error) {
      closeOriginal();
      throw error;
    }
    response.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    if (response.writableEnded) return;
    if (!this.port || !validHostHeader(request.headers.host, this.hosts()))
      throw badRequest('The companion request Host header is invalid.');
    prepareCompanionResponse(request, response);
    const url = new URL(request.url ?? '/', 'https://ordin-companion.local');
    const parts = decodePathParts(url.pathname);
    if (
      parts.length === 3 &&
      parts[0] === 'v1' &&
      parts[1] === 'pair' &&
      parts[2] === 'complete'
    ) {
      await this.completePairing(request, response);
      return;
    }
    const device = await this.authenticate(request);
    await this.options.presence?.admit(device.id, sourceAddress(request));
    const conditionalRead =
      parts[0] === 'v1' &&
      (parts[1] === 'projects' ||
        parts[1] === 'reviews' ||
        parts[1] === 'threads' ||
        parts[1] === 'chats' ||
        parts[1] === 'search') &&
      !parts.includes('original') &&
      !parts.includes('files');
    if (
      conditionalRead &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const stored = await this.workspace();
      // Scan results depend on the originals' bytes, which can change on
      // disk without any workspace edit — a revision-only ETag would keep
      // the phone on stale results with a 304. Fold the discovery and
      // originals fingerprints into the tag for those reads.
      const scanRead =
        parts.length === 4 &&
        parts[1] === 'projects' &&
        (parts[3] === 'issue-scan' || parts[3] === 'identifier-search' || parts[3] === 'passage-search');
      let suffix: string | undefined;
      if (scanRead) {
        try {
          const fingerprint = await this.discoveryFingerprint(parts[2]);
          const inventory = await this.fileInventory(stored, parts[2]);
          const originals = await this.originalsFingerprint(inventory);
          suffix = `scan-${createHash('sha256')
            .update(fingerprint)
            .update(originals)
            .digest('hex')
            .slice(0, 16)}`;
        } catch {
          // Unknown or unreadable project: the endpoint itself answers 404.
        }
      }
      // Thread listings carry live run markers, which start and stop without
      // a workspace edit — fold the active-run set into the tag so a run
      // starting or finishing never answers 304 with a stale marker.
      const threadRead =
        parts.length >= 2 &&
        (parts[1] === 'threads' ||
          parts[1] === 'chats' ||
          (parts.length === 4 && parts[1] === 'projects' && parts[3] === 'threads'));
      if (threadRead) {
        const active = this.options.runs?.activeByThread();
        if (active && active.size > 0) {
          const hash = createHash('sha256');
          for (const [threadId, run] of [...active].sort((a, b) => a[0].localeCompare(b[0])))
            hash.update(threadId).update(run.id).update(run.status);
          suffix = `${suffix ? `${suffix}-` : ''}runs-${hash.digest('hex').slice(0, 16)}`;
        }
      }
      const etag = setCompanionRevisionEtag(response, stored.revision, suffix);
      const candidates = new Set(
        String(request.headers['if-none-match'] ?? '')
          .split(',')
          .map(item => item.trim())
      );
      if (candidates.has(etag) || candidates.has('*')) {
        response.writeHead(304, {
          etag,
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }
    }
    if (parts.length === 2 && parts[0] === 'v2' && parts[1] === 'bootstrap') {
      if (request.method !== 'GET' && request.method !== 'HEAD')
        throw notFound();
      const stored = await this.workspace();
      const etag = setCompanionRevisionEtag(response, stored.revision);
      const candidates = new Set(
        String(request.headers['if-none-match'] ?? '')
          .split(',')
          .map(item => item.trim())
      );
      if (candidates.has(etag) || candidates.has('*')) {
        response.writeHead(304, {
          etag,
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }
      writeJson(response, 200, await this.bootstrapBody(stored, url, device));
      return;
    }
    if (
      await handleCompanionV2(request, response, parts, url, device, {
        discovery: this.options.discovery,
        commands: this.options.commands,
        idempotency: this.options.idempotency,
        runs: this.options.runs,
        artifacts: this.options.artifacts,
        activity: this.options.activity,
        captureUploads: this.options.captureUploads,
        modelSettings: this.options.modelSettings,
        presentation: this.options.presentation,
        workspace: () => this.workspace(),
        observeWorkspace: snapshot => this.observeWorkspace(snapshot),
        changesSince: (sinceRevision, currentRevision, sinceRunSequence) => {
          const feed = this.changeFeed.since(sinceRevision, currentRevision);
          const completions =
            this.changeFeed.runCompletionsSince(sinceRunSequence);
          return {
            ...feed,
            completedRuns: completions.completedRuns,
            runSequence: completions.runSequence,
            runsTruncated: completions.truncated,
          };
        },
        waitForWorkspaceChange: timeoutMs =>
          this.waitForWorkspaceChange(timeoutMs),
        noteRunCommitted: (runId, revision) =>
          this.changeFeed.noteRun(runId, revision),
        noteRunFinished: (run, metadata) =>
          this.changeFeed.noteRunFinished(run, metadata),
        revalidateDevice: async () => {
          const token = bearerToken(request);
          if (!token) return undefined;
          const result = await this.options.devices.authenticate(token);
          if (!result || result.revoked) return undefined;
          await this.options.presence?.throwIfPaused();
          return result.device;
        },
      })
    )
      return;
    if (parts[0] !== 'v1') throw notFound();
    if (request.method !== 'GET' && request.method !== 'HEAD') throw notFound();

    const snapshot = await this.workspace();
    const base = {
      snapshot: snapshotInfo(snapshot),
    };
    if (parts.length === 2 && parts[1] === 'status') {
      writeJson(response, 200, this.statusBody(snapshot));
      return;
    }
    if (parts.length === 2 && parts[1] === 'workspace') {
      writeJson(response, 200, {
        ...workspaceSummary(snapshot.state),
        ...base,
      });
      return;
    }
    if (parts.length === 2 && parts[1] === 'search') {
      writeJson(response, 200, await this.searchWorkspace(snapshot, url));
      return;
    }
    if (
      parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'issue-scan'
    ) {
      writeJson(response, 200, {
        ...(await this.memoizedScan(snapshot, parts[2], 'issue-scan', '', () =>
          this.projectIssueScan(snapshot, parts[2])
        )),
        ...base,
      });
      return;
    }
    if (
      parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'passage-search'
    ) {
      const query = (url.searchParams.get('q') ?? '').trim();
      if (!query) throw badRequest('A non-empty search query is required.');
      if (query.length > 200)
        throw badRequest('The search query is limited to 200 characters.');
      const scan = (await this.memoizedScan(snapshot, parts[2], 'passage-search', query, () =>
        this.projectPassageSearch(snapshot, parts[2], query)
      )) as { items?: unknown[]; searched?: number; failed?: number; total?: number; limited?: boolean };
      const { offset, limit } = pagination(url);
      const all = scan.items ?? [];
      writeJson(response, 200, {
        query,
        projectId: parts[2],
        items: all.slice(offset, offset + limit),
        total: all.length,
        offset,
        limit,
        hasMore: offset + limit < all.length,
        searched: scan.searched ?? 0,
        failed: scan.failed ?? 0,
        files: scan.total ?? 0,
        ...(scan.limited ? { limited: true } : {}),
        ...base,
      });
      return;
    }
    if (
      parts.length === 2 &&
      parts[1] === 'passage-search'
    ) {
      const query = (url.searchParams.get('q') ?? '').trim();
      if (!query) throw badRequest('A non-empty search query is required.');
      if (query.length > 200)
        throw badRequest('The search query is limited to 200 characters.');
      const { offset, limit } = pagination(url);
      type Scan = { items?: Record<string, unknown>[]; searched?: number; failed?: number; limited?: boolean };
      const combined: Record<string, unknown>[] = [];
      let searched = 0;
      let failed = 0;
      let limitedScan = false;
      for (const project of snapshot.state.projects) {
        const scan = (await this.memoizedScan(snapshot, project.id, 'passage-search', query, () =>
          this.projectPassageSearch(snapshot, project.id, query)
        )) as Scan;
        searched += scan.searched ?? 0;
        failed += scan.failed ?? 0;
        limitedScan ||= scan.limited === true;
        const projectName = typeof project.name === 'string' ? project.name : undefined;
        for (const item of scan.items ?? []) {
          combined.push({ ...item, projectId: project.id, ...(projectName ? { projectName } : {}) });
        }
      }
      writeJson(response, 200, {
        query,
        items: combined.slice(offset, offset + limit),
        total: combined.length,
        offset,
        limit,
        hasMore: offset + limit < combined.length,
        searched,
        failed,
        ...(limitedScan ? { limited: true } : {}),
        ...base,
      });
      return;
    }
    if (
      parts.length === 4 &&
      parts[1] === 'projects' &&
      parts[3] === 'identifier-search'
    ) {
      writeJson(response, 200, {
        ...(await this.memoizedScan(
          snapshot,
          parts[2],
          'identifier-search',
          url.searchParams.get('q') ?? '',
          () => this.projectIdentifierSearch(snapshot, parts[2], url)
        )),
        ...base,
      });
      return;
    }
    if (parts.length === 2 && parts[1] === 'threads') {
      const scope = url.searchParams.get('scope');
      if (scope !== null && scope !== 'personal' && scope !== 'all')
        throw badRequest('Invalid thread scope.');
      const threads =
        scope === 'personal'
          ? snapshot.state.threads.filter(thread => !thread.projectId)
          : snapshot.state.threads;
      const { offset, limit } = pagination(url);
      writeJson(response, 200, {
        ...page(
          this.withRunActivity(threadSummaries({ ...snapshot.state, threads })),
          offset,
          limit
        ),
        ...base,
      });
      return;
    }
    if (parts.length === 2 && parts[1] === 'projects') {
      const { offset, limit } = pagination(url);
      writeJson(response, 200, {
        ...page(projectSummaries(snapshot.state), offset, limit),
        ...base,
      });
      return;
    }
    if (parts.length >= 3 && parts[1] === 'projects') {
      const projectId = parts[2];
      const project = this.requireProject(snapshot, projectId);
      if (parts.length === 3) {
        const inventory = await this.fileInventory(snapshot, projectId);
        writeJson(response, 200, {
          ...projectDetail(
            project,
            inventory.map(row => row.file)
          ),
          ...base,
        });
        return;
      }
      if (parts.length === 4 && parts[3] === 'draft') {
        const { offset, limit } = pagination(url);
        writeJson(response, 200, {
          ...projectDraftDocument(project, snapshot.state, offset, limit),
          ...base,
        });
        return;
      }
      if (parts.length === 4 && parts[3] === 'threads') {
        const { offset, limit } = pagination(url);
        writeJson(response, 200, {
          ...page(
            citationsOut(
              this.withRunActivity(threadSummaries(snapshot.state, projectId))
            ),
            offset,
            limit
          ),
          ...base,
        });
        return;
      }
      if (parts.length === 4 && parts[3] === 'reviews') {
        const { offset, limit } = pagination(url);
        writeJson(response, 200, {
          ...page(
            citationsOut(
              projectReviews(snapshot.state, projectId).map(review =>
                reviewCellsOut(review)
              )
            ),
            offset,
            limit
          ),
          ...base,
        });
        return;
      }
      if (parts.length === 4 && parts[3] === 'files') {
        const inventory = await this.fileInventory(snapshot, projectId);
        const folders = projectFolderRecords(project);
        const marks = Array.isArray(project.evidenceMarks)
          ? project.evidenceMarks
          : [];
        const files = inventory.map(row => {
          const folder = folders.find(
            folder =>
              folder &&
              typeof folder === 'object' &&
              Array.isArray((folder as { fileIds?: unknown }).fileIds) &&
              (folder as { fileIds: unknown[] }).fileIds.includes(row.id)
          ) as Record<string, unknown> | undefined;
          return {
            ...row.file,
            folder: folder ? { id: folder.id, name: folder.name } : null,
            evidenceMarks: marks.filter(
              mark =>
                mark &&
                typeof mark === 'object' &&
                (mark as { fileId?: unknown }).fileId === row.id
            ),
          };
        });
        const { offset, limit } = pagination(url);
        writeJson(response, 200, {
          ...page(files, offset, limit),
          ...base,
        });
        return;
      }
      if (
        parts.length === 6 &&
        parts[3] === 'files' &&
        parts[5] === 'passages'
      ) {
        writeJson(
          response,
          200,
          await this.readPassages(snapshot, projectId, parts[4], url)
        );
        return;
      }
      if (
        parts.length === 6 &&
        parts[3] === 'files' &&
        parts[5] === 'original'
      ) {
        await this.streamOriginal(request, response, projectId, parts[4]);
        return;
      }
    }
    if (
      parts.length === 3 &&
      (parts[1] === 'threads' || parts[1] === 'chats')
    ) {
      const thread = findThread(snapshot.state, parts[2]);
      if (!thread) throw notFound('The requested conversation was not found.');
      const since = url.searchParams.get('sinceMessageId');
      const latestRaw = url.searchParams.get('latest');
      if (latestRaw !== null && !['true', 'false'].includes(latestRaw))
        throw badRequest('Invalid latest value.');
      const limit = pagination(url).limit;
      const offset =
        latestRaw === 'true' || since !== null ? 0 : pagination(url).offset;
      writeJson(response, 200, {
        ...this.threadReadBody(thread, {
          offset,
          limit,
          latest: latestRaw === 'true',
          sinceMessageId: since,
        }),
        ...base,
      });
      return;
    }
    if (parts.length === 3 && parts[1] === 'reviews') {
      const review = findReview(snapshot.state, parts[2]);
      if (!review) throw notFound('The requested review was not found.');
      writeJson(response, 200, {
        ...citationsOut(reviewCellsOut(review)),
        ...base,
      });
      return;
    }
    if (parts.length === 2 && parts[1] === 'workflows') {
      const { offset, limit } = pagination(url);
      writeJson(response, 200, {
        ...page(workflowSummaries(snapshot.state), offset, limit),
        ...base,
      });
      return;
    }
    throw notFound();
  }
}
