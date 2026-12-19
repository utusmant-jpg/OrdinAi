import type { WorkspaceSnapshot } from '@affine/electron/ordin-workspace';

import {
  emptyWorkspace,
  restoreWorkspaceParts,
  type SetAside,
  STORAGE_KEY,
  type WorkspaceState,
} from './workspace-state';

// Small workspaces keep their original storage format. A large case can
// exceed Web Storage's quota with citation snapshots and review tables. The
// main-process snapshot is the crash-durable copy; Web Storage remains for
// compatibility with existing profiles.
const overflowMarker = 'ordin:indexed-workspace:1';
const revisionKey = STORAGE_KEY + ':revision';
let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ordin-legal-workspace', 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}
async function largeRecord(value?: string, key = 'current') {
  const db = await openDatabase();
  return new Promise<string | undefined>((resolve, reject) => {
    const tx = db.transaction(
      'workspace',
      value === undefined ? 'readonly' : 'readwrite'
    );
    const store = tx.objectStore('workspace');
    const request =
      value === undefined ? store.get(key) : store.put(value, key);
    tx.oncomplete = () =>
      resolve(value === undefined ? request.result : undefined);
    tx.onabort = tx.onerror = () =>
      reject(tx.error ?? new Error('Local storage unavailable'));
  });
}
type StoredSnapshot = {
  revision: number;
  serialized: string;
};
function validStoredSnapshot(value: unknown): value is StoredSnapshot {
  const row = value as StoredSnapshot;
  return (
    !!row &&
    typeof row === 'object' &&
    Number.isSafeInteger(row.revision) &&
    row.revision >= 0 &&
    typeof row.serialized === 'string' &&
    row.serialized.length > 0
  );
}
function localRevision() {
  try {
    const value = Number(localStorage.getItem(revisionKey));
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}
async function readLocalSnapshot(): Promise<StoredSnapshot | undefined> {
  let raw = localStorage.getItem(STORAGE_KEY);
  if (raw === overflowMarker) {
    const stored = await largeRecord();
    if (typeof stored !== 'string') throw new Error('Missing local workspace');
    raw = stored;
  }
  if (raw === null) return undefined;
  return { revision: localRevision(), serialized: raw };
}
async function readDurableSnapshot(): Promise<StoredSnapshot | undefined> {
  const bridge = window.ordinWorkspace;
  if (!bridge) return undefined;
  const result = await bridge.load();
  if (!result.ok) throw new Error(result.error);
  if (!result.value) return undefined;
  const value: WorkspaceSnapshot = result.value;
  if (!validStoredSnapshot(value)) throw new Error('Invalid durable workspace');
  return { revision: value.revision, serialized: value.serialized };
}
async function writeDurableSnapshot(snapshot: StoredSnapshot) {
  const bridge = window.ordinWorkspace;
  if (!bridge) return;
  const result = await bridge.save({
    revision: snapshot.revision,
    serialized: snapshot.serialized,
  });
  if (!result.ok) throw new Error(result.error);
}
let migrating = false;
let pending: Promise<void> = Promise.resolve();
function writeLocalSnapshot(serialized: string): Promise<void> {
  if (!migrating && localStorage.getItem(STORAGE_KEY) !== overflowMarker) {
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
      return Promise.resolve();
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        error.name !== 'QuotaExceededError'
      )
        throw error;
    }
  }
  migrating = true;
  const write = pending.then(async () => {
    await largeRecord(serialized);
    localStorage.setItem(STORAGE_KEY, overflowMarker);
  });
  pending = write.catch(() => {});
  return write;
}
function writeLocalRevision(revision: number) {
  try {
    localStorage.setItem(revisionKey, String(revision));
  } catch {
    // The durable main-process snapshot carries the authoritative revision.
  }
}
let latestSave: Promise<void> = Promise.resolve();
export function workspaceSaveComplete() {
  return latestSave;
}
let lastRevision = 0;
function nextRevision() {
  lastRevision += 1;
  return lastRevision;
}
function rememberRevision(revision: number) {
  lastRevision = Math.max(lastRevision, revision);
}
async function mirrorMigration(
  selected: StoredSnapshot,
  durable: StoredSnapshot | undefined
) {
  if (durable?.serialized === selected.serialized) return;
  if (durable && durable.revision >= selected.revision) return;
  await writeDurableSnapshot(selected).catch(() => {});
}
export async function loadWorkspace() {
  let local: StoredSnapshot | undefined;
  let localReadable = true;
  try {
    local = await readLocalSnapshot();
  } catch {
    localReadable = false;
  }
  let durable: StoredSnapshot | undefined;
  let durableReadable = true;
  try {
    durable = await readDurableSnapshot();
  } catch {
    durable = undefined;
    durableReadable = false;
  }
  const parse = (snapshot: StoredSnapshot | undefined) => {
    if (!snapshot) return undefined;
    try {
      return { snapshot, ...restoreWorkspaceParts(snapshot.serialized) };
    } catch (error) {
      console.warn('Ordin could not read a saved workspace', error);
      return undefined;
    }
  };
  const parsedLocal = parse(local);
  const parsedDurable = parse(durable);
  // An intact copy wins over one that could only be read in part; only when
  // neither is intact is the partly readable copy used.
  const intact = (copy: typeof parsedLocal) =>
    copy && !copy.setAside.length ? copy : undefined;
  const anyIntact = intact(parsedLocal) ?? intact(parsedDurable);
  const localCopy = anyIntact ? intact(parsedLocal) : parsedLocal;
  const durableCopy = anyIntact ? intact(parsedDurable) : parsedDurable;
  const selected =
    durableCopy &&
    (!localCopy ||
      durableCopy.snapshot.serialized === localCopy.snapshot.serialized ||
      durableCopy.snapshot.revision >= localCopy.snapshot.revision)
      ? durableCopy
      : (localCopy ?? durableCopy);
  if (!selected) {
    // Keep what could not be read, so a later version can still recover it.
    const unread = durable ?? local;
    if (unread)
      void largeRecord(unread.serialized, 'set-aside').catch(() => {});
    return {
      state: emptyWorkspace(),
      readable: localReadable && durableReadable && !local && !durable,
      revision: 0,
      setAside: [] as SetAside,
    };
  }
  // Items that could not be read are left out; the full copy is kept first.
  if (selected.setAside.length)
    void largeRecord(selected.snapshot.serialized, 'set-aside').catch(() => {});
  rememberRevision(selected.snapshot.revision);
  if (selected === localCopy)
    void mirrorMigration(selected.snapshot, durable).catch(() => {});
  return {
    state: selected.state,
    readable: true,
    revision: selected.snapshot.revision,
    setAside: selected.setAside,
  };
}
export function saveWorkspace(
  state: WorkspaceState,
  onRevisionReserved?: (revision: number) => void
): Promise<number> {
  const serialized = JSON.stringify(state);
  const revision = nextRevision();
  onRevisionReserved?.(revision);
  const snapshot = { revision, serialized };
  const durable = writeDurableSnapshot(snapshot);
  const local = writeLocalSnapshot(serialized).then(() =>
    writeLocalRevision(revision)
  );
  const write = Promise.all([durable, local]).then(() => revision);
  latestSave = write.then(() => undefined);
  void latestSave.catch(() => {});
  return write;
}
