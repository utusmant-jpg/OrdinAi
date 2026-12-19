import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import {
  isWorkKind,
  type WorkAsset,
  type WorkKind,
  type WorkProduct,
} from '../../shared/ordin-work';
import { printableFileName } from '../file-names';

/**
 * Each matter keeps its work products under the profile:
 *
 *   work/<matter>/<work>/work.json      what it is, its checks and citations
 *   work/<matter>/<work>/file.<kind>    the file itself
 *   work/<matter>/<work>/previews/      rendered pages for the side pane
 *   work/<matter>/assets/               drawings and captured frames
 */
export class WorkError extends Error {}

const ID = /^[\w-]{1,120}$/;
export function safeId(value: unknown, what = 'work'): string {
  if (typeof value !== 'string' || !ID.test(value))
    throw new WorkError('That ' + what + ' could not be found.');
  return value;
}

export function workFileName(title: string, kind: WorkKind) {
  const clean =
    printableFileName(title)
      .replace(/[<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 100) || 'Work';
  return clean + '.' + kind;
}

async function writeAtomic(file: string, data: string | Uint8Array) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, data);
  await rename(temporary, file);
}

export class WorkStore {
  constructor(readonly root: string) {}

  matterFolder(projectId: string) {
    return path.join(this.root, safeId(projectId, 'matter'));
  }
  folder(projectId: string, workId: string) {
    return path.join(this.matterFolder(projectId), safeId(workId));
  }
  assetFolder(projectId: string) {
    return path.join(this.matterFolder(projectId), 'assets');
  }
  file(work: Pick<WorkProduct, 'projectId' | 'id' | 'kind' | 'revision'>) {
    const name =
      work.kind === 'png' && work.revision
        ? 'visual-' + safeId(work.revision)
        : 'file';
    return path.join(
      this.folder(work.projectId, work.id),
      name + '.' + work.kind
    );
  }
  previewFolder(projectId: string, workId: string) {
    return path.join(this.folder(projectId, workId), 'previews');
  }
  previewFile(projectId: string, workId: string, page: number) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 2000)
      throw new WorkError('That page is not available.');
    return path.join(
      this.previewFolder(projectId, workId),
      'preview-' + page + '.png'
    );
  }

  async create(
    projectId: string,
    kind: WorkKind,
    title: string,
    display?: 'inline'
  ) {
    if (!isWorkKind(kind)) throw new WorkError('Choose a kind of file.');
    const name = title.trim().slice(0, 140) || 'Work';
    const now = Date.now();
    const work: WorkProduct = {
      id: randomUUID(),
      projectId: safeId(projectId, 'matter'),
      title: name,
      kind,
      fileName: workFileName(name, kind),
      createdAt: now,
      updatedAt: now,
      previews: 0,
      delivered: false,
      ...(display === 'inline' ? { display } : {}),
    };
    await mkdir(this.folder(projectId, work.id), { recursive: true });
    await this.save(work);
    return work;
  }

  async get(projectId: string, workId: string): Promise<WorkProduct> {
    try {
      const work = JSON.parse(
        await readFile(
          path.join(this.folder(projectId, workId), 'work.json'),
          'utf8'
        )
      ) as WorkProduct;
      if (
        work.projectId !== projectId ||
        work.id !== workId ||
        !isWorkKind(work.kind)
      )
        throw new Error();
      return work;
    } catch (error) {
      if (error instanceof WorkError) throw error;
      throw new WorkError('That work product could not be found.');
    }
  }

  async save(work: WorkProduct) {
    await writeAtomic(
      path.join(this.folder(work.projectId, work.id), 'work.json'),
      JSON.stringify(work, null, 2)
    );
    return work;
  }

  async touch(work: WorkProduct, changes: Partial<WorkProduct> = {}) {
    return this.save({ ...work, ...changes, updatedAt: Date.now() });
  }

  async list(projectId: string) {
    const folder = this.matterFolder(projectId);
    if (!existsSync(folder)) return [];
    const works: WorkProduct[] = [];
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        entry.name === 'assets' ||
        !ID.test(entry.name)
      )
        continue;
      try {
        works.push(await this.get(projectId, entry.name));
      } catch {
        // An unfinished folder.
      }
    }
    return works.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async remove(projectId: string, workId: string) {
    await rm(this.folder(projectId, workId), { recursive: true, force: true });
  }

  async saveAsset(
    projectId: string,
    bytes: Uint8Array,
    asset: Omit<WorkAsset, 'id' | 'projectId' | 'name'> & { name?: string }
  ): Promise<WorkAsset> {
    const folder = this.assetFolder(projectId);
    await mkdir(folder, { recursive: true });
    const base =
      (asset.name ?? '')
        .toLowerCase()
        .replace(/\.[a-z]{2,4}$/, '')
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'picture';
    let name = base + '.png';
    for (let n = 2; existsSync(path.join(folder, name)); n++)
      name = base + '-' + n + '.png';
    await writeFile(path.join(folder, name), bytes);
    const saved: WorkAsset = {
      ...asset,
      id: name,
      name,
      projectId: safeId(projectId, 'matter'),
    };
    await writeFile(
      path.join(folder, name + '.json'),
      JSON.stringify(saved, null, 2)
    );
    return saved;
  }
}
