import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteTextDurable } from '../workspace-store';

const ttlMs = 24 * 60 * 60 * 1000;
const maxEntries = 1000;

type StoredResponse = {
  key: string;
  deviceId: string;
  method: string;
  path: string;
  bodyHash: string;
  status: number;
  body: unknown;
  createdAt: number;
};
type StoreFile = {
  version: 1;
  responses: StoredResponse[];
};

function validKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[\x20-\x7e]+$/.test(value)
  );
}
function validStored(value: unknown): value is StoredResponse {
  const row = value as StoredResponse;
  return (
    !!row &&
    typeof row === 'object' &&
    validKey(row.key) &&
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
export function validIdempotencyKey(value: unknown): value is string {
  return validKey(value);
}

export class CompanionIdempotencyStore {
  private responses = new Map<string, StoredResponse>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  constructor(private readonly file: string) {}

  private storageKey(input: {
    key: string;
    deviceId: string;
    method: string;
    path: string;
  }) {
    return [input.deviceId, input.method, input.path, input.key].join('\0');
  }
  private write() {
    const stored: StoreFile = {
      version: 1,
      responses: [...this.responses.values()].sort(
        (a, b) => a.createdAt - b.createdAt
      ),
    };
    return atomicWriteTextDurable(this.file, JSON.stringify(stored));
  }
  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private prune(now = Date.now()) {
    for (const [key, row] of this.responses) {
      if (now - row.createdAt > ttlMs) this.responses.delete(key);
    }
    const excess = this.responses.size - maxEntries;
    if (excess > 0) {
      const captureChunk = (row: StoredResponse) =>
        row.method === 'PUT' &&
        row.path.includes('/capture-uploads/') &&
        row.path.includes('/chunks/');
      // Chunk writes are immutable by upload slot, so evict their replay
      // records before the create/complete records that must not repeat work.
      const oldest = [...this.responses.entries()].sort((a, b) => {
        const chunkDifference =
          Number(captureChunk(b[1])) - Number(captureChunk(a[1]));
        return chunkDifference || a[1].createdAt - b[1].createdAt;
      });
      for (const [key] of oldest.slice(0, excess)) this.responses.delete(key);
    }
  }
  async load() {
    if (this.loaded) return;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        this.loaded = true;
        return;
      }
      throw error;
    }
    const row = parsed as StoreFile;
    if (
      !row ||
      typeof row !== 'object' ||
      row.version !== 1 ||
      !Array.isArray(row.responses) ||
      !row.responses.every(validStored)
    )
      throw new Error('The companion idempotency registry is damaged.');
    this.responses = new Map(
      row.responses.map(response => [this.storageKey(response), response])
    );
    this.prune();
    this.loaded = true;
  }
  lookup(input: {
    key: string;
    deviceId: string;
    method: string;
    path: string;
    bodyHash: string;
  }) {
    return this.mutate(async () => {
      await this.load();
      const found = this.responses.get(this.storageKey(input));
      if (!found) return undefined;
      if (Date.now() - found.createdAt > ttlMs) {
        this.responses.delete(this.storageKey(input));
        await this.write();
        return undefined;
      }
      if (found.bodyHash !== input.bodyHash) return { conflict: true as const };
      return {
        conflict: false as const,
        status: found.status,
        body: found.body,
      };
    });
  }
  store(input: {
    key: string;
    deviceId: string;
    method: string;
    path: string;
    bodyHash: string;
    status: number;
    body: unknown;
  }) {
    return this.mutate(async () => {
      await this.load();
      const row: StoredResponse = {
        ...input,
        body: input.body === undefined ? null : input.body,
        createdAt: Date.now(),
      };
      this.responses.set(this.storageKey(row), row);
      this.prune(row.createdAt);
      await this.write();
    });
  }
}
