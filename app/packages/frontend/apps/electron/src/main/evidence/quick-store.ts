import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
} from 'node:fs/promises';
import path from 'node:path';

import { app } from 'electron';

import { isRecordingName } from '../../shared/ordin-recordings';
import { sourceFormat } from '../discovery/limits';
import { hashOriginal } from '../discovery/original';
import { unsafeFileName } from '../file-names';
import { ModelError } from '../models/model-error';
import { atomicWriteTextDurable, fsyncDirectory } from '../workspace-store';

// Names are for display and export only. The workspace stores an opaque
// handle, never a filesystem path supplied by a renderer or a model.
const validId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable = () =>
  new ModelError(
    'This attachment is unavailable. Attach the original file again.'
  );
const invalid = () =>
  new ModelError('Could not finish reading this file. Attach it again.');
const chunkLimit = 8 * 1024 * 1024;

function extension(name: string) {
  if (typeof name !== 'string' || name.length > 255 || unsafeFileName(name))
    throw invalid();
  const ext = path.extname(name).toLowerCase();
  if (
    !ext ||
    !(
      isRecordingName(name) ||
      ['text', 'image', 'pdf', 'spreadsheet', 'docx'].includes(
        sourceFormat(name)
      ) ||
      ['.htm', '.html', '.ufdr'].includes(ext)
    )
  )
    throw invalid();
  return ext;
}

async function directory(dir: string) {
  if (!(await lstat(dir)).isDirectory()) throw unavailable();
}

export async function quickFile(file: string) {
  const handle = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0)
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || !(await lstat(file)).isFile()) throw unavailable();
    return {
      handle,
      size: Number(info.size),
      stamp: [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join(
        ':'
      ),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function text(file: string) {
  const { handle } = await quickFile(file);
  try {
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

type Pending = {
  name: string;
  path: string;
  size: number;
  written: number;
  hash: Hash;
  handle?: FileHandle;
  stamp?: string;
};

export class QuickStore {
  private readonly pending = new Map<string, Pending>();
  private readonly busy = new Map<string, Promise<void>>();
  private readonly unpublished = new Set<string>();
  private previous?: Set<string>;
  private readonly restored = new Map<string, string>();
  private maintenance: Promise<void> = Promise.resolve();
  constructor(private readonly root: string) {}

  private dir(id: string, staged = false) {
    if (typeof id !== 'string' || !validId.test(id)) throw unavailable();
    return path.join(this.root, id + (staged ? '.upload' : ''));
  }

  // Serialize only operations for one attachment, including cancellation
  // while an append is still writing. Different files can progress together.
  private async exclusive<T>(id: string, task: () => Promise<T>) {
    const previous = this.busy.get(id);
    let unlock!: () => void;
    const done = new Promise<void>(resolve => {
      unlock = resolve;
    });
    this.busy.set(id, done);
    try {
      await previous;
      return await task();
    } finally {
      if (this.busy.get(id) === done) this.busy.delete(id);
      unlock();
    }
  }

  begin(id: string, name: string, size: number) {
    return this.exclusive(id, async () => {
      const dir = this.dir(id, true);
      const file = path.join(dir, 'source' + extension(name));
      if (this.pending.has(id) || !Number.isSafeInteger(size) || size < 1)
        throw invalid();
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await directory(this.root);
      try {
        await lstat(this.dir(id));
        throw invalid();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await mkdir(dir, { mode: 0o700 });
      try {
        const handle = await open(file, 'wx', 0o600);
        this.pending.set(id, {
          name,
          path: file,
          size,
          written: 0,
          handle,
          hash: createHash('sha256'),
        });
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    });
  }

  append(id: string, offset: number, bytes: Uint8Array) {
    return this.exclusive(id, async () => {
      const upload = this.pending.get(id);
      if (
        !upload?.handle ||
        offset !== upload.written ||
        !(bytes instanceof Uint8Array) ||
        !bytes.byteLength ||
        bytes.byteLength > chunkLimit ||
        bytes.byteLength > upload.size - offset
      )
        throw invalid();
      await upload.handle.writeFile(bytes);
      upload.hash.update(bytes);
      upload.written += bytes.byteLength;
    });
  }

  finish(id: string) {
    return this.exclusive(id, async () => {
      const upload = this.pending.get(id);
      if (!upload?.handle || upload.written !== upload.size) throw invalid();
      const { handle } = upload;
      await handle.sync();
      await handle.close();
      upload.handle = undefined;
      const file = await quickFile(upload.path);
      await file.handle.close();
      if (file.size !== upload.size) throw invalid();
      upload.stamp = file.stamp;
      return upload.path;
    });
  }

  commit(id: string, note: string) {
    return this.publish(id, note);
  }
  // UTF-8 originals double as their own reading. No secondary copy of a
  // lengthy transcript or spreadsheet export is needed.
  commitText(id: string) {
    return this.publish(id, null);
  }
  private publish(id: string, note: string | null) {
    return this.exclusive(id, async () => {
      const upload = this.pending.get(id);
      if (
        !upload?.stamp ||
        (note === null
          ? sourceFormat(upload.name) !== 'text'
          : typeof note !== 'string' || !note.trim())
      )
        throw invalid();
      const dir = this.dir(id, true);
      await directory(dir);
      const file = await quickFile(upload.path);
      await file.handle.close();
      if (file.stamp !== upload.stamp) throw unavailable();
      let noteStamp: string | undefined;
      if (note !== null) {
        const notePath = path.join(dir, 'note.txt');
        await atomicWriteTextDurable(notePath, note);
        const saved = await quickFile(notePath);
        noteStamp = saved.stamp;
        await saved.handle.close();
      }
      await atomicWriteTextDurable(
        path.join(dir, 'entry.json'),
        JSON.stringify({
          name: upload.name,
          stamp: upload.stamp,
          sha256: upload.hash.digest('hex'),
          noteStamp,
          noteDigest:
            note === null
              ? undefined
              : createHash('sha256').update(note).digest('hex'),
          raw: note === null,
        })
      );
      // One rename publishes both the original and its complete reading.
      await rename(dir, this.dir(id));
      this.unpublished.add(id);
      this.pending.delete(id);
      await fsyncDirectory(this.root);
    });
  }

  abort(id: string) {
    return this.exclusive(id, async () => {
      const upload = this.pending.get(id);
      if (!upload) return;
      this.pending.delete(id);
      await upload.handle?.close().catch(() => {});
      await rm(this.dir(id, true), {
        recursive: true,
        force: true,
        maxRetries: 3,
      });
    });
  }
  // The renderer may cancel while finish() is handing back the result.
  // Only a new, never-referenced upload can be abandoned this way.
  async abandon(id: string) {
    await this.abort(id);
    return this.exclusive(id, async () => {
      if (!this.unpublished.delete(id)) return false;
      await directory(this.root);
      await rm(this.dir(id), { recursive: true, force: true, maxRetries: 3 });
      return true;
    });
  }
  async abortAll() {
    await Promise.allSettled(
      [...new Set([...this.busy.keys(), ...this.pending.keys()])].map(id =>
        this.abort(id)
      )
    );
  }

  private async entry(id: string) {
    const dir = this.dir(id);
    await directory(this.root);
    await directory(dir);
    const { name, stamp, raw, sha256, noteStamp, noteDigest } = JSON.parse(
      await text(path.join(dir, 'entry.json'))
    ) as {
      name: string;
      stamp: string;
      raw: boolean;
      sha256?: string;
      noteStamp?: string;
      noteDigest?: string;
    };
    const file = path.join(dir, 'source' + extension(name));
    return { name, stamp, path: file, dir, raw, sha256, noteStamp, noteDigest };
  }

  // Filesystem identity can change after restoring a backup. Revalidate
  // the bytes once in that case; subsequent seeks use the verified stamp.
  private async verified(
    file: string,
    stamp: string | undefined,
    digest: string | undefined
  ) {
    const input = await quickFile(file);
    try {
      // The first Quick chat prototype recorded inode, mtime and size.
      // Accept only an exact match of those original fields for its files.
      const [, inode, , modified, size] = input.stamp.split(':');
      const legacy = !digest && stamp === [inode, modified, size].join(':');
      if (stamp && input.stamp !== stamp && !legacy) {
        if (!digest) throw unavailable();
        if (this.restored.get(digest) !== input.stamp) {
          if ((await hashOriginal(input.handle)) !== digest)
            throw unavailable();
          if (this.restored.size >= 64) this.restored.clear();
          this.restored.set(digest, input.stamp);
        }
      }
      return input;
    } catch (error) {
      await input.handle.close();
      throw error;
    }
  }

  private async noteFile(id: string) {
    const entry = await this.entry(id);
    if (entry.raw && sourceFormat(entry.name) !== 'text') throw unavailable();
    const note = entry.raw
      ? await this.verified(entry.path, entry.stamp, entry.sha256)
      : await this.verified(
          path.join(entry.dir, 'note.txt'),
          entry.noteStamp,
          entry.noteDigest
        );
    return note.handle;
  }
  async readNote(id: string) {
    let handle: FileHandle | undefined;
    try {
      handle = await this.noteFile(id);
      return await handle.readFile('utf8');
    } catch {
      throw unavailable();
    } finally {
      await handle?.close();
    }
  }

  // Offsets are bytes. Each chunk owns every code point that begins within
  // it, even if its final bytes spill into the next chunk.
  async readNoteChunk(id: string, offset: number, length: number) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > chunkLimit
    )
      throw invalid();
    let handle: FileHandle | undefined;
    try {
      handle = await this.noteFile(id);
      const bytes = Buffer.allocUnsafe(length + 3);
      let used = 0;
      while (used < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          used,
          bytes.length - used,
          offset + used
        );
        if (!bytesRead) break;
        used += bytesRead;
      }
      const continuation = (n: number) =>
        n < used && (bytes[n] & 0xc0) === 0x80;
      let start = 0,
        end = Math.min(length, used);
      while (continuation(start)) start++;
      while (continuation(end)) end++;
      return bytes.toString('utf8', start, end);
    } catch {
      throw unavailable();
    } finally {
      await handle?.close();
    }
  }
  async original(id: string) {
    try {
      const { name, path: file, stamp, sha256 } = await this.entry(id);
      if (!stamp) throw unavailable();
      const original = await this.verified(file, stamp, sha256);
      await original.handle.close();
      return { name, path: file, stamp: original.stamp };
    } catch {
      throw unavailable();
    }
  }

  // Called after loading or durably saving a workspace. Only a transition
  // from referenced to unreferenced deletes an original. A recovered older
  // workspace, background uploads and soft-deleted chats cannot lose files.
  collect(keep: ReadonlySet<string>) {
    const current = new Set(keep);
    for (const id of current) this.unpublished.delete(id);
    this.maintenance = this.maintenance
      .catch(() => {})
      .then(async () => {
        const previous = this.previous;
        this.previous = current;
        if (!previous) {
          const entries = await readdir(this.root, {
            withFileTypes: true,
          }).catch(() => []);
          for (const entry of entries) {
            if (!entry.isDirectory() || !entry.name.endsWith('.upload'))
              continue;
            const id = entry.name.slice(0, -7);
            if (!validId.test(id)) continue;
            await this.exclusive(id, async () => {
              if (this.pending.has(id)) return;
              await directory(this.root);
              await rm(this.dir(id, true), {
                recursive: true,
                force: true,
                maxRetries: 3,
              });
            });
          }
          return;
        }
        const failed: unknown[] = [];
        for (const id of previous) {
          if (current.has(id) || !validId.test(id)) continue;
          await this.exclusive(id, async () => {
            await directory(this.root);
            await rm(this.dir(id), {
              recursive: true,
              force: true,
              maxRetries: 3,
            });
          }).catch(error => {
            // A Windows player may still hold the file. Retry this one
            // next time without blocking the other deletions.
            current.add(id);
            failed.push(error);
          });
        }
        if (failed.length)
          throw new AggregateError(
            failed,
            'Could not remove all detached originals.'
          );
      });
    return this.maintenance;
  }
}

let store: QuickStore | undefined;
export function getQuickStore() {
  return (store ??= new QuickStore(
    path.join(app.getPath('userData'), 'quick-attachments')
  ));
}
