import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { hashOriginal, openOriginalFile } from '../discovery/original';
import { ModelError } from '../models/model-error';
import type { SavedJob } from './tool-queue';

export const digestBytes = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');

export type RecordingSelection = { fingerprint: string; sha256?: string };
export async function captureSelections(paths: string[]) {
  const selected: (RecordingSelection | undefined)[] = [];
  // Bound open descriptors for folder-sized drops. On coarse filesystems an
  // edit could preserve all the stat fields, so pin the bytes immediately.
  let next = 0;
  const select = async () => {
    while (next < paths.length) {
      const i = next++;
      const input = await openOriginalFile(paths[i]).catch(() => undefined);
      if (!input) continue;
      try {
        const { fingerprint } = input;
        const sha256 = !input.stableForQuery
          ? await hashOriginal(input.handle)
          : undefined;
        await input.check();
        selected[i] = { fingerprint, sha256 };
      } catch {
        // An unavailable selection is a failed job, never a deferred path.
      } finally {
        await input.handle.close();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, select));
  return selected;
}

export async function selectedDigest(job: SavedJob) {
  const changed = new ModelError(
    'The selected recording changed. Add the file again.'
  );
  if (!job.selection) throw changed;
  const input = await openOriginalFile(job.path).catch(() => {
    throw new ModelError(
      'Reconnect the drive or restore the original recording, then retry.'
    );
  });
  try {
    if (input.fingerprint !== job.selection.fingerprint) throw changed;
    const sha256 = job.selection.sha256 ?? (await hashOriginal(input.handle));
    await input.check();
    return sha256;
  } finally {
    await input.handle.close();
  }
}

function atomic(file: string, data: string, mirror?: string) {
  const temp = join(dirname(file), randomUUID() + '.tmp');
  const previous = temp + '.previous';
  let moved = false;
  try {
    // A full disk must leave both copies of the last commit available.
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
    if (mirror) {
      try {
        renameSync(mirror, previous);
        moved = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    try {
      renameSync(temp, file);
    } catch (error) {
      if (moved && mirror) renameSync(previous, mirror);
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
  if (moved) {
    try {
      rmSync(previous, { force: true });
    } catch {
      // A cleanup error after the commit must not reject an accepted batch.
    }
  }
}

export function persistQueue(file: string, jobs: SavedJob[]) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const payload = JSON.stringify(jobs);
  const data = JSON.stringify({
    version: 1,
    jobs,
    sha256: digestBytes(payload),
    // A single broken entry need not cost the rest of a large queue.
    checks: jobs.map(job => digestBytes(JSON.stringify(job))),
  });
  // The primary rename is the commit point. Invalidate a stale mirror before
  // committing a deletion so recovery can never resurrect removed jobs.
  atomic(file, data, file + '.backup');
  try {
    atomic(file + '.backup', data);
  } catch {
    // The primary is durable. Rejecting the add now would invite a duplicate.
  }
}
const sha = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function validJob(j: SavedJob) {
  return (
    j &&
    typeof j.id === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(j.id) &&
    typeof j.path === 'string' &&
    isAbsolute(j.path) &&
    basename(j.path) === j.name &&
    (j.kind === 'audio' || j.kind === 'video') &&
    ['running', 'paused', 'queued', 'failed', 'ready'].includes(j.state) &&
    (!j.selection ||
      (typeof j.selection.fingerprint === 'string' &&
        (!j.selection.sha256 || sha(j.selection.sha256)))) &&
    (!j.fileId || typeof j.fileId === 'string') &&
    (!j.reportDigest || sha(j.reportDigest)) &&
    (!j.reprintDigest || sha(j.reprintDigest))
  );
}

export function loadQueue(file: string, onRecovery?: () => void): SavedJob[] {
  const salvage = new Map<string, SavedJob>();
  let damaged = false;
  for (const candidate of [file, file + '.backup']) {
    let raw: string;
    try {
      raw = readFileSync(candidate, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      /* Try the mirror. */
    }
    const legacy = Array.isArray(data);
    const jobs: SavedJob[] = legacy
      ? data
      : Array.isArray(data?.jobs)
        ? data.jobs
        : [];
    const seen = new Set<string>();
    const intact = jobs.filter(
      j => validJob(j) && !seen.has(j.id) && seen.add(j.id)
    );
    if (
      intact.length === jobs.length &&
      (legacy ||
        (data?.version === 1 &&
          Array.isArray(data.jobs) &&
          data.sha256 === digestBytes(JSON.stringify(jobs))))
    ) {
      if (candidate !== file) atomic(file, raw);
      return intact;
    }
    // Prefer either complete copy. Only if both are damaged can we use
    // individually verified records. ToolQueue reopens unfinished work paused.
    if (data?.version === 1 && Array.isArray(data.checks)) {
      jobs.forEach((job, index) => {
        if (
          validJob(job) &&
          !salvage.has(job.id) &&
          data.checks[index] === digestBytes(JSON.stringify(job))
        )
          salvage.set(job.id, job);
      });
    }
    damaged = true;
    renameSync(candidate, candidate + '.damaged-' + randomUUID());
  }
  const jobs = [...salvage.values()];
  if (damaged) {
    persistQueue(file, jobs);
    onRecovery?.();
  }
  return jobs;
}

export async function writeVerifiedFile(file: string, bytes: Buffer | string) {
  const tmp = join(dirname(file), randomUUID() + '.tmp');
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, file);
    return digestBytes(bytes);
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function verifyReport(file: string, expected?: string) {
  if (!expected) return false;
  try {
    const input = await openOriginalFile(file);
    try {
      if (!input.size || (await hashOriginal(input.handle)) !== expected)
        return false;
      await input.check();
      return true;
    } finally {
      await input.handle.close();
    }
  } catch {
    return false;
  }
}

export async function readVerifiedFile(file: string, digest: string) {
  const bytes = await readFile(file);
  if (digestBytes(bytes) !== digest)
    throw new Error('Saved report data changed.');
  return bytes;
}
