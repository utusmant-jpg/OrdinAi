import { createDecipheriv, createHash, randomUUID, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, open, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { UpdateAction, UpdateStatus } from '../shared/ordin-workspace';

const origin = 'https://ordin-build-dy6yyaeg4.stb1.chatgpt.site';
const partSize = 8 * 1024 * 1024;
type Release = {
  version: string;
  arch: 'arm64' | 'x64';
  platform: 'win32';
  size: number;
  sha: string;
  parts: string[];
};
class InvalidUpdate extends Error {}
function versionNumber(version: string) {
  if (
    typeof version !== 'string' ||
    !/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(version)
  )
    throw new InvalidUpdate();
  return version.split('.').reduce((n, part) => n * 100000 + Number(part), 0);
}
export function signedRelease(
  data: Uint8Array,
  publicKey: string,
  arch: string
): Release {
  try {
    const { body, signature } = JSON.parse(Buffer.from(data).toString('utf8'));
    if (
      typeof body !== 'string' ||
      typeof signature !== 'string' ||
      !verify(
        null,
        Buffer.from(body),
        publicKey,
        Buffer.from(signature, 'base64')
      )
    )
      throw new InvalidUpdate();
    const r: Release = JSON.parse(body);
    versionNumber(r.version);
    if (
      r.arch !== arch ||
      r.platform !== 'win32' ||
      !Number.isSafeInteger(r.size) ||
      r.size < 1 ||
      r.size > 1024 * 1024 * 1024 ||
      typeof r.sha !== 'string' ||
      !/^[a-f0-9]{64}$/.test(r.sha) ||
      !Array.isArray(r.parts) ||
      r.parts.length !== Math.ceil(r.size / partSize) ||
      !r.parts.every(
        k => typeof k === 'string' && /^[0-9a-f]{28}\.bin$/.test(k)
      )
    )
      throw new InvalidUpdate();
    return r;
  } catch {
    throw new InvalidUpdate();
  }
}
async function read(
  url: string,
  limit: number,
  signal: AbortSignal,
  transport: typeof fetch
) {
  const res = await transport(origin + url, {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(limit > 65536 ? 90000 : 15000),
    ]),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error();
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new InvalidUpdate();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
async function digest(filename: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(filename, { signal }))
    hash.update(block);
  return hash.digest('hex');
}
type Options = {
  current: string;
  arch: 'arm64' | 'x64';
  directory: string;
  publicKey: string;
  downloadKey: Buffer;
  notify: (s: UpdateStatus) => void;
  reveal: (file: string) => void;
  transport: typeof fetch;
};
export class OrdinUpdates {
  private status: UpdateStatus;
  private release?: Release;
  private file?: string;
  private active?: AbortController;
  constructor(private readonly config: Options) {
    this.status = { current: config.current, phase: 'idle' };
  }
  private set(
    phase: UpdateStatus['phase'],
    message?: string,
    percent?: number
  ) {
    this.status = {
      current: this.config.current,
      phase,
      version: this.release?.version,
      size: this.release?.size,
      message,
      percent,
    };
    this.config.notify(this.status);
  }
  async run(action: UpdateAction) {
    if (action === 'cancel' && this.status.phase === 'downloading')
      this.active?.abort();
    if (this.active || action === 'status' || action === 'cancel')
      return this.status;
    const c = new AbortController();
    this.active = c;
    const { config } = this;
    try {
      if (action === 'check') {
        this.set('checking');
        const bytes = await read(
          '/updates/windows-' + config.arch + '.json',
          65536,
          c.signal,
          config.transport
        );
        const r = signedRelease(bytes, config.publicKey, config.arch);
        if (
          versionNumber(r.version) <= versionNumber(config.current) &&
          !this.release
        ) {
          this.set('current');
        } else {
          if (
            !this.release ||
            versionNumber(r.version) > versionNumber(this.release.version)
          ) {
            this.release = r;
            this.file = undefined;
          }
          this.set(this.file ? 'ready' : 'available');
        }
      } else if (action === 'download' && this.release && !this.file) {
        this.set('downloading', undefined, 0);
        this.file = await this.download(this.release, c.signal);
        this.set('ready');
      } else if (action === 'show' && this.file && this.release) {
        if ((await digest(this.file, c.signal)) !== this.release.sha)
          throw new InvalidUpdate();
        config.reveal(this.file);
      }
    } catch (error) {
      if (action === 'show') this.file = undefined;
      const message =
        error instanceof InvalidUpdate
          ? 'Ordin could not verify this update. Your current version is unchanged.'
          : (error as NodeJS.ErrnoException)?.code === 'ENOSPC'
            ? 'Free up space in Downloads and try again.'
            : action === 'check'
              ? 'Couldn’t check for updates. Try again when connected.'
              : action === 'show'
                ? 'The downloaded file is no longer available. Download it again.'
                : 'Download interrupted. Check your connection and Downloads folder, then retry.';
      this.set(
        this.file ? 'ready' : this.release ? 'available' : 'error',
        c.signal.aborted ? undefined : message
      );
    } finally {
      this.active = undefined;
    }
    return this.status;
  }
  private async download(r: Release, signal: AbortSignal) {
    const { directory, transport, downloadKey } = this.config;
    const base = path.join(
      directory,
      'Ordin-' + r.version + '-Windows-' + r.arch.toUpperCase()
    );
    const target = base + '.zip';
    // Only a matching download may be reused. Never replace an existing file.
    let occupied = false;
    try {
      if ((await digest(target, signal)) === r.sha) return target;
      occupied = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const space = await statfs(directory);
    if (space.bavail * space.bsize < r.size + 64 * 1024 * 1024)
      throw Object.assign(new Error(), { code: 'ENOSPC' });
    const temp = base + '-' + randomUUID() + '.partial';
    const out = await open(temp, 'wx', 0o600);
    const stop = new AbortController();
    const cancel = AbortSignal.any([signal, stop.signal]);
    let next = 0,
      done = 0;
    const receive = async () => {
      while (next < r.parts.length) {
        cancel.throwIfAborted();
        const index = next++,
          offset = index * partSize;
        const length = Math.min(partSize, r.size - offset);
        let enc: Buffer;
        for (let attempt = 0; ; attempt++) {
          try {
            enc = await read(
              '/p/' + r.parts[index],
              length + 28,
              cancel,
              transport
            );
            break;
          } catch (error) {
            if (
              error instanceof InvalidUpdate ||
              attempt >= 2 ||
              cancel.aborted
            )
              throw error;
            await delay(800 * (attempt + 1), undefined, { signal: cancel });
          }
        }
        if (enc.length !== length + 28) throw new InvalidUpdate();
        const decipher = createDecipheriv(
          'aes-256-gcm',
          downloadKey,
          enc.subarray(0, 12)
        );
        decipher.setAuthTag(enc.subarray(-16));
        let data: Buffer;
        try {
          data = Buffer.concat([
            decipher.update(enc.subarray(12, -16)),
            decipher.final(),
          ]);
        } catch {
          throw new InvalidUpdate();
        }
        let written = 0;
        while (written < length) {
          cancel.throwIfAborted();
          const result = await out.write(
            data,
            written,
            length - written,
            offset + written
          );
          if (!result.bytesWritten) throw new Error();
          written += result.bytesWritten;
        }
        done += written;
        this.set(
          'downloading',
          undefined,
          Math.min(99, Math.floor((done / r.size) * 100))
        );
      }
    };
    const jobs = Array.from({ length: Math.min(3, r.parts.length) }, receive);
    try {
      await Promise.all(jobs);
      await out.sync();
      await out.close();
      if (done !== r.size || (await digest(temp, signal)) !== r.sha)
        throw new InvalidUpdate();
      signal.throwIfAborted();
      const destination = occupied
        ? base + '-' + randomUUID().slice(0, 8) + '.zip'
        : target;
      // Publish complete bytes atomically without clobbering another download.
      await link(temp, destination);
      return destination;
    } finally {
      stop.abort();
      await Promise.allSettled(jobs);
      await out.close().catch(() => {});
      await rm(temp, { force: true }).catch(() => {});
    }
  }
}
