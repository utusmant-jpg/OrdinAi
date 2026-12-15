import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import path from 'node:path';

import type { RedactedPdfDerivative } from '../../shared/ordin-discovery';
import type { DiscoveryStore } from '../discovery/store';
import { atomicWriteTextDurable } from '../workspace-store';

const artifactRetentionMs = 24 * 60 * 60 * 1000;
const maxArtifacts = 20;
const maxArtifactBytes = 500_000_000;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sha256Pattern = /^[0-9a-f]{64}$/i;

export type CompanionArtifact = {
  id: string;
  kind: 'reviewed-redacted-pdf';
  projectId: string;
  derivativeId: string;
  sourceFileId: string;
  fileName: string;
  sha256: string;
  bytes: number;
  originalSha256: string;
  includedPages: number[];
  createdAt: number;
  expiresAt: number;
};
export type PublicCompanionArtifact = CompanionArtifact & {
  download: string;
};
export class CompanionArtifactError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false
  ) {
    super(message);
  }
}
type Registry = {
  version: 1;
  artifacts: CompanionArtifact[];
};

function validArtifact(value: unknown): value is CompanionArtifact {
  const row = value as CompanionArtifact;
  return (
    !!row &&
    typeof row === 'object' &&
    uuidPattern.test(row.id) &&
    row.kind === 'reviewed-redacted-pdf' &&
    typeof row.projectId === 'string' &&
    row.projectId.length <= 128 &&
    uuidPattern.test(row.derivativeId) &&
    typeof row.sourceFileId === 'string' &&
    row.sourceFileId.length <= 128 &&
    typeof row.fileName === 'string' &&
    row.fileName.length > 0 &&
    row.fileName.length <= 512 &&
    sha256Pattern.test(row.sha256) &&
    Number.isSafeInteger(row.bytes) &&
    row.bytes > 0 &&
    sha256Pattern.test(row.originalSha256) &&
    Array.isArray(row.includedPages) &&
    row.includedPages.length <= 10000 &&
    row.includedPages.every(
      page => Number.isSafeInteger(page) && page >= 1 && page <= 10000
    ) &&
    Number.isFinite(row.createdAt) &&
    Number.isFinite(row.expiresAt)
  );
}
function publicArtifact(artifact: CompanionArtifact): PublicCompanionArtifact {
  return {
    ...artifact,
    download: '/v2/artifacts/' + encodeURIComponent(artifact.id),
  };
}
async function fileSha256(file: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Verified, short-lived copies of reviewed redacted PDF derivatives. The
 * registry contains metadata only; local derivative paths never leave the
 * desktop. Artifact bytes are private to the companion data directory and are
 * verified against the counsel-reviewed digest before copying and serving.
 */
export class CompanionArtifactStore {
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private artifacts = new Map<string, CompanionArtifact>();
  constructor(private readonly directory: string) {}

  private registryFile() {
    return path.join(this.directory, 'artifacts.json');
  }
  private binaryDirectory() {
    return path.join(this.directory, 'files');
  }
  private binaryFile(id: string) {
    if (!uuidPattern.test(id))
      throw new CompanionArtifactError(404, 'not_found', 'Artifact not found.');
    return path.join(this.binaryDirectory(), id + '.pdf');
  }
  private mutate<T>(operation: () => Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private async writeRegistry() {
    const registry: Registry = {
      version: 1,
      artifacts: [...this.artifacts.values()].sort(
        (first, second) => first.createdAt - second.createdAt
      ),
    };
    await atomicWriteTextDurable(this.registryFile(), JSON.stringify(registry));
  }
  private async load() {
    if (this.loaded) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await mkdir(this.binaryDirectory(), { recursive: true, mode: 0o700 });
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
    const registry = parsed as Registry;
    if (
      !registry ||
      typeof registry !== 'object' ||
      registry.version !== 1 ||
      !Array.isArray(registry.artifacts) ||
      registry.artifacts.length > 200 ||
      !registry.artifacts.every(validArtifact)
    )
      throw new Error('The companion artifact registry is damaged.');
    this.artifacts = new Map(
      registry.artifacts.map(artifact => [artifact.id, artifact])
    );
    this.loaded = true;
  }
  private async removeArtifact(id: string) {
    this.artifacts.delete(id);
    await rm(this.binaryFile(id), { force: true }).catch(() => {});
  }
  private async prune(now = Date.now()) {
    let changed = false;
    const artifacts = Array.from(this.artifacts.values());
    for (const artifact of artifacts) {
      const missing = await stat(this.binaryFile(artifact.id))
        .then(info => !info.isFile())
        .catch(() => true);
      if (artifact.expiresAt <= now || missing) {
        await this.removeArtifact(artifact.id);
        changed = true;
      }
    }
    const oldest = [...this.artifacts.values()].sort(
      (first, second) => first.createdAt - second.createdAt
    );
    const excess = this.artifacts.size - maxArtifacts;
    if (excess > 0) {
      for (const artifact of oldest.slice(0, excess)) {
        await this.removeArtifact(artifact.id);
        changed = true;
      }
    }
    let totalBytes = [...this.artifacts.values()].reduce(
      (total, artifact) => total + artifact.bytes,
      0
    );
    if (totalBytes > maxArtifactBytes) {
      for (const artifact of oldest) {
        if (totalBytes <= maxArtifactBytes) break;
        if (!this.artifacts.has(artifact.id)) continue;
        await this.removeArtifact(artifact.id);
        totalBytes -= artifact.bytes;
        changed = true;
      }
    }
    const expectedFiles = new Set(
      [...this.artifacts.keys()].map(id => id + '.pdf')
    );
    for (const entry of await readdir(this.binaryDirectory()).catch(() => [])) {
      if (!expectedFiles.has(entry)) {
        await rm(path.join(this.binaryDirectory(), entry), {
          force: true,
          recursive: true,
        }).catch(() => {});
      }
    }
    if (changed) await this.writeRegistry();
  }
  private async verifyDerivative(derivative: RedactedPdfDerivative) {
    let info;
    try {
      info = await stat(derivative.path);
    } catch {
      throw new CompanionArtifactError(
        410,
        'artifact_unavailable',
        'The reviewed redacted PDF is unavailable at the desktop.',
        true
      );
    }
    if (!info.isFile() || info.size !== derivative.bytes)
      throw new CompanionArtifactError(
        409,
        'artifact_changed',
        'The reviewed redacted PDF bytes no longer match the reviewed output.'
      );
    let digest: string;
    try {
      digest = await fileSha256(derivative.path);
    } catch {
      throw new CompanionArtifactError(
        410,
        'artifact_unavailable',
        'The reviewed redacted PDF is unavailable at the desktop.',
        true
      );
    }
    if (digest.toLowerCase() !== derivative.sha256.toLowerCase())
      throw new CompanionArtifactError(
        409,
        'artifact_changed',
        'The reviewed redacted PDF bytes no longer match the reviewed output.'
      );
  }
  async createReviewedRedactedPdf(
    discovery: DiscoveryStore,
    projectId: string,
    derivativeId: string
  ): Promise<PublicCompanionArtifact> {
    if (!uuidPattern.test(derivativeId))
      throw new CompanionArtifactError(
        400,
        'bad_request',
        'derivativeId must be a reviewed redacted PDF derivative id.'
      );
    return this.mutate(async () => {
      await this.load();
      await this.prune();
      const derivatives = await discovery.listRedactedDerivatives(projectId);
      const derivative = derivatives.find(item => item.id === derivativeId);
      if (!derivative)
        throw new CompanionArtifactError(
          404,
          'not_found',
          'The reviewed redacted PDF derivative was not found.'
        );
      await this.verifyDerivative(derivative);
      const existing = [...this.artifacts.values()].find(
        artifact =>
          artifact.projectId === projectId &&
          artifact.derivativeId === derivativeId &&
          artifact.sha256.toLowerCase() === derivative.sha256.toLowerCase()
      );
      if (existing) return publicArtifact(existing);

      const now = Date.now();
      const artifact: CompanionArtifact = {
        id: randomUUID(),
        kind: 'reviewed-redacted-pdf',
        projectId,
        derivativeId,
        sourceFileId: derivative.sourceFileId,
        fileName: derivative.fileName,
        sha256: derivative.sha256.toLowerCase(),
        bytes: derivative.bytes,
        originalSha256: derivative.originalSha256.toLowerCase(),
        includedPages: [...derivative.includedPages],
        createdAt: now,
        expiresAt: now + artifactRetentionMs,
      };
      const target = this.binaryFile(artifact.id);
      const temporary = target + '.' + randomUUID() + '.tmp';
      try {
        await copyFile(derivative.path, temporary);
        await chmod(temporary, 0o600);
        const written = await stat(temporary);
        const writtenSha256 = await fileSha256(temporary);
        if (
          written.size !== artifact.bytes ||
          writtenSha256.toLowerCase() !== artifact.sha256
        )
          throw new Error('artifact verification failed');
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        if (error instanceof CompanionArtifactError) throw error;
        throw new CompanionArtifactError(
          503,
          'artifact_unavailable',
          'The reviewed redacted PDF artifact could not be prepared on the desktop.',
          true
        );
      }
      this.artifacts.set(artifact.id, artifact);
      try {
        await this.writeRegistry();
      } catch (error) {
        this.artifacts.delete(artifact.id);
        await rm(target, { force: true }).catch(() => {});
        throw error;
      }
      await this.prune(now);
      return publicArtifact(artifact);
    });
  }
  async get(id: string): Promise<
    | {
        artifact: CompanionArtifact;
        file: string;
      }
    | undefined
  > {
    if (!uuidPattern.test(id)) return undefined;
    return this.mutate(async () => {
      await this.load();
      await this.prune();
      const artifact = this.artifacts.get(id);
      if (!artifact) return undefined;
      const file = this.binaryFile(id);
      let info;
      try {
        info = await stat(file);
      } catch {
        await this.removeArtifact(id);
        await this.writeRegistry().catch(() => {});
        return undefined;
      }
      if (!info.isFile() || info.size !== artifact.bytes) {
        await this.removeArtifact(id);
        await this.writeRegistry().catch(() => {});
        throw new CompanionArtifactError(
          410,
          'artifact_unavailable',
          'The artifact is no longer available at the desktop.',
          true
        );
      }
      let digest: string;
      try {
        digest = await fileSha256(file);
      } catch {
        await this.removeArtifact(id);
        await this.writeRegistry().catch(() => {});
        return undefined;
      }
      if (digest.toLowerCase() !== artifact.sha256.toLowerCase()) {
        await this.removeArtifact(id);
        await this.writeRegistry().catch(() => {});
        throw new CompanionArtifactError(
          410,
          'artifact_unavailable',
          'The artifact is no longer available at the desktop.',
          true
        );
      }
      return { artifact, file };
    });
  }
}
