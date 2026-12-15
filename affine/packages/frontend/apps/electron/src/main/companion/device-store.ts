import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompanionDeviceInfo } from '../../shared/ordin-companion';
import { atomicWriteTextDurable } from '../workspace-store';
import { unicodeLength } from './unicode';

type StoredDevice = CompanionDeviceInfo & {
  tokenHash: string;
};
type StoreFile = {
  version: 1;
  devices: StoredDevice[];
};

function tokenDigest(token: string) {
  return createHash('sha256').update(token, 'utf8').digest();
}
function hashEquals(first: Buffer, secondHex: string) {
  if (!/^[0-9a-f]{64}$/.test(secondHex)) return false;
  const second = Buffer.from(secondHex, 'hex');
  return first.length === second.length && timingSafeEqual(first, second);
}
function validDevice(value: unknown): value is StoredDevice {
  const row = value as StoredDevice;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.id === 'string' &&
    row.id.length <= 128 &&
    typeof row.name === 'string' &&
    row.name.length > 0 &&
    unicodeLength(row.name) <= 120 &&
    row.platform === 'ios' &&
    (row.model === undefined ||
      (typeof row.model === 'string' && unicodeLength(row.model) <= 120)) &&
    typeof row.appVersion === 'string' &&
    row.appVersion.length > 0 &&
    unicodeLength(row.appVersion) <= 40 &&
    (row.scopes === undefined ||
      (Array.isArray(row.scopes) &&
        row.scopes.every(
          scope => scope === 'companion.read' || scope === 'companion.write'
        ))) &&
    Number.isFinite(row.createdAt) &&
    (row.lastSeenAt === undefined || Number.isFinite(row.lastSeenAt)) &&
    (row.revokedAt === undefined || Number.isFinite(row.revokedAt)) &&
    typeof row.tokenHash === 'string' &&
    /^[0-9a-f]{64}$/.test(row.tokenHash)
  );
}
function publicDevice(device: StoredDevice): CompanionDeviceInfo {
  const { tokenHash: _tokenHash, ...value } = device;
  return value;
}
export function newAccessToken() {
  return randomBytes(32).toString('base64url');
}

export class CompanionDeviceStore {
  private devices = new Map<string, StoredDevice>();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  constructor(private readonly file: string) {}

  private write() {
    const stored: StoreFile = {
      version: 1,
      devices: [...this.devices.values()].sort(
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
  async load() {
    // The registry is intentionally read once per process: revocation is an
    // in-process desktop control decision, not a file other actors may edit.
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
      !Array.isArray(row.devices) ||
      !row.devices.every(validDevice)
    )
      throw new Error('The companion device registry is damaged.');
    this.devices = new Map(row.devices.map(device => [device.id, device]));
    this.loaded = true;
  }
  list() {
    return this.mutate(async () => {
      await this.load();
      return [...this.devices.values()].map(publicDevice);
    });
  }
  activeCount() {
    return this.mutate(async () => {
      await this.load();
      return [...this.devices.values()].filter(device => !device.revokedAt)
        .length;
    });
  }
  issue(input: {
    name: string;
    platform: 'ios';
    model?: string;
    appVersion: string;
  }) {
    return this.mutate(async () => {
      await this.load();
      const accessToken = newAccessToken();
      const device: StoredDevice = {
        id: randomUUID(),
        name: input.name,
        platform: input.platform,
        ...(input.model ? { model: input.model } : {}),
        appVersion: input.appVersion,
        scopes: ['companion.read', 'companion.write'],
        createdAt: Date.now(),
        tokenHash: tokenDigest(accessToken).toString('hex'),
      };
      this.devices.set(device.id, device);
      await this.write();
      return { device: publicDevice(device), accessToken };
    });
  }
  authenticate(token: string) {
    return this.mutate(async () => {
      await this.load();
      const digest = tokenDigest(token);
      const device = [...this.devices.values()].find(row =>
        hashEquals(digest, row.tokenHash)
      );
      if (!device) return undefined;
      if (device.revokedAt) return { revoked: true as const };
      const now = Date.now();
      if (!device.lastSeenAt || now - device.lastSeenAt > 30_000) {
        device.lastSeenAt = now;
        await this.write();
      }
      return { revoked: false as const, device: publicDevice(device) };
    });
  }
  revoke(id: string) {
    return this.mutate(async () => {
      await this.load();
      const device = this.devices.get(id);
      if (!device || device.revokedAt) return false;
      device.revokedAt = Date.now();
      await this.write();
      return true;
    });
  }
}
