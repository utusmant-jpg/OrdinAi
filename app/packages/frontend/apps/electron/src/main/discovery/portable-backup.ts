import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
} from 'node:crypto';
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import type { PortableReport } from '../../shared/ordin-discovery';
import { unsafeFileName } from '../file-names';
import { fsyncDirectory } from '../workspace-store';
import { OriginalError } from './original';
import { type DiscoveryStore, validProjectId } from './store';

// Binary format 1. The public header contains just a version and random salt.
// Independent GCM frames bound memory even for multi-gigabyte recordings.
// The strictly increasing nonce also authenticates ordering. The final sealed
// checksum manifest is mandatory, including for a project with no originals.
const magic = Buffer.from('ORDIN-MATTER-1\n');
const chunk = 4 * 1024 * 1024;
const limit = 64 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const sha = /^[a-f0-9]{64}$/;
type Entry = { name: string; size: number; sha256: string };
export class BackupError extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok)
    throw new BackupError(
      'Invalid or incomplete project backup. Check the passphrase and choose an intact backup.'
    );
}
async function derive(passphrase: string, salt: Buffer) {
  if (
    !(
      typeof passphrase === 'string' &&
      passphrase.length >= 12 &&
      passphrase.length <= 4096
    )
  )
    throw new BackupError('Use a passphrase of 12 to 4,096 characters.');
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      passphrase,
      salt,
      32,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key))
    )
  );
}
async function exact(file: FileHandle, size: number) {
  const bytes = Buffer.allocUnsafe(size);
  for (let pos = 0; pos < size;) {
    const { bytesRead } = await file.read(bytes, pos, size - pos, null);
    check(bytesRead);
    pos += bytesRead;
  }
  return bytes;
}
function frames(file: FileHandle, key: Buffer) {
  let seq = 0;
  function nonce() {
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64BE(BigInt(seq++), 4);
    return iv;
  }
  return {
    async seal(bytes: Buffer) {
      if (!bytes.length || bytes.length > limit)
        throw new BackupError(
          'Project metadata exceeds the 64 MiB portable backup limit. Keep the source profile and its originals.'
        );
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      const enc = createCipheriv('aes-256-gcm', key, nonce());
      enc.setAAD(length);
      await file.writeFile(
        Buffer.concat([
          length,
          enc.update(bytes),
          enc.final(),
          enc.getAuthTag(),
        ])
      );
    },
    async read(expected?: number) {
      const length = await exact(file, 4);
      const n = length.readUInt32BE();
      check(n > 0 && n <= limit && (expected === undefined || expected === n));
      const data = await exact(file, n + 16);
      const dec = createDecipheriv('aes-256-gcm', key, nonce());
      dec.setAAD(length);
      dec.setAuthTag(data.subarray(n));
      try {
        return Buffer.concat([dec.update(data.subarray(0, n)), dec.final()]);
      } catch {
        throw new BackupError(
          'Wrong passphrase or changed backup. No project was added.'
        );
      }
    },
  };
}
function workPath(root: string, projectId: string) {
  check(/^[\w-]{1,120}$/.test(projectId));
  return path.join(path.dirname(path.dirname(root)), 'work', projectId);
}
function workEntry(name: string) {
  const [, folder, file, page] = name.split('/');
  if (folder === 'assets')
    return /^work\/assets\/(?:[\w-]{1,80}\.(?:png|jpe?g|gif|webp)(?:\.json)?|(?:places|route)-[a-f0-9]{8,32}\.json)$/i.test(
      name
    );
  if (!uuid.test(folder)) return false;
  if (name.split('/').length === 4 && file === 'previews')
    return /^(?:preview-\d+\.png|document\.pdf)$/.test(page);
  return (
    name.split('/').length === 3 &&
    /^(?:work\.json|page\.json|(?:source|fallback)\.html|file\.(?:docx|pptx|xlsx|pdf|png)|visual-[\w-]+\.png)$/.test(
      file
    )
  );
}
function allowed(name: string, ids: Set<string>) {
  if (
    ['case-memory.json', 'case-brain.json', 'file-readings.json'].includes(name)
  )
    return true;
  if (name.startsWith('work/')) return workEntry(name);
  if (/^preparation-v1\/(?:models|[a-f0-9]{64})\.json$/.test(name)) return true;
  const parts = name.split('/');
  if (!ids.has(parts[0]) || !uuid.test(parts[0])) return false;
  if (parts.length === 3)
    return (
      /^recording-index-v[12]$/.test(parts[1]) &&
      /^(?:summary|plan|inspection-error|step-\d+|batch-\d+)\.json$/.test(
        parts[2]
      )
    );
  if (parts.length !== 2) return false;
  const file = parts[1];
  return (
    [
      'record.json',
      'original',
      'text-index-v1.bin',
      'text-rows-v1.bin',
      'redacted-derivatives.json',
      'pdf-pending.json',
    ].includes(file) ||
    /^pdf-(?:retry-)?\d+\.json$/.test(file) ||
    (file.endsWith('.json') &&
      uuid.test(file.slice(0, -5).replace(/^comparison-/, '')))
  );
}

type Snapshot = { projectId: string; ids: Set<string> };
function projectSnapshot(text: string): Snapshot {
  if (typeof text !== 'string' || Buffer.byteLength(text) > limit)
    throw new BackupError(
      'Project metadata exceeds the 64 MiB portable backup limit. Keep the source profile and its originals.'
    );
  const data = JSON.parse(text);
  const state = data?.workspace;
  const projectId = state?.projects?.[0]?.id;
  check(
    data?.version === 1 &&
      validProjectId(projectId) &&
      state.projects.length === 1
  );
  for (const list of [state.files, state.threads, state.reviews]) {
    check(
      Array.isArray(list) && list.every(item => item?.projectId === projectId)
    );
  }
  const ids = new Set<string>();
  for (const file of state.files) {
    check(
      typeof file.id === 'string' && uuid.test(file.id) && !ids.has(file.id)
    );
    ids.add(file.id);
  }
  return { projectId, ids };
}
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

async function inventory(root: string, ids: Set<string>, work: string) {
  const names: string[] = [];
  for (const file of await readdir(root).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' && !ids.size) return [];
    throw e;
  }))
    if (allowed(file, ids)) names.push(file);
  for (const id of ids) {
    const dir = path.join(root, id);
    check((await lstat(dir)).isDirectory());
    for (const file of await readdir(dir)) {
      const name = id + '/' + file;
      if (/^recording-index-v[12]$/.test(file)) {
        check((await lstat(path.join(dir, file))).isDirectory());
        for (const entry of await readdir(path.join(dir, file))) {
          const sub = name + '/' + entry;
          if (allowed(sub, ids)) names.push(sub);
        }
      } else if (file !== 'original' && allowed(name, ids)) names.push(name);
    }
  }
  async function collect(dir: string, prefix: string, depth: number) {
    try {
      check((await lstat(dir)).isDirectory());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + '/' + entry.name;
      if (
        entry.isDirectory() &&
        depth > 0 &&
        (entry.name === 'assets' ||
          entry.name === 'previews' ||
          uuid.test(entry.name))
      ) {
        await collect(path.join(dir, entry.name), name, depth - 1);
      } else if (allowed(name, ids)) names.push(name);
    }
  }
  await collect(path.join(root, 'preparation-v1'), 'preparation-v1', 0);
  await collect(work, 'work', 2);
  return names.sort();
}

async function fingerprint(file: FileHandle) {
  const s = await file.stat({ bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}
async function hashFile(filename: string) {
  const file = await open(filename, 'r');
  try {
    const hash = createHash('sha256');
    for await (const bytes of file.createReadStream({ autoClose: false }))
      hash.update(bytes);
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}

export async function exportPortableProject(
  store: DiscoveryStore,
  target: string,
  text: string,
  passphrase: string
): Promise<PortableReport> {
  const { projectId, ids } = projectSnapshot(text);
  const root = store.directory(projectId);
  const exists = await lstat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  );
  if (exists)
    throw new BackupError(
      'Choose a new filename. Existing backups are never overwritten.'
    );
  const listed = await store.list(projectId);
  if (listed.length !== ids.size || !listed.every(file => ids.has(file.id)))
    throw new BackupError(
      'The saved file list differs from the project. Reopen the project and check for missing files before exporting.'
    );
  const work = workPath(root, projectId);
  const resolveEntry = (name: string) =>
    name.startsWith('work/')
      ? path.join(work, name.slice(5))
      : path.join(root, name);
  const names = await inventory(root, ids, work);
  if (
    names.length + listed.length > 500000 ||
    names.some(name => name.length >= 256)
  )
    throw new BackupError(
      'The project has too many reading files or a path is too long for this backup format. Keep your current profile and originals.'
    );
  const salt = randomBytes(16);
  const key = await derive(passphrase, salt);
  const temp = path.join(
    path.dirname(target),
    '.ordin-' + randomUUID() + '.tmp'
  );
  const out = await open(temp, 'wx', 0o600);
  const writer = frames(out, key);
  const entries: Entry[] = [];
  const missing: string[] = [];
  let originals = 0;
  async function add(name: string, input: FileHandle, size: number) {
    const hash = createHash('sha256');
    await writer.seal(json({ name, size }));
    for (let pos = 0; pos < size; pos += chunk) {
      const data = await exact(input, Math.min(chunk, size - pos));
      hash.update(data);
      await writer.seal(data);
    }
    const sha256 = hash.digest('hex');
    entries.push({ name, size, sha256 });
    return sha256;
  }
  try {
    await out.writeFile(Buffer.concat([magic, salt]));
    const workspace = Buffer.from(text);
    await writer.seal(workspace);
    for (const file of listed) {
      let original;
      try {
        original = await store.openOriginal(projectId, file.id);
      } catch (error) {
        if (!(error instanceof OriginalError)) throw error;
        missing.push(
          file.name +
            (error.state === 'changed' ? ' (changed)' : ' (unavailable)')
        );
        continue;
      }
      try {
        const hash = await add(
          file.id + '/original',
          original.handle,
          original.size
        );
        check(!original.sha256 || hash === original.sha256);
        await original.check();
        await original.checkLink();
        originals++;
      } finally {
        await original.handle.close();
      }
    }
    // Never publish a mixture of an old record and new readings.
    const observed = new Map<string, string>();
    for (const name of names) {
      const filename = resolveEntry(name);
      check((await lstat(filename)).isFile());
      const input = await open(filename, 'r');
      try {
        observed.set(name, await fingerprint(input));
        await add(name, input, (await input.stat()).size);
      } finally {
        await input.close();
      }
    }
    await validateRecords(root, root, { projectId, ids }, entries, text, false);
    await validateSidecars(projectId, entries, resolveEntry, text);
    const latest = await inventory(root, ids, work);
    if (JSON.stringify(latest) !== JSON.stringify(names))
      throw new BackupError(
        'Reading files changed during export. Let processing finish and try again.'
      );
    for (const [name, before] of observed) {
      const after = await lstat(resolveEntry(name), { bigint: true });
      if (
        before !==
        [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join(
          '/'
        )
      )
        throw new BackupError(
          'Reading files changed during export. Let processing finish and try again.'
        );
    }
    const manifest = json({
      version: 1,
      workspace: digest(workspace),
      entries,
    });
    await writer.seal(manifest);
    await out.sync();
    await out.close();
    const checksum = await hashFile(temp);
    try {
      await link(temp, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new BackupError(
          'Choose a new filename. Existing backups are never overwritten.'
        );
      throw error;
    }
    await fsyncDirectory(path.dirname(target));
    return { projectId, originals, missing, checksum };
  } finally {
    key.fill(0);
    await out.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

const pendingMarker = '.ordin-restore-pending';
async function destinationPending(root: string, checksum: string) {
  try {
    check((await lstat(root)).isDirectory());
    if (
      (await readFile(path.join(root, pendingMarker), 'utf8').catch(
        () => ''
      )) === checksum
    )
      return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  throw new BackupError(
    'This project already exists on this device. Its files were left unchanged. Restore into a clean profile.'
  );
}

async function ensureNew(root: string) {
  try {
    await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new BackupError(
    'This project already exists on this device. Its files were left unchanged. Restore into a clean profile.'
  );
}

// Verify the references using the actual snapshot on both sides. An exporter
// must not report success for an archive the same version cannot restore.
async function validateSidecars(
  projectId: string,
  entries: Entry[],
  resolveEntry: (name: string) => string,
  text: string
) {
  const names = new Set(entries.map(entry => entry.name));
  const workspace = JSON.parse(text).workspace;
  function productError(): never {
    throw new BackupError(
      'A generated file is missing, damaged or belongs to a different project. Check the project’s documents and visuals before trying again.'
    );
  }
  for (const thread of workspace.threads) {
    for (const message of thread.messages ?? []) {
      for (const ref of message.workProducts ?? []) {
        if (!uuid.test(ref.id) || !names.has('work/' + ref.id + '/work.json'))
          productError();
      }
    }
  }
  for (const { name } of entries) {
    if (
      name.startsWith('work/') &&
      !name.startsWith('work/assets/') &&
      !names.has('work/' + name.split('/')[1] + '/work.json')
    )
      productError();
    if (!name.endsWith('.json')) continue;
    if (
      !name.startsWith('work/') &&
      !name.startsWith('preparation-v1/') &&
      !['case-memory.json', 'case-brain.json', 'file-readings.json'].includes(
        name
      )
    )
      continue;
    const raw = await readFile(resolveEntry(name), 'utf8');
    let value;
    try {
      value = JSON.parse(raw, (key, value: unknown) => {
        if (key === 'projectId' && value !== projectId)
          throw new BackupError(
            'A saved record belongs to another project. Check the project’s records before trying again.'
          );
        if (
          /^(?:apiKey|accessToken|refreshToken|authorization|password|passphrase|cookies?|session|publisherSession)$/i.test(
            key
          )
        )
          throw new BackupError(
            'A saved record contains account information. It cannot be included in a portable project.'
          );
        return value;
      });
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError(
        'A saved reading or project record is damaged. Recover it from an earlier backup before trying again.'
      );
    }
    if (name.startsWith('work/') && name.endsWith('/work.json')) {
      if (
        !(
          value?.projectId === projectId &&
          value.id === name.split('/')[1] &&
          typeof value.fileName === 'string' &&
          !unsafeFileName(value.fileName) &&
          ['docx', 'pptx', 'xlsx', 'png', 'pdf'].includes(value.kind) &&
          value.fileName.endsWith('.' + value.kind)
        )
      )
        productError();
      const revision = value.kind === 'png' && value.revision;
      if (
        revision &&
        (typeof revision !== 'string' || !/^[\w-]{1,120}$/.test(revision))
      )
        productError();
      const artifact =
        (revision ? 'visual-' + revision : 'file') + '.' + value.kind;
      if (value.delivered && !names.has('work/' + value.id + '/' + artifact))
        productError();
    }
    if (name.startsWith('preparation-v1/')) {
      if (value?.version !== 1)
        throw new BackupError(
          'Unsupported saved processing format. Use an up-to-date version of Ordin.'
        );
      if (name === 'preparation-v1/models.json') continue;
      const key = name.split('/')[1].slice(0, -5);
      const identity = {
        version: 1,
        projectId,
        sha256: value.sha256,
        model: value.model,
        unit: value.unit,
      };
      if (
        value.projectId !== projectId ||
        digest(json(identity)) !== key ||
        !(
          value.state === 'submitted' ||
          (value.state === 'complete' &&
            value.result !== undefined &&
            value.checksum === digest(json([key, value.result])))
        )
      )
        throw new BackupError(
          'A saved processing record failed verification. Recover it from a prior backup and check provider usage before retrying.'
        );
    }
  }
}

async function validateRecords(
  stage: string,
  root: string,
  snapshot: Snapshot,
  entries: Entry[],
  text: string,
  install: boolean
) {
  const hashes = new Map(entries.map(item => [item.name, item]));
  const state = JSON.parse(text).workspace;
  const missing: string[] = [];
  let originals = 0;
  for (const file of state.files) {
    const id = file.id;
    const filename = path.join(stage, id, 'record.json');
    const record = JSON.parse(await readFile(filename, 'utf8'));
    check(
      record.file?.id === id &&
        record.file.projectId === snapshot.projectId &&
        record.file.name === file.name &&
        record.file.size === file.size
    );
    const readingError = () =>
      new BackupError(
        'A saved reading for “' +
          file.name +
          '” is missing or damaged. Recover the project from an earlier backup before trying again.'
      );
    if (
      !uuid.test(record.version) ||
      !hashes.has(id + '/' + record.version + '.json')
    )
      throw readingError();
    const expectedHash =
      record.original?.sha256 ?? record.sha256 ?? record.file.sha256;
    const readShard = async (key: string) => {
      if (!hashes.has(id + '/' + key)) throw readingError();
      try {
        const rows = JSON.parse(
          await readFile(path.join(stage, id, key), 'utf8')
        );
        if (
          !Array.isArray(rows) ||
          rows.some(
            row =>
              typeof row?.text !== 'string' || typeof row.locator !== 'string'
          )
        )
          throw readingError();
        return rows;
      } catch {
        throw readingError();
      }
    };
    const validateChain = async (start: string, page?: string) => {
      const seen = new Set<string>();
      let version: string | undefined = start;
      while (version !== undefined) {
        if (
          typeof version !== 'string' ||
          !uuid.test(version) ||
          seen.has(version)
        )
          throw readingError();
        seen.add(version);
        const rows = await readShard(version + '.json');
        if (
          page &&
          (!rows.length ||
            rows.some(
              (row, i) =>
                row.locator !==
                'OCR page ' + page + (i ? ', part ' + (i + 1) : '')
            ))
        )
          throw readingError();
        const reading = rows[0]?.reading;
        if (!reading) {
          if (version !== start) throw readingError();
          break;
        }
        if (
          reading.version !== 1 ||
          reading.readingId !== version ||
          reading.originalSha256 !== expectedHash ||
          rows.some(
            row =>
              row.reading?.readingId !== version ||
              row.reading.originalSha256 !== expectedHash
          )
        )
          throw readingError();
        version = reading.previousReadingId;
      }
    };
    await validateChain(record.version);
    for (const [page, version] of Object.entries(record.visionPages ?? {})) {
      if (typeof version !== 'string' || !/^[1-9]\d*$/.test(page))
        throw readingError();
      await validateChain(version, page);
    }
    for (const first of record.pdfBatches ?? []) {
      if (!/^(?:retry-)?\d+$/.test(String(first))) throw readingError();
      await readShard('pdf-' + first + '.json');
    }
    if (record.file.textIndexed && !hashes.has(id + '/text-index-v1.bin'))
      throw readingError();
    const copy = hashes.get(id + '/original');
    const expected =
      record.original?.sha256 ??
      record.sha256 ??
      record.file.sha256 ??
      copy?.sha256;
    check(
      typeof expected === 'string' &&
        sha.test(expected) &&
        (!file.sha256 || file.sha256 === expected) &&
        (!record.file.sha256 || record.file.sha256 === expected)
    );
    if (copy) check(copy.sha256 === expected && copy.size === file.size);
    if (!install) continue;
    // A path on the export machine never authorizes access to that path here.
    // Missing originals must be relinked explicitly against their saved hash.
    if (record.original?.path && !record.archivedOriginal)
      record.archivedOriginal = {
        path: record.original.path,
        sha256: expected,
      };
    if (copy) {
      delete record.original;
      delete record.file.originalStorage;
      record.sha256 = expected;
      originals++;
    } else {
      record.original = {
        path: path.join(root, id, 'missing-original'),
        sha256: expected,
      };
      record.file.originalStorage = 'linked';
      missing.push(file.name);
    }
    const output = await open(filename, 'w', 0o600);
    try {
      const rebased = json(record);
      // Rebinding links changes only record.json. Keep the post-migration
      // digest for the last check before publication or an interrupted retry.
      const entry = hashes.get(id + '/record.json');
      check(entry);
      entry.sha256 = digest(rebased);
      await output.writeFile(rebased);
      await output.sync();
    } finally {
      await output.close();
    }
  }
  return { missing, originals };
}

// A hard exit can leave a private, unpublished staging directory. Never
// remove a directory owned by another living process or an ordinary matter.
export async function cleanInterruptedRestores(root: string) {
  const rows = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const row of rows) {
    const match = /^\.ordin-restore-(\d+)-[A-Za-z0-9]{6}$/.exec(row.name);
    if (!match || !row.isDirectory()) continue;
    try {
      process.kill(Number(match[1]), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH')
        await rm(path.join(root, row.name), { recursive: true, force: true });
    }
  }
}

// Compare all files, including the absence of unrelated artifacts. An
// interrupted publication must never absorb subsequent edits or new files.
async function verifyPublication(
  directory: string,
  entries: Entry[],
  previousChecksum?: string
) {
  const expected = new Map(entries.map(entry => [entry.name, entry.sha256]));
  const folders = new Set<string>();
  for (const { name } of entries) {
    let dir = path.posix.dirname(name);
    while (dir !== '.') {
      folders.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  if (previousChecksum)
    expected.set(pendingMarker, digest(Buffer.from(previousChecksum)));
  const changed = () =>
    new BackupError(
      'Files changed during restore. No existing files were replaced. Check the project folder and restore into a clean profile.'
    );
  async function walk(folder: string, prefix: string) {
    if (!(await lstat(folder)).isDirectory()) throw changed();
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const name = prefix + item.name;
      const file = path.join(folder, item.name);
      if (item.isDirectory() && folders.has(name)) {
        await walk(file, name + '/');
      } else {
        const hash = expected.get(name);
        if (!item.isFile() || !hash || (await hashFile(file)) !== hash)
          throw changed();
        expected.delete(name);
      }
    }
    if (!previousChecksum) await fsyncDirectory(folder);
  }
  await walk(directory, '');
  if (expected.size) throw changed();
}

export async function stagePortableProject(
  store: DiscoveryStore,
  filename: string,
  passphrase: string
) {
  const input = await open(filename, 'r');
  let key: Buffer | undefined;
  let stage: string | undefined;
  try {
    check((await input.stat()).isFile());
    const before = await fingerprint(input);
    if (!(await exact(input, magic.length)).equals(magic))
      throw new BackupError(
        'Choose an Ordin .ordinproject file. Use Restore workspace backup for a .json backup.'
      );
    key = await derive(passphrase, await exact(input, 16));
    const reader = frames(input, key);
    const workspace = await reader.read();
    const text = workspace.toString('utf8');
    const snapshot = projectSnapshot(text);
    const { projectId, ids } = snapshot;
    const root = store.directory(projectId);
    const checksum = await hashFile(filename);
    const resume = await destinationPending(root, checksum);
    await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
    stage = await mkdtemp(
      path.join(path.dirname(root), '.ordin-restore-' + process.pid + '-')
    );
    const entries: Entry[] = [];
    const seen = new Set<string>();
    while (true) {
      const frame = await reader.read();
      const header = JSON.parse(frame.toString('utf8'));
      if (header.version !== undefined) {
        check(
          frame.equals(
            json({ version: 1, workspace: digest(workspace), entries })
          )
        );
        check(!(await input.read(Buffer.alloc(1), 0, 1, null)).bytesRead);
        break;
      }
      const { name, size } = header;
      check(
        typeof name === 'string' &&
          name.length < 256 &&
          allowed(name, ids) &&
          !seen.has(name) &&
          seen.size < 500000 &&
          Number.isSafeInteger(size) &&
          size >= 0
      );
      seen.add(name);
      const target = path.join(stage, name);
      await mkdir(path.dirname(target), { mode: 0o700, recursive: true });
      const output = await open(target, 'wx', 0o600);
      const hash = createHash('sha256');
      try {
        for (let pos = 0; pos < size; pos += chunk) {
          const bytes = await reader.read(Math.min(chunk, size - pos));
          hash.update(bytes);
          await output.writeFile(bytes);
        }
        await output.sync();
      } finally {
        await output.close();
      }
      entries.push({ name, size, sha256: hash.digest('hex') });
    }
    if ((await fingerprint(input)) !== before)
      throw new BackupError(
        'The selected backup changed during restore. Choose a stable copy and try again.'
      );
    const result = await validateRecords(
      stage,
      root,
      snapshot,
      entries,
      text,
      true
    );
    const work = workPath(root, projectId);
    const hasWork = entries.some(entry => entry.name.startsWith('work/'));
    const resumeWork = await destinationPending(work, checksum);
    check(!resumeWork || hasWork);
    const directory = stage;
    await validateSidecars(
      projectId,
      entries,
      name => path.join(directory, name),
      text
    );

    const report = { projectId, checksum, ...result };
    // A hidden stage is never listed as a project. Only publish the complete
    // directory after the renderer also validates all work product.
    let finished = false;
    const cancel = async () => {
      if (!finished) await rm(directory, { recursive: true, force: true });
      finished = true;
    };
    let installed = false;
    const publish = async () => {
      check(!finished);
      await verifyPublication(directory, entries);
      if (resume)
        await verifyPublication(
          root,
          entries.filter(item => !item.name.startsWith('work/')),
          checksum
        );
      if (resumeWork)
        await verifyPublication(
          work,
          entries
            .filter(item => item.name.startsWith('work/'))
            .map(item => ({ ...item, name: item.name.slice(5) })),
          checksum
        );
      const marker = { mode: 0o600, flag: 'wx', flush: true } as const;
      if (!resume) {
        await ensureNew(root);
        await writeFile(path.join(directory, pendingMarker), checksum, marker);
      }
      if (hasWork && !resumeWork) {
        await mkdir(path.dirname(work), { recursive: true, mode: 0o700 });
        await ensureNew(work);
        await writeFile(
          path.join(directory, 'work', pendingMarker),
          checksum,
          marker
        );
        await rename(path.join(directory, 'work'), work);
        await fsyncDirectory(path.dirname(work));
      } else if (resumeWork) {
        await rm(path.join(directory, 'work'), {
          recursive: true,
          force: true,
        });
      }
      if (!resume) await rename(directory, root);
      else await rm(directory, { recursive: true, force: true });
      await fsyncDirectory(path.dirname(root));
      installed = finished = true;
    };
    const confirm = async () => {
      check(installed);
      await unlink(path.join(root, pendingMarker));
      if (hasWork) await unlink(path.join(work, pendingMarker));
    };
    return { report, text, cancel, publish, confirm };
  } catch (error) {
    if (stage) await rm(stage, { recursive: true, force: true });
    throw error;
  } finally {
    key?.fill(0);
    await input.close();
  }
}
