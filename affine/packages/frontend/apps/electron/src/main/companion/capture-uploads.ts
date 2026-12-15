import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteTextDurable } from '../workspace-store';
import { badRequest, CompanionHttpError, notFound } from './http';
import { unicodeLength } from './unicode';

export const CAPTURE_CHUNK_BYTES = 1024 * 1024;
export const CAPTURE_MAX_FILE_BYTES = 500 * 1024 * 1024;
export const CAPTURE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const CAPTURE_MAX_OPEN_PER_DEVICE = 5;
export const CAPTURE_MAX_OPEN_BYTES_PER_DEVICE = 500 * 1024 * 1024;
export const CAPTURE_MAX_OPEN_TOTAL = 50;
export const CAPTURE_MAX_OPEN_BYTES_TOTAL = 2 * 1024 * 1024 * 1024;

const registryVersion = 1;
const expiredRetentionMs = 24 * 60 * 60 * 1000;
const sha256Pattern = /^[0-9a-f]{64}$/;
const uploadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const allowedExtensions = new Set([
  'pdf',
  'docx',
  'xlsx',
  'xlsm',
  'txt',
  'md',
  'csv',
  'tsv',
  'log',
  'vtt',
  'srt',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'heic',
  'heif',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac',
  'mp4',
  'mov',
  'webm',
]);
const windowsReservedNames = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

export type CaptureUploadMetadata = {
  fileName: string;
  mediaType?: string;
  bytes: number;
  sha256: string;
};
export type CaptureUploadRecord = CaptureUploadMetadata & {
  id: string;
  deviceId: string;
  projectId: string;
  chunkBytes: number;
  chunkCount: number;
  receivedChunks: number[];
  status: 'receiving' | 'completed' | 'expired';
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  completedFile?: Record<string, unknown>;
};
type RegistryFile = {
  version: typeof registryVersion;
  uploads: CaptureUploadRecord[];
};

function validMediaType(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 120 &&
    /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,79}$/.test(
      value
    )
  );
}
function hasControlCharacter(value: string) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function validFileName(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    unicodeLength(value) > 180 ||
    /[<>:"/\\|?*]/.test(value) ||
    hasControlCharacter(value) ||
    value.endsWith('.')
  )
    return false;
  const stem = value.replace(/\.[^.]+$/, '').toLowerCase();
  if (windowsReservedNames.has(stem)) return false;
  const extension = value.toLowerCase().split('.').pop() ?? '';
  return value.includes('.') && allowedExtensions.has(extension);
}
function validCompletedFile(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validRecord(value: unknown): value is CaptureUploadRecord {
  const row = value as CaptureUploadRecord;
  return (
    !!row &&
    typeof row === 'object' &&
    uploadIdPattern.test(row.id) &&
    typeof row.deviceId === 'string' &&
    row.deviceId.length <= 128 &&
    typeof row.projectId === 'string' &&
    row.projectId.length <= 256 &&
    validFileName(row.fileName) &&
    (row.mediaType === undefined || validMediaType(row.mediaType)) &&
    Number.isSafeInteger(row.bytes) &&
    row.bytes > 0 &&
    row.bytes <= CAPTURE_MAX_FILE_BYTES &&
    sha256Pattern.test(row.sha256) &&
    row.chunkBytes === CAPTURE_CHUNK_BYTES &&
    Number.isSafeInteger(row.chunkCount) &&
    row.chunkCount >= 1 &&
    row.chunkCount <= Math.ceil(CAPTURE_MAX_FILE_BYTES / CAPTURE_CHUNK_BYTES) &&
    Array.isArray(row.receivedChunks) &&
    row.receivedChunks.every(
      index =>
        Number.isSafeInteger(index) && index >= 0 && index < row.chunkCount
    ) &&
    ['receiving', 'completed', 'expired'].includes(row.status) &&
    Number.isFinite(row.createdAt) &&
    Number.isFinite(row.updatedAt) &&
    Number.isFinite(row.expiresAt) &&
    (row.completedFile === undefined || validCompletedFile(row.completedFile))
  );
}

export function validateCaptureUploadMetadata(
  value: unknown
): CaptureUploadMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw badRequest('The capture upload body must be an object.');
  const row = value as Record<string, unknown>;
  if (!validFileName(row.fileName))
    throw badRequest(
      'fileName must be a portable document, image, audio, or video file name of at most 180 characters.'
    );
  if (row.mediaType !== undefined && !validMediaType(row.mediaType))
    throw badRequest('mediaType must be a valid MIME type.');
  if (
    typeof row.bytes !== 'number' ||
    !Number.isSafeInteger(row.bytes) ||
    row.bytes < 1 ||
    row.bytes > CAPTURE_MAX_FILE_BYTES
  )
    throw badRequest(
      `bytes must be an integer from 1 through ${CAPTURE_MAX_FILE_BYTES}.`
    );
  if (typeof row.sha256 !== 'string' || !sha256Pattern.test(row.sha256))
    throw badRequest(
      'sha256 must be the lowercase hex SHA-256 of the complete file.'
    );
  return {
    fileName: row.fileName,
    ...(row.mediaType !== undefined
      ? { mediaType: row.mediaType as string }
      : {}),
    bytes: row.bytes,
    sha256: row.sha256,
  };
}

function publicUpload(row: CaptureUploadRecord) {
  const { deviceId: _deviceId, completedFile: _completedFile, ...upload } = row;
  return { ...upload, receivedChunks: [...row.receivedChunks] };
}

export class CompanionCaptureUploadStore {
  private uploads = new Map<string, CaptureUploadRecord>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private orphanedStagingPruned = false;
  private readonly pruneTimer: NodeJS.Timeout;
  constructor(private readonly root: string) {
    // Expiry is lazy at request time as well, but abandoned staging must not
    // depend on a future upload request before its disk bytes are reclaimed.
    this.pruneTimer = setInterval(
      () => void this.pruneExpired().catch(() => {}),
      60 * 60 * 1000
    );
    this.pruneTimer.unref();
    void this.pruneExpired().catch(() => {});
  }

  private registryFile() {
    return path.join(this.root, 'capture-uploads.json');
  }
  private incompleteRoot() {
    return path.join(this.root, 'incomplete');
  }
  private importedRoot() {
    return path.join(this.root, 'imported');
  }
  private stagingDirectory(id: string) {
    return path.join(this.incompleteRoot(), id);
  }
  private chunkPath(id: string, index: number) {
    return path.join(this.stagingDirectory(id), `${index}.chunk`);
  }
  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private write() {
    const stored: RegistryFile = {
      version: registryVersion,
      uploads: [...this.uploads.values()].sort(
        (a, b) => a.createdAt - b.createdAt
      ),
    };
    return atomicWriteTextDurable(this.registryFile(), JSON.stringify(stored));
  }
  async load() {
    if (this.loaded) return;
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(this.incompleteRoot(), { recursive: true, mode: 0o700 });
    await mkdir(this.importedRoot(), { recursive: true, mode: 0o700 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.registryFile(), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        this.loaded = true;
        return;
      }
      throw error;
    }
    const row = parsed as RegistryFile;
    if (
      !row ||
      typeof row !== 'object' ||
      row.version !== registryVersion ||
      !Array.isArray(row.uploads) ||
      !row.uploads.every(validRecord)
    )
      throw new Error('The companion capture upload registry is damaged.');
    this.uploads = new Map(row.uploads.map(upload => [upload.id, upload]));
    this.loaded = true;
  }
  private async pruneOrphanedStaging() {
    if (this.orphanedStagingPruned) return;
    this.orphanedStagingPruned = true;
    const entries = await readdir(this.incompleteRoot(), {
      withFileTypes: true,
    }).catch(() => []);
    await Promise.all(
      entries
        .filter(
          entry =>
            entry.isDirectory() &&
            (!uploadIdPattern.test(entry.name) ||
              this.uploads.get(entry.name)?.status !== 'receiving')
        )
        .map(entry =>
          rm(path.join(this.incompleteRoot(), entry.name), {
            recursive: true,
            force: true,
          }).catch(() => {})
        )
    );
  }
  private async prune(now = Date.now()) {
    await this.pruneOrphanedStaging();
    let dirty = false;
    for (const upload of this.uploads.values()) {
      if (upload.status === 'receiving' && now > upload.expiresAt) {
        upload.status = 'expired';
        upload.updatedAt = now;
        dirty = true;
        await rm(this.stagingDirectory(upload.id), {
          recursive: true,
          force: true,
        }).catch(() => {});
      }
      if (
        upload.status === 'expired' &&
        now - upload.updatedAt > expiredRetentionMs
      ) {
        this.uploads.delete(upload.id);
        dirty = true;
      }
    }
    if (dirty) await this.write();
  }
  private owned(
    deviceId: string,
    projectId: string,
    uploadId: string
  ): CaptureUploadRecord {
    if (!uploadIdPattern.test(uploadId))
      throw badRequest('Invalid capture upload id.');
    const upload = this.uploads.get(uploadId);
    if (
      !upload ||
      upload.deviceId !== deviceId ||
      upload.projectId !== projectId
    )
      throw notFound('The requested capture upload was not found.');
    if (upload.status === 'expired')
      throw new CompanionHttpError(
        410,
        'capture_upload_unavailable',
        'The capture upload expired and its staged data was removed. Create a new upload.',
        true
      );
    return upload;
  }
  private async enforceCreateQuota(
    deviceId: string,
    bytes: number,
    now: number
  ) {
    const active = [...this.uploads.values()].filter(
      upload => upload.status === 'receiving' && now <= upload.expiresAt
    );
    const deviceActive = active.filter(upload => upload.deviceId === deviceId);
    if (deviceActive.length >= CAPTURE_MAX_OPEN_PER_DEVICE)
      throw new CompanionHttpError(
        429,
        'rate_limited',
        'Too many unfinished capture uploads for this device. Complete or let an upload expire before starting another.',
        true
      );
    if (active.length >= CAPTURE_MAX_OPEN_TOTAL)
      throw new CompanionHttpError(
        429,
        'rate_limited',
        'Too many unfinished capture uploads are staged on this desktop.',
        true
      );
    const deviceBytes = deviceActive.reduce(
      (total, upload) => total + upload.bytes,
      0
    );
    const totalBytes = active.reduce(
      (total, upload) => total + upload.bytes,
      0
    );
    if (
      deviceBytes + bytes > CAPTURE_MAX_OPEN_BYTES_PER_DEVICE ||
      totalBytes + bytes > CAPTURE_MAX_OPEN_BYTES_TOTAL
    )
      throw new CompanionHttpError(
        413,
        'payload_too_large',
        'The desktop capture staging quota is full. Complete or expire existing uploads before starting another.'
      );
  }
  async create(
    input: CaptureUploadMetadata & { deviceId: string; projectId: string }
  ) {
    return this.mutate(async () => {
      await this.load();
      const now = Date.now();
      await this.prune(now);
      const reusable = [...this.uploads.values()].find(
        upload =>
          upload.status === 'receiving' &&
          upload.deviceId === input.deviceId &&
          upload.projectId === input.projectId &&
          upload.fileName === input.fileName &&
          upload.bytes === input.bytes &&
          upload.sha256 === input.sha256
      );
      if (reusable)
        return { upload: publicUpload(reusable), reused: true as const };
      await this.enforceCreateQuota(input.deviceId, input.bytes, now);
      const record: CaptureUploadRecord = {
        id: randomUUID(),
        deviceId: input.deviceId,
        projectId: input.projectId,
        fileName: input.fileName,
        ...(input.mediaType ? { mediaType: input.mediaType } : {}),
        bytes: input.bytes,
        sha256: input.sha256,
        chunkBytes: CAPTURE_CHUNK_BYTES,
        chunkCount: Math.ceil(input.bytes / CAPTURE_CHUNK_BYTES),
        receivedChunks: [],
        status: 'receiving',
        createdAt: now,
        updatedAt: now,
        expiresAt: now + CAPTURE_UPLOAD_TTL_MS,
      };
      this.uploads.set(record.id, record);
      await mkdir(this.stagingDirectory(record.id), {
        recursive: true,
        mode: 0o700,
      });
      await this.write();
      return { upload: publicUpload(record), reused: false as const };
    });
  }
  async get(deviceId: string, projectId: string, uploadId: string) {
    return this.mutate(async () => {
      await this.load();
      await this.prune();
      return publicUpload(this.owned(deviceId, projectId, uploadId));
    });
  }
  async writeChunk(
    deviceId: string,
    projectId: string,
    uploadId: string,
    chunkIndex: number,
    body: Buffer
  ) {
    return this.mutate(async () => {
      await this.load();
      await this.prune();
      const upload = this.owned(deviceId, projectId, uploadId);
      if (upload.status === 'completed')
        throw new CompanionHttpError(
          409,
          'conflict',
          'This capture upload is already complete.'
        );
      if (
        !Number.isSafeInteger(chunkIndex) ||
        chunkIndex < 0 ||
        chunkIndex >= upload.chunkCount
      )
        throw badRequest('Invalid capture chunk index.');
      const expected =
        chunkIndex === upload.chunkCount - 1
          ? upload.bytes - CAPTURE_CHUNK_BYTES * (upload.chunkCount - 1)
          : CAPTURE_CHUNK_BYTES;
      if (body.length !== expected)
        throw badRequest(
          `Capture chunk ${chunkIndex} must contain exactly ${expected} bytes.`
        );
      const target = this.chunkPath(upload.id, chunkIndex);
      try {
        const existing = await readFile(target);
        if (!existing.equals(body))
          throw new CompanionHttpError(
            409,
            'conflict',
            'This capture chunk was already uploaded with different bytes.'
          );
        if (!upload.receivedChunks.includes(chunkIndex)) {
          upload.receivedChunks.push(chunkIndex);
          upload.receivedChunks.sort((a, b) => a - b);
          upload.updatedAt = Date.now();
          await this.write();
        }
        return { upload: publicUpload(upload), alreadyPresent: true as const };
      } catch (error) {
        if (error instanceof CompanionHttpError) throw error;
        if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT')
          throw error;
      }
      await mkdir(this.stagingDirectory(upload.id), {
        recursive: true,
        mode: 0o700,
      });
      const temporary = `${target}.${randomUUID()}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await rename(temporary, target);
      if (!upload.receivedChunks.includes(chunkIndex)) {
        upload.receivedChunks.push(chunkIndex);
        upload.receivedChunks.sort((a, b) => a - b);
      }
      upload.updatedAt = Date.now();
      await this.write();
      return { upload: publicUpload(upload), alreadyPresent: false as const };
    });
  }
  private async assemble(upload: CaptureUploadRecord) {
    const missing: number[] = [];
    for (let index = 0; index < upload.chunkCount; index++)
      if (!upload.receivedChunks.includes(index)) missing.push(index);
    if (missing.length)
      throw new CompanionHttpError(
        409,
        'conflict',
        `The capture upload is missing ${missing.length} chunk${missing.length === 1 ? '' : 's'}.`
      );
    const temporary = path.join(
      this.stagingDirectory(upload.id),
      `assembled-${randomUUID()}.tmp`
    );
    const hash = createHash('sha256');
    let bytes = 0;
    let output: Awaited<ReturnType<typeof open>> | undefined;
    try {
      output = await open(temporary, 'wx', 0o600);
      for (let index = 0; index < upload.chunkCount; index++) {
        const chunk = await readFile(this.chunkPath(upload.id, index));
        hash.update(chunk);
        bytes += chunk.length;
        let offset = 0;
        while (offset < chunk.length) {
          const { bytesWritten } = await output.write(chunk.subarray(offset));
          if (bytesWritten <= 0)
            throw new Error('The assembled capture file could not be written.');
          offset += bytesWritten;
        }
      }
      await output.close();
      output = undefined;
      if (bytes !== upload.bytes || hash.digest('hex') !== upload.sha256)
        throw new CompanionHttpError(
          422,
          'unprocessable_entity',
          'The uploaded bytes do not match the declared size or SHA-256.'
        );
      const contentDirectory = path.join(this.importedRoot(), upload.sha256);
      await mkdir(contentDirectory, { recursive: true, mode: 0o700 });
      const originalPath = path.join(contentDirectory, upload.fileName);
      const existingContent = await readdir(contentDirectory, {
        withFileTypes: true,
      }).catch(() => []);
      const exact = existingContent.find(
        entry => entry.isFile() && entry.name === upload.fileName
      );
      if (exact) {
        await rm(temporary, { force: true }).catch(() => {});
        return {
          originalPath,
          reused: true as const,
          aliasCreated: false as const,
        };
      }
      const reusable = existingContent.find(entry => entry.isFile());
      if (reusable) {
        const existingPath = path.join(contentDirectory, reusable.name);
        let aliasCreated = true;
        try {
          await link(existingPath, originalPath);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code === 'EEXIST') {
            aliasCreated = false;
          } else {
            try {
              await copyFile(
                existingPath,
                originalPath,
                constants.COPYFILE_EXCL
              );
            } catch (copyError) {
              if (
                (copyError as NodeJS.ErrnoException | null)?.code !== 'EEXIST'
              )
                throw copyError;
              aliasCreated = false;
            }
          }
        }
        await rm(temporary, { force: true }).catch(() => {});
        return {
          originalPath,
          reused: true as const,
          aliasCreated,
        };
      }
      await rename(temporary, originalPath);
      return {
        originalPath,
        reused: false as const,
        aliasCreated: false as const,
      };
    } finally {
      if (output) await output.close().catch(() => {});
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  async complete(
    deviceId: string,
    projectId: string,
    uploadId: string,
    importOriginal: (
      originalPath: string,
      upload: CaptureUploadRecord
    ) => Promise<Record<string, unknown>>
  ) {
    return this.mutate(async () => {
      await this.load();
      await this.prune();
      const upload = this.owned(deviceId, projectId, uploadId);
      if (upload.status === 'completed' && upload.completedFile)
        return {
          upload: publicUpload(upload),
          file: upload.completedFile,
          alreadyCompleted: true as const,
        };
      const assembled = await this.assemble(upload);
      const file = await importOriginal(assembled.originalPath, upload);
      const retainOriginal = file.captureOriginalRetained === true;
      delete file.captureOriginalRetained;
      if (!validCompletedFile(file))
        throw new Error(
          'Capture import did not produce portable file metadata.'
        );
      const discardableCopy =
        !assembled.reused || assembled.aliasCreated === true;
      if (file.duplicate === true && !retainOriginal && discardableCopy)
        await rm(assembled.originalPath, { force: true }).catch(() => {});
      upload.status = 'completed';
      upload.completedFile = file;
      upload.updatedAt = Date.now();
      await this.write();
      await rm(this.stagingDirectory(upload.id), {
        recursive: true,
        force: true,
      }).catch(() => {});
      return {
        upload: publicUpload(upload),
        file,
        alreadyCompleted: false as const,
      };
    });
  }
  async removeDevice(deviceId: string) {
    return this.mutate(async () => {
      await this.load();
      const directories: string[] = [];
      for (const upload of this.uploads.values()) {
        if (upload.deviceId !== deviceId) continue;
        directories.push(this.stagingDirectory(upload.id));
        this.uploads.delete(upload.id);
      }
      if (directories.length) await this.write();
      await Promise.all(
        directories.map(directory =>
          rm(directory, { recursive: true, force: true }).catch(() => {})
        )
      );
    });
  }
  async pruneExpired() {
    return this.mutate(async () => {
      await this.load();
      await this.prune();
    });
  }
}
