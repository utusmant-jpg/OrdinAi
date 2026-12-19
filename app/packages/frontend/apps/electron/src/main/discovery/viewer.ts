import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  copyFile,
  type FileHandle,
  link,
  lstat,
  open,
  readFile,
  realpath,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { RedactionError } from './redaction-error';

type DerivativeFs = {
  realpath: typeof realpath;
  open: typeof open;
  readFile: typeof readFile;
  lstat: typeof lstat;
  unlink: typeof unlink;
  link: typeof link;
  copyFile: typeof copyFile;
};
const derivativeFs: DerivativeFs = {
  realpath,
  open,
  readFile,
  lstat,
  unlink,
  link,
  copyFile,
};
type CreatedFileStat = { dev: number; ino: number; birthtimeMs: number };
async function unlinkIfCreatedFile(
  target: string,
  created: CreatedFileStat | undefined,
  io: DerivativeFs
) {
  const current = await io.lstat(target).catch(() => undefined);
  if (
    created &&
    current?.isFile() &&
    current.dev === created.dev &&
    current.ino === created.ino &&
    current.birthtimeMs === created.birthtimeMs
  )
    await io.unlink(target).catch(() => {});
}

async function readCreatedFile(output: FileHandle, length: number) {
  const written = Buffer.alloc(length);
  let position = 0;
  while (position < length) {
    const { bytesRead } = await output.read(
      written,
      position,
      length - position,
      position
    );
    if (!bytesRead) break;
    position += bytesRead;
  }
  return { bytesRead: position, written };
}

export async function saveOriginalCopy(
  source: string,
  chosen: string,
  privateStore: string,
  verify?: () => Promise<void>
) {
  // The private discovery store must never become a Save As destination.
  const parent = await realpath(path.dirname(chosen)),
    base = await realpath(privateStore);
  const relative = path.relative(base, parent);
  if (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep))
  )
    throw new Error('Protected storage location');
  const target = path.join(parent, path.basename(chosen));
  // Exclusive creation protects other exhibits and works without hard links.
  const output = await open(target, 'wx', 0o600);
  const created = await output.stat().catch(() => undefined);
  try {
    await pipeline(createReadStream(source), output.createWriteStream());
    await verify?.();
  } catch (error) {
    await output.close().catch(() => {});
    const current = await lstat(target).catch(() => undefined);
    if (
      created &&
      current?.isFile() &&
      current.dev === created.dev &&
      current.ino === created.ino &&
      current.birthtimeMs === created.birthtimeMs
    )
      await unlink(target).catch(() => {});
    throw error;
  } finally {
    await output.close();
  }
}

export async function saveVerifiedDerivative(
  chosen: string,
  bytes: Uint8Array,
  expectedSha256: string,
  privateStore: string,
  originalPath: string,
  io: DerivativeFs = derivativeFs
) {
  const parent = await io.realpath(path.dirname(chosen)),
    base = await io.realpath(privateStore);
  const relative = path.relative(base, parent);
  if (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith('..' + path.sep))
  )
    throw new RedactionError(
      'Choose a destination outside Ordin protected storage for the redacted PDF.'
    );
  const target = path.join(parent, path.basename(chosen));
  const original = await io
    .realpath(originalPath)
    .catch(() => path.resolve(originalPath));
  if (target === original)
    throw new RedactionError(
      'Save the redacted PDF as a separate derivative file, not over the original.'
    );

  const stagedPath = path.join(
    parent,
    '.ordin-redacted-' + randomUUID() + '.partial'
  );
  const output = await io.open(stagedPath, 'wx+', 0o600);
  const created = await output.stat().catch(() => undefined);
  try {
    try {
      await output.writeFile(bytes);
      await output.sync();
      const staged = await readCreatedFile(output, bytes.length);
      const stagedSha256 = createHash('sha256')
        .update(staged.written)
        .digest('hex');
      if (staged.bytesRead !== bytes.length || stagedSha256 !== expectedSha256)
        throw new RedactionError(
          'The redacted PDF bytes could not be verified before saving; no complete output was recorded.'
        );
    } finally {
      await output.close().catch(() => {});
    }

    try {
      await io.link(stagedPath, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new RedactionError(
          'That destination already exists. Choose a new filename so the redacted PDF remains a separate derivative.'
        );
      try {
        await io.copyFile(stagedPath, target, constants.COPYFILE_EXCL);
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST')
          throw new RedactionError(
            'That destination already exists. Choose a new filename so the redacted PDF remains a separate derivative.'
          );
        throw new RedactionError(
          'The redacted PDF could not be completed at the destination; no completion was recorded. An incomplete output may remain and was left in place rather than risk deleting the wrong file.'
        );
      }
    }

    let written;
    try {
      written = await io.readFile(target);
    } catch {
      throw new RedactionError(
        'The saved redacted PDF bytes could not be read back; no completion was recorded. Ordin left the unverified output in place rather than risk deleting the wrong file.'
      );
    }
    const sha256 = createHash('sha256').update(written).digest('hex');
    if (written.length !== bytes.length || sha256 !== expectedSha256)
      throw new RedactionError(
        'The saved redacted PDF bytes could not be verified; no completion was recorded. Ordin left the unverified output in place rather than risk deleting the wrong file.'
      );
    return {
      path: target,
      fileName: path.basename(target),
      sha256,
      bytes: written.length,
    };
  } finally {
    await unlinkIfCreatedFile(stagedPath, created, io);
  }
}

export class PreviewQueue {
  private active = 0;
  private readonly pending: { run: () => void; supersede: () => void }[] = [];
  run<T>(render: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const run = () => {
        this.active++;
        void Promise.resolve()
          .then(render)
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.pending.shift()?.run();
          });
      };
      if (this.active < 2) {
        run();
        return;
      }
      if (this.pending.length >= 2) this.pending.shift()?.supersede();
      this.pending.push({
        run,
        supersede: () => reject(new Error('Preview superseded')),
      });
    });
  }
}

async function verifyPdf(source: string) {
  const input = await open(source, 'r');
  try {
    const { size } = await input.stat();
    const head = Buffer.alloc(Math.min(size, 1024)),
      tail = Buffer.alloc(Math.min(size, 4096));
    await input.read(head, 0, head.length, 0);
    await input.read(tail, 0, tail.length, size - tail.length);
    if (
      !/%PDF-(?:1\.[0-9]|2\.0)/.test(head.toString('latin1')) ||
      !tail.includes('%%EOF')
    )
      throw new Error('Unrecognized PDF');
  } finally {
    await input.close();
  }
}

export async function openLinkedPdf(
  source: string,
  verify: () => Promise<void>,
  launch: (filename: string) => Promise<string>
) {
  if (path.extname(source).toLowerCase() !== '.pdf')
    throw new Error('PDF extension required');
  await verifyPdf(source);
  await verify();
  if (await launch(source)) throw new Error('No PDF viewer');
}

export async function verifiedPdfCopy(
  source: string,
  name: string,
  chosen: string,
  storage: string,
  launch: (filename: string) => Promise<string>,
  verify?: () => Promise<void>
) {
  if (
    path.extname(name).toLowerCase() !== '.pdf' ||
    path.extname(chosen).toLowerCase() !== '.pdf'
  )
    throw new Error('PDF extension required');
  await verifyPdf(source);
  await saveOriginalCopy(source, chosen, storage, verify);
  if (await launch(chosen)) throw new Error('No PDF viewer');
}
