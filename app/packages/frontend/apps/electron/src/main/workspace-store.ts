import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { WorkspaceSnapshot } from '../shared/ordin-workspace';

const maxSnapshotBytes = 128 * 1024 * 1024;
const retryableRenameCodes = new Set(['EACCES', 'EBUSY', 'EPERM']);
const retryMs = [25, 50, 100, 200, 400];

function ioErrorCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)
    ? code
    : undefined;
}
function validSnapshot(value: unknown): value is WorkspaceSnapshot {
  const row = value as WorkspaceSnapshot;
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isSafeInteger(row.revision) &&
    row.revision >= 0 &&
    typeof row.serialized === 'string' &&
    row.serialized.length > 0 &&
    row.serialized.length <= maxSnapshotBytes
  );
}
async function renameDurable(source: string, target: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      const wait = retryMs[attempt];
      const code = ioErrorCode(error);
      if (wait === undefined || !code || !retryableRenameCodes.has(code))
        throw error;
      await delay(wait);
    }
  }
}
export async function fsyncDirectory(directory: string) {
  let handle;
  try {
    handle = await open(directory, 'r');
    await handle.sync();
  } catch {
    // Some platforms do not permit a directory handle. The file payload itself
    // is still fsynced before the atomic rename.
  } finally {
    await handle?.close().catch(() => {});
  }
}
export async function atomicWriteTextDurable(target: string, text: string) {
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(
    directory,
    '.' + path.basename(target) + '.' + randomUUID() + '.tmp'
  );
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await renameDurable(temporary, target);
    await fsyncDirectory(directory);
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}
function sha256(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
type WorkspaceFile = {
  version: 1;
  revision: number;
  writtenAt: number;
  sha256: string;
  serialized: string;
};
function validFile(value: unknown): value is WorkspaceFile {
  const row = value as WorkspaceFile;
  return (
    !!row &&
    typeof row === 'object' &&
    row.version === 1 &&
    Number.isSafeInteger(row.revision) &&
    row.revision >= 0 &&
    Number.isFinite(row.writtenAt) &&
    typeof row.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(row.sha256) &&
    typeof row.serialized === 'string' &&
    row.serialized.length <= maxSnapshotBytes
  );
}
type PendingWrite = {
  snapshot: WorkspaceSnapshot;
  waiters: {
    resolve: () => void;
    reject: (error: unknown) => void;
  }[];
};
export class DamagedWorkspaceError extends Error {
  constructor() {
    super(
      'Damaged workspace snapshot. Ordin will preserve the damaged file before saving a recovered copy.'
    );
  }
}

export class NewerWorkspaceError extends Error {
  constructor() {
    super(
      'This workspace was saved by a newer version of Ordin. Update Ordin before saving changes. The existing workspace was preserved.'
    );
  }
}

export class WorkspaceSnapshotStore {
  private revision = -1;
  private newerFormat = false;
  get filePath() {
    return this.file;
  }
  private pending?: PendingWrite;
  private draining = false;
  constructor(
    private readonly file: string,
    private readonly collectOriginals?: (ids: Set<string>) => Promise<void>
  ) {}
  private originals?: Set<string>;
  // Synchronize only real durable snapshots. Stale/coalesced requests also
  // resolve successfully, so a hook on IPC completion could remove an
  // original still referenced by a more recent chat.
  private async syncOriginals(serialized: string) {
    if (!this.collectOriginals) return;
    if (this.originals?.size === 0 && !serialized.includes('"original"'))
      return;
    try {
      const state = JSON.parse(serialized);
      // If the whole reference graph cannot be read, defer pruning until
      // the workspace is healthy. Never treat a damaged snapshot as empty.
      if (
        !Array.isArray(state?.threads) ||
        !Array.isArray(state.projects) ||
        !Array.isArray(state.files) ||
        (state.deletedThreads !== undefined &&
          !Array.isArray(state.deletedThreads))
      )
        return;
      const ids = new Set<string>();
      for (const group of [state.threads, state.deletedThreads ?? []]) {
        for (const chat of group) {
          if (!Array.isArray(chat?.messages)) return;
          // Both unsent drafts and sent questions can own originals.
          // Branches retain the same immutable ID as the source message.
          for (const item of [chat, ...chat.messages]) {
            if (!Array.isArray(item?.attachments)) return;
            for (const file of item.attachments) {
              if (typeof file?.id !== 'string') return;
              if (file.original === true) ids.add(file.id);
            }
          }
        }
      }
      const originals = this.originals;
      if (
        originals?.size === ids.size &&
        [...ids].every(id => originals.has(id))
      )
        return;
      await this.collectOriginals(ids);
      this.originals = ids;
    } catch {
      // Cleanup failure must not turn a committed save into a failed save.
      this.originals = undefined;
    }
  }
  async load(): Promise<WorkspaceSnapshot | null> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT')
        return null;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new DamagedWorkspaceError();
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      'version' in parsed &&
      typeof parsed.version === 'number' &&
      parsed.version > 1
    ) {
      this.newerFormat = true;
      throw new NewerWorkspaceError();
    }
    if (!validFile(parsed) || sha256(parsed.serialized) !== parsed.sha256)
      throw new DamagedWorkspaceError();
    this.newerFormat = false;
    const firstRead = this.revision < 0;
    this.revision = Math.max(this.revision, parsed.revision);
    if (firstRead) await this.syncOriginals(parsed.serialized);
    return {
      revision: parsed.revision,
      serialized: parsed.serialized,
      writtenAt: parsed.writtenAt,
    };
  }
  private async writeNow(snapshot: WorkspaceSnapshot) {
    // Startup may select a browser fallback or receive a save before load.
    // Consult the durable revision before accepting that first write.
    if (this.newerFormat) throw new NewerWorkspaceError();
    if (this.revision < 0) {
      try {
        await this.load();
      } catch (error) {
        if (!(error instanceof DamagedWorkspaceError)) throw error;
        // Keep the original bytes and permissions even if the browser backup
        // is older. A failed preservation must leave the snapshot untouched.
        await link(this.file, this.file + '.damaged-' + randomUUID());
        await fsyncDirectory(path.dirname(this.file));
      }
    }
    if (snapshot.revision < this.revision) return;
    const envelope: WorkspaceFile = {
      version: 1,
      revision: snapshot.revision,
      writtenAt: Date.now(),
      sha256: sha256(snapshot.serialized),
      serialized: snapshot.serialized,
    };
    await atomicWriteTextDurable(this.file, JSON.stringify(envelope));
    this.revision = snapshot.revision;
    await this.syncOriginals(snapshot.serialized);
  }
  private async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending) {
        const write = this.pending;
        this.pending = undefined;
        try {
          await this.writeNow(write.snapshot);
          for (const waiter of write.waiters) waiter.resolve();
        } catch (error) {
          for (const waiter of write.waiters) waiter.reject(error);
        }
      }
    } finally {
      this.draining = false;
    }
  }
  save(snapshot: WorkspaceSnapshot) {
    if (!validSnapshot(snapshot))
      throw new Error('Invalid workspace snapshot.');
    if (snapshot.revision < this.revision) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      if (this.pending) {
        if (snapshot.revision >= this.pending.snapshot.revision)
          this.pending.snapshot = snapshot;
        this.pending.waiters.push(waiter);
      } else {
        this.pending = { snapshot, waiters: [waiter] };
      }
      void this.drain().catch(() => {});
    });
  }
}
