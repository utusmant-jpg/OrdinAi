import type { OriginalLinkBackup } from '@affine/electron/ordin-discovery';

import { restoreWorkspaceParts, type WorkspaceState } from './workspace-state';

const BACKUP_FORMAT = 'ordin-protected-workspace-backup-v1';
const PAYLOAD_FORMAT = 'ordin-workspace-backup-payload-v1';
const ITERATIONS = 210_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64Encode(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192)
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(binary);
}
function base64Decode(text: string) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function validPassphrase(passphrase: string) {
  if (passphrase.length < 12)
    throw new Error('Use a passphrase of at least 12 characters.');
}
async function key(passphrase: string, salt: Uint8Array, iterations: number) {
  const material = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(passphrase) as unknown as ArrayBuffer,
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as unknown as ArrayBuffer,
      iterations,
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function validLinkMetadata(value: unknown): value is OriginalLinkBackup {
  if (!value || typeof value !== 'object') return false;
  const link = value as OriginalLinkBackup;
  return (
    !!link.file &&
    typeof link.file.id === 'string' &&
    typeof link.file.projectId === 'string' &&
    typeof link.file.name === 'string' &&
    Number.isSafeInteger(link.file.size) &&
    Number.isFinite(link.file.updatedAt) &&
    !!link.original &&
    typeof link.original.path === 'string' &&
    link.original.path.length > 0 &&
    link.original.path.length <= 4096 &&
    typeof link.original.sha256 === 'string' &&
    /^[\da-f]{64}$/.test(link.original.sha256)
  );
}

export async function serializeProtectedWorkspaceBackup(
  workspace: WorkspaceState,
  passphrase: string,
  originalLinks: OriginalLinkBackup[] = []
) {
  validPassphrase(passphrase);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = textEncoder.encode(
    JSON.stringify({
      format: PAYLOAD_FORMAT,
      savedAt: new Date().toISOString(),
      workspace,
      originalLinks,
    })
  );
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer },
    await key(passphrase, salt, ITERATIONS),
    payload as unknown as ArrayBuffer
  );
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      encryption: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA-256',
      iterations: ITERATIONS,
      salt: base64Encode(salt),
      iv: base64Encode(iv),
      ciphertext: base64Encode(new Uint8Array(encrypted)),
    },
    null,
    2
  );
}

export async function readProtectedWorkspaceBackup(
  serialized: string,
  passphrase: string
): Promise<{
  workspace: WorkspaceState;
  savedAt: string;
  originalLinks: OriginalLinkBackup[];
}> {
  validPassphrase(passphrase);
  let outer: Record<string, unknown>;
  try {
    outer = JSON.parse(serialized);
  } catch {
    throw new Error('Choose a valid Ordin protected backup file.');
  }
  if (
    !outer ||
    outer.format !== BACKUP_FORMAT ||
    outer.encryption !== 'AES-256-GCM' ||
    outer.kdf !== 'PBKDF2-SHA-256' ||
    outer.iterations !== ITERATIONS ||
    typeof outer.salt !== 'string' ||
    typeof outer.iv !== 'string' ||
    typeof outer.ciphertext !== 'string'
  )
    throw new Error('Choose a valid Ordin protected backup file.');
  let plaintext: Uint8Array;
  try {
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: base64Decode(outer.iv) as unknown as ArrayBuffer,
        },
        await key(passphrase, base64Decode(outer.salt), ITERATIONS),
        base64Decode(outer.ciphertext) as unknown as ArrayBuffer
      )
    );
  } catch {
    throw new Error('The passphrase is incorrect or the backup file changed.');
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(textDecoder.decode(plaintext));
  } catch {
    throw new Error('The backup contents are not a valid workspace.');
  }
  if (
    !payload ||
    payload.format !== PAYLOAD_FORMAT ||
    typeof payload.savedAt !== 'string' ||
    !payload.workspace ||
    (payload.originalLinks !== undefined &&
      (!Array.isArray(payload.originalLinks) ||
        payload.originalLinks.length > 100000 ||
        !payload.originalLinks.every(validLinkMetadata)))
  )
    throw new Error('The backup contents are not a valid workspace.');
  const restored = restoreWorkspaceParts(JSON.stringify(payload.workspace));
  if (restored.setAside.length)
    throw new Error(
      'Some backup records could not be read. Restore stopped to protect your current workspace.'
    );
  return {
    workspace: restored.state,
    savedAt: payload.savedAt,
    originalLinks: Array.isArray(payload.originalLinks)
      ? payload.originalLinks
      : [],
  };
}
