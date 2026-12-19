import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  CompanionDevicePresence,
  CompanionPhoneAccessState,
} from '../../shared/ordin-companion';
import { atomicWriteTextDurable } from '../workspace-store';
import { CompanionHttpError } from './http';

/**
 * Owns phone-access pause state and per-device network presence. The server
 * only calls into this module from its request path; rendering, persistence,
 * throttling, and pause enforcement stay here.
 */

const connectedWindowMs = 45_000;
const presencePersistMs = 15_000;
const maxPresenceEntries = 200;

type PresenceEntry = {
  deviceId: string;
  lastSeenAt: number;
  address: string;
};
type StoreFile = {
  version: 1;
  paused: boolean;
  devices: PresenceEntry[];
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validEntry(value: unknown): value is PresenceEntry {
  const row = value as PresenceEntry;
  return (
    record(row) &&
    typeof row.deviceId === 'string' &&
    row.deviceId.length > 0 &&
    row.deviceId.length <= 128 &&
    Number.isFinite(row.lastSeenAt) &&
    typeof row.address === 'string' &&
    row.address.length > 0 &&
    row.address.length <= 120
  );
}
function normalizeAddress(value: string) {
  return value.replace(/^::ffff:/i, '').slice(0, 120) || 'unknown';
}
function pausedError() {
  return new CompanionHttpError(
    403,
    'phone_access_paused',
    'Phone access is paused on this desktop. Resume it in Mobile settings.',
    true
  );
}

export class CompanionPresenceStore {
  private entries = new Map<string, PresenceEntry>();
  private persistedEntries = new Map<string, PresenceEntry>();
  private readonly activeRequests = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private paused = false;
  private loaded = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number = () => Date.now()
  ) {}

  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private write() {
    const stored: StoreFile = {
      version: 1,
      paused: this.paused,
      devices: [...this.entries.values()].sort(
        (first, second) => first.lastSeenAt - second.lastSeenAt
      ),
    };
    return atomicWriteTextDurable(this.file, JSON.stringify(stored)).then(
      () => {
        this.persistedEntries = new Map(
          [...this.entries.values()].map(entry => [
            entry.deviceId,
            { ...entry },
          ])
        );
      }
    );
  }
  private prune() {
    const excess = this.entries.size - maxPresenceEntries;
    if (excess <= 0) return;
    const oldest = [...this.entries.values()].sort(
      (first, second) => first.lastSeenAt - second.lastSeenAt
    );
    for (const entry of oldest.slice(0, excess)) {
      this.entries.delete(entry.deviceId);
      this.persistedEntries.delete(entry.deviceId);
      this.activeRequests.delete(entry.deviceId);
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
      throw new Error('The companion presence registry is damaged.');
    }
    if (
      !record(parsed) ||
      parsed.version !== 1 ||
      typeof parsed.paused !== 'boolean' ||
      !Array.isArray(parsed.devices) ||
      !parsed.devices.every(validEntry)
    )
      throw new Error('The companion presence registry is damaged.');
    this.paused = parsed.paused;
    this.entries = new Map(
      parsed.devices.map(entry => [entry.deviceId, { ...entry }])
    );
    this.persistedEntries = new Map(
      parsed.devices.map(entry => [entry.deviceId, { ...entry }])
    );
    this.loaded = true;
  }

  private async recordLoaded(deviceId: string, address: string) {
    if (
      typeof deviceId !== 'string' ||
      !deviceId ||
      deviceId.length > 128 ||
      typeof address !== 'string' ||
      !address
    )
      return;
    const now = this.now();
    const entry: PresenceEntry = {
      deviceId,
      lastSeenAt: now,
      address: normalizeAddress(address),
    };
    this.entries.set(deviceId, entry);
    this.activeRequests.set(deviceId, now);
    this.prune();
    const persisted = this.persistedEntries.get(deviceId);
    if (
      !persisted ||
      persisted.address !== entry.address ||
      now - persisted.lastSeenAt >= presencePersistMs
    ) {
      // Presence is diagnostic; pause enforcement must not depend on a
      // successful best-effort write of the last-seen row.
      await this.write().catch(() => {});
    }
  }

  /** Rejects currently paused phone access without recording a new request. */
  async throwIfPaused() {
    return this.mutate(async () => {
      await this.load();
      if (this.paused) throw pausedError();
    });
  }

  /** Atomically admits and records one authenticated paired-phone request. */
  admit(deviceId: string, address: string) {
    return this.mutate(async () => {
      await this.load();
      if (this.paused) throw pausedError();
      await this.recordLoaded(deviceId, address);
    });
  }

  async setPaused(paused: boolean) {
    return this.mutate(async () => {
      await this.load();
      if (this.paused === paused) return;
      const previousPaused = this.paused;
      const previousActive = new Map(this.activeRequests);
      this.paused = paused;
      if (paused) this.activeRequests.clear();
      try {
        await this.write();
      } catch (error) {
        this.paused = previousPaused;
        this.activeRequests.clear();
        for (const [deviceId, seenAt] of previousActive)
          this.activeRequests.set(deviceId, seenAt);
        throw error;
      }
    });
  }

  state(deviceIds?: string[]): Promise<CompanionPhoneAccessState> {
    return this.mutate(async () => {
      await this.load();
      const now = this.now();
      const ids = deviceIds ?? [...this.entries.keys()];
      const devices: CompanionDevicePresence[] = [];
      for (const deviceId of ids) {
        const entry = this.entries.get(deviceId);
        const activeAt = this.activeRequests.get(deviceId);
        devices.push({
          deviceId,
          connected:
            activeAt !== undefined && now - activeAt <= connectedWindowMs,
          ...(entry ? { lastSeenAt: entry.lastSeenAt } : {}),
          ...(entry?.address ? { address: entry.address } : {}),
        });
      }
      return { paused: this.paused, devices };
    });
  }
}
