import type { ExhibitFolder } from '../workspace-state';

/** Joins a production folder and its subfolder in one project folder name. */
export const productionFolderSeparator = ' › ';
const maxFolderName = 120;
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Project folder names for files from one production folder, in the same
 * order as the paths. A name comes from the first two folder levels of each
 * file's place in the production, such as "04 Video › Body-worn camera".
 * Folder levels that every file shares (a production folder wrapped in one
 * more folder) are left out. Files at the top of the production get no name.
 */
export function productionFolderNames(paths: string[]) {
  const folders = paths.map(value =>
    value
      .split('/')
      .slice(0, -1)
      .map(part => part.trim())
      .filter(Boolean)
  );
  let shared = 0;
  if (folders.length)
    for (;;) {
      const part = folders[0][shared];
      if (part === undefined || !folders.every(parts => parts[shared] === part))
        break;
      shared++;
    }
  return folders.map(parts => {
    const levels = parts.slice(shared, shared + 2);
    if (!levels.length) return undefined;
    const name = levels.join(productionFolderSeparator);
    return name.length > maxFolderName
      ? name.slice(0, maxFolderName - 1).trimEnd() + '…'
      : name;
  });
}

/**
 * Files newly added from a production folder into project folders that match
 * the production's own folders. An existing folder with the same name is
 * reused, so adding the same production again does not create duplicates.
 * Files that are already in a folder stay where they are.
 */
export function fileIntoProductionFolders(
  existing: ExhibitFolder[] | undefined,
  files: { id: string; productionPath?: string }[],
  newId: () => string = () => crypto.randomUUID()
) {
  const names = productionFolderNames(
    files.map(file => file.productionPath ?? '')
  );
  const folders = (existing ?? []).map(folder => ({
    ...folder,
    fileIds: [...folder.fileIds],
  }));
  const assigned = new Set(folders.flatMap(folder => folder.fileIds));
  const byName = new Map(
    folders.map(folder => [folder.name.trim().toLocaleLowerCase(), folder])
  );
  const created: ExhibitFolder[] = [];
  const used = new Set<string>();
  let filed = 0;
  files.forEach((file, index) => {
    const name = names[index];
    if (!name || assigned.has(file.id)) return;
    const key = name.toLocaleLowerCase();
    let folder = byName.get(key);
    if (!folder) {
      folder = { id: newId(), name, fileIds: [] };
      byName.set(key, folder);
      created.push(folder);
    }
    folder.fileIds.push(file.id);
    assigned.add(file.id);
    used.add(folder.id);
    filed++;
  });
  created.sort((a, b) => collator.compare(a.name, b.name));
  return {
    folders: [...folders, ...created],
    filed,
    created: created.length,
    used: used.size,
  };
}
