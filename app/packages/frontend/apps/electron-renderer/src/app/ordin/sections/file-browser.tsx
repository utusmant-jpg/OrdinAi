import { Button } from '@affine/component/ui/button';
import { Input } from '@affine/component/ui/input';
import { SearchIcon } from '@blocksuite/icons/rc';
import { useMemo, useState } from 'react';

import { fileKind } from '../file-kind';
import { fileReadiness } from '../ui/file-readiness';
import { plainKind } from '../ui/kit';
import type { LibraryFile, Project } from '../workspace-state';

export { fileKind };
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});
const perPage = 30;
export function FilePager({
  total,
  page,
  setPage,
  label,
}: {
  total: number;
  page: number;
  setPage: (n: number) => void;
  label: string;
}) {
  if (total <= perPage) return null;
  const pages = Math.ceil(total / perPage);
  return (
    <nav className="ordin-file-pager" aria-label={label}>
      <Button
        variant="plain"
        disabled={page <= 0}
        onClick={() => setPage(page - 1)}
      >
        Previous
      </Button>
      <label>
        Page{' '}
        <select
          value={page}
          aria-label={label + ' page'}
          onChange={e => setPage(Number(e.currentTarget.value))}
        >
          {Array.from({ length: pages }, (_, i) => (
            <option value={i} key={i}>
              {i + 1} of {pages}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant="plain"
        disabled={page + 1 >= pages}
        onClick={() => setPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}
export function usePagedItems<T>(items: T[]) {
  const [preferred, setPage] = useState(0);
  const page = Math.min(
    preferred,
    Math.max(0, Math.ceil(items.length / perPage) - 1)
  );
  return {
    page,
    setPage,
    visible: items.slice(page * perPage, (page + 1) * perPage),
  };
}
export const uncategorized = ':uncategorized';
/** The everyday kinds of file the Files tabs sort by. */
export type FileGroup =
  | 'all'
  | 'document'
  | 'recording'
  | 'image'
  | 'other'
  | 'attention';
export function inFileGroup(file: LibraryFile, group: FileGroup) {
  if (group === 'all') return true;
  if (group === 'attention') return fileReadiness(file).state === 'attention';
  return plainKind(file.name) === group;
}
export function useFileBrowser(files: LibraryFile[], project?: Project) {
  const [choice, setChoice] = useState<{ projectId: string; folder: string }>();
  const folder =
    choice?.projectId && choice.projectId === project?.id ? choice.folder : '';
  const foldersByFile = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const item of project?.exhibitFolders ?? [])
      for (const id of item.fileIds) map.set(id, item);
    return map;
  }, [project?.exhibitFolders]);
  const [query, setQuery] = useState(''),
    [kind, setKind] = useState(''),
    [readiness, setReadiness] = useState(''),
    [order, setOrder] = useState('name'),
    [group, setGroup] = useState<FileGroup>('all');
  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return files
      .filter(
        f =>
          (!folder ||
            (foldersByFile.get(f.id)?.id ?? uncategorized) === folder) &&
          (!term || f.name.toLocaleLowerCase().includes(term)) &&
          inFileGroup(f, group) &&
          (!kind || fileKind(f.name) === kind) &&
          (!readiness ||
            (readiness === 'indexed'
              ? !!f.passageCount
              : readiness === 'pending'
                ? !!f.sourceStatus && !f.passageCount
                : !f.sourceStatus))
      )
      .sort(
        (a, b) =>
          (order === 'newest'
            ? b.updatedAt - a.updatedAt
            : order === 'size'
              ? b.size - a.size
              : 0) ||
          collator.compare(a.name, b.name) ||
          a.id.localeCompare(b.id)
      );
  }, [files, query, kind, readiness, order, folder, foldersByFile, group]);
  const paging = usePagedItems(matches);
  function reset() {
    setQuery('');
    setKind('');
    setReadiness('');
    setGroup('all');
    setChoice(undefined);
    paging.setPage(0);
  }
  return {
    query,
    project,
    folder,
    foldersByFile,
    changeFolder: (id: string) => {
      if (project) setChoice({ projectId: project.id, folder: id });
      paging.setPage(0);
    },
    kind,
    readiness,
    order,
    group,
    changeGroup: (next: FileGroup) => {
      setGroup(next);
      paging.setPage(0);
    },
    matches,
    ...paging,
    reset,
    changeQuery: (s: string) => {
      setQuery(s);
      paging.setPage(0);
    },
    changeKind: (s: string) => {
      setKind(s);
      paging.setPage(0);
    },
    changeReadiness: (s: string) => {
      setReadiness(s);
      paging.setPage(0);
    },
    changeOrder: (s: string) => {
      setOrder(s);
      paging.setPage(0);
    },
  };
}
export function FileBrowserControls({
  browser,
  label,
}: {
  browser: ReturnType<typeof useFileBrowser>;
  label: string;
}) {
  return (
    <div className="ordin-file-controls">
      <Input
        className="ordin-sec-search"
        aria-label={label}
        placeholder="Search filenames…"
        value={browser.query}
        onChange={browser.changeQuery}
        preFix={<SearchIcon aria-hidden="true" />}
      />
      {browser.project && (
        <label>
          Folder{' '}
          <select
            value={browser.folder}
            onChange={e => browser.changeFolder(e.currentTarget.value)}
          >
            <option value="">All files</option>
            <option value={uncategorized}>Uncategorized</option>
            {browser.project.exhibitFolders?.map(f => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <FileBrowserFilters browser={browser} />
    </div>
  );
}

export function FileBrowserFilters({
  browser,
}: {
  browser: ReturnType<typeof useFileBrowser>;
}) {
  return (
    <>
      <label>
        Type{' '}
        <select
          value={browser.kind}
          onChange={e => browser.changeKind(e.currentTarget.value)}
        >
          <option value="">All types</option>
          {['PDF', 'Document', 'Video', 'Audio', 'Image', 'Other'].map(k => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      <label>
        Text{' '}
        <select
          value={browser.readiness}
          onChange={e => browser.changeReadiness(e.currentTarget.value)}
        >
          <option value="">Any status</option>
          <option value="indexed">Has passages</option>
          <option value="pending">No passages</option>
          <option value="reference">Reference only</option>
        </select>
      </label>
      <label>
        Sort{' '}
        <select
          value={browser.order}
          onChange={e => browser.changeOrder(e.currentTarget.value)}
        >
          <option value="name">Name (A–Z)</option>
          <option value="newest">Recently updated</option>
          <option value="size">Largest first</option>
        </select>
      </label>
    </>
  );
}
