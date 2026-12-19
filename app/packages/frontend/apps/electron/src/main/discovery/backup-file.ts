import { randomUUID } from 'node:crypto';
import {
  type FileHandle,
  link,
  open,
  readFile,
  stat,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';

export type PrivateBackupWriteResult =
  | { ok: true; value: true }
  | { ok: false; error: string };

function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error
    ? String(error.code)
    : '';
}

export async function writePrivateBackupNoReplace(
  destination: string,
  text: string
): Promise<PrivateBackupWriteResult> {
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.ordin-${randomUUID()}.tmp`
  );
  let handle: FileHandle | undefined;
  let createdTemporary = false;
  try {
    handle = await open(temporary, 'wx', 0o600);
    createdTemporary = true;
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    try {
      await link(temporary, destination);
    } catch (error) {
      if (errorCode(error) === 'EEXIST')
        return {
          ok: false,
          error:
            'Choose a new backup filename. Ordin will not overwrite an existing file or prior backup.',
        };
      throw error;
    }
    const verificationFailure =
      'The encrypted backup could not be verified after writing. An unverified file may remain at the chosen location; inspect or remove it before relying on it.';
    let written: string, mode: number;
    try {
      written = await readFile(destination, 'utf8');
      mode = (await stat(destination)).mode & 0o777;
    } catch {
      return { ok: false, error: verificationFailure };
    }
    // Windows reports synthesized permission bits rather than the file's
    // access rules; the private create mode is still verified on platforms
    // whose stat mode is meaningful.
    if (
      written !== text ||
      (process.platform !== 'win32' && (mode & 0o077) !== 0)
    )
      return { ok: false, error: verificationFailure };
    return { ok: true, value: true };
  } catch {
    return { ok: false, error: 'The encrypted backup could not be saved.' };
  } finally {
    await handle?.close().catch(() => {});
    if (createdTemporary) await unlink(temporary).catch(() => {});
  }
}
