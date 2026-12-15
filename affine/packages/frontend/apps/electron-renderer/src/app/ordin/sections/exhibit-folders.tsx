import '../sync-conflict.css';

import { Button } from '@affine/component/ui/button';
import { ArrowDownSmallIcon, FolderIcon, PlusIcon } from '@blocksuite/icons/rc';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { Project, SectionPageProps } from '../workspace-state';
import { uncategorized } from './file-browser';

const emptyExhibitFolders: NonNullable<Project['exhibitFolders']> = [];

type Props = Pick<SectionPageProps, 'update'> & {
  project: Project;
  view: string;
  changeFolder: (id: string) => void;
  selected: Set<string>;
  select: (ids: Set<string>) => void;
};
/**
 * Folder state for the files browser. Returns the folder picker, the folder
 * name form and messages, and the floating selection bar as separate parts so
 * the browser can place each one where it belongs.
 */
export function useExhibitFolders({
  project,
  update,
  view,
  changeFolder,
  selected,
  select,
}: Props) {
  const folders = project.exhibitFolders ?? emptyExhibitFolders;
  const shown = folders.find(f => f.id === view);
  const [editing, setEditing] = useState<{
    id?: string;
    name: string;
    baseName?: string;
  }>();
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!editing?.id) return;
    const current = folders.find(folder => folder.id === editing.id);
    if (!current) return;
    setEditing(currentEditing => {
      if (
        currentEditing?.id !== current.id ||
        currentEditing.name !== currentEditing.baseName ||
        current.name === currentEditing.baseName
      )
        return currentEditing;
      // No unsaved rename input: live-refresh the open folder form.
      return { ...currentEditing, name: current.name, baseName: current.name };
    });
  }, [folders, editing?.id]);

  const moveBase = useRef(new Map<string, string>());
  const folderOf = useCallback(
    (fileId: string) =>
      folders.find(folder => folder.fileIds.includes(fileId))?.id ??
      uncategorized,
    [folders]
  );
  useEffect(() => {
    const next = new Map<string, string>();
    for (const id of selected) {
      next.set(id, moveBase.current.get(id) ?? folderOf(id));
    }
    moveBase.current = next;
  }, [selected, folderOf]);
  const moveConflicts = [...selected].filter(id => {
    const base = moveBase.current.get(id);
    return base !== undefined && folderOf(id) !== base;
  });
  const editingFolder = editing?.id
    ? folders.find(folder => folder.id === editing.id)
    : undefined;
  const folderConflict =
    editing?.id &&
    editingFolder &&
    editingFolder.name !== editing.baseName &&
    editing.name !== editingFolder.name
      ? editingFolder.name
      : undefined;
  function save() {
    if (!editing || folderConflict) return;
    const name = editing.name.trim();
    if (!name || name.length > 120) {
      setError('Enter a folder name of up to 120 characters.');
      return;
    }
    const sameName = (f: { id: string; name: string }) =>
      f.id !== editing.id &&
      f.name.toLocaleLowerCase() === name.toLocaleLowerCase();
    if (folders.some(sameName)) {
      setError('A folder with this name already exists in this case.');
      return;
    }
    const id = editing.id ?? crypto.randomUUID();
    update(state => ({
      ...state,
      projects: state.projects.map(p => {
        if (p.id !== project.id) return p;
        const current = p.exhibitFolders ?? [];
        if (current.some(sameName)) return p;
        return {
          ...p,
          exhibitFolders: editing.id
            ? current.map(f => (f.id === id ? { ...f, name } : f))
            : [...current, { id, name, fileIds: [] }],
        };
      }),
    }));
    setTarget(id);
    setError('');
    setMessage(editing.id ? 'Folder renamed.' : 'Folder created.');
    setEditing(undefined);
  }
  function move(resolution?: 'merge' | 'desktop') {
    if (
      !selected.size ||
      !target ||
      (target !== uncategorized && !folders.some(f => f.id === target)) ||
      (moveConflicts.length && !resolution)
    )
      return;
    const skipped = new Set(resolution === 'merge' ? moveConflicts : []);
    const moving = new Set([...selected].filter(id => !skipped.has(id)));
    if (!moving.size) {
      if (resolution === 'merge') {
        setMessage(
          `Left ${skipped.size} ${skipped.size === 1 ? 'file' : 'files'} where the phone put them.`
        );
        select(new Set());
      }
      return;
    }
    update(state => {
      const owned = new Set(
        state.files
          .filter(f => f.projectId === project.id && moving.has(f.id))
          .map(f => f.id)
      );
      return {
        ...state,
        projects: state.projects.map(p => {
          if (
            p.id !== project.id ||
            (target !== uncategorized &&
              !p.exhibitFolders?.some(f => f.id === target))
          )
            return p;
          return {
            ...p,
            exhibitFolders: p.exhibitFolders?.map(f => {
              const retained = f.fileIds.filter(id => !owned.has(id));
              return {
                ...f,
                fileIds: f.id === target ? [...retained, ...owned] : retained,
              };
            }),
          };
        }),
      };
    });
    setMessage(
      `Moved ${moving.size} ${moving.size === 1 ? 'file' : 'files'} to ${folders.find(f => f.id === target)?.name ?? 'Uncategorized'}.` +
        (skipped.size
          ? ` Left ${skipped.size} ${skipped.size === 1 ? 'file' : 'files'} where the phone put them.`
          : '')
    );
    select(new Set());
  }
  const scope = (
    <div className="ordin-library-scope" role="group" aria-label="Folders">
      <label className="ordin-library-folder">
        <FolderIcon aria-hidden="true" />
        <select
          aria-label="Folder"
          value={view}
          onChange={e => changeFolder(e.currentTarget.value)}
        >
          <option value="">All files</option>
          <option value={uncategorized}>Uncategorized</option>
          {folders.map(f => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <ArrowDownSmallIcon aria-hidden="true" />
      </label>
      <button
        type="button"
        className="o-btn"
        data-variant="ghost"
        data-size="sm"
        onClick={() => {
          setEditing({ name: '' });
          setError('');
          setMessage('');
        }}
      >
        <PlusIcon aria-hidden="true" />
        New folder
      </button>
      {shown && (
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          data-size="sm"
          onClick={() => {
            setEditing({
              id: shown.id,
              name: shown.name,
              baseName: shown.name,
            });
            setError('');
            setMessage('');
          }}
        >
          Rename folder
        </button>
      )}
    </div>
  );
  const panel =
    editing || error || message ? (
      <section className="ordin-folders" aria-label="Organize exhibits">
        {editing && (
          <form
            className="ordin-folder-actions"
            onSubmit={e => {
              e.preventDefault();
              save();
            }}
          >
            <label>
              Folder name{' '}
              <input
                autoFocus
                required
                maxLength={120}
                placeholder="For example, Police reports"
                value={editing.name}
                onChange={e =>
                  setEditing({ ...editing, name: e.currentTarget.value })
                }
              />
            </label>
            <Button type="submit" variant="primary" disabled={!!folderConflict}>
              {editing.id ? 'Save folder name' : 'Create folder'}
            </Button>
            <Button
              type="button"
              variant="plain"
              onClick={() => {
                setEditing(undefined);
                setError('');
              }}
            >
              Cancel
            </Button>
          </form>
        )}
        {folderConflict && (
          <div className="ordin-sync-conflict" role="alert">
            <strong>Phone edit needs review</strong>
            <p>
              The phone renamed this folder to “{folderConflict}” while you were
              editing it. Choose which name to keep before saving.
            </p>
            <div className="ordin-sync-conflict-actions">
              <Button
                variant="primary"
                onClick={() =>
                  setEditing(current =>
                    current
                      ? {
                          ...current,
                          name: folderConflict,
                          baseName: folderConflict,
                        }
                      : current
                  )
                }
              >
                Use phone name
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  setEditing(current => {
                    if (!current) return current;
                    const combined = (
                      current.name.trim() +
                      ' / ' +
                      folderConflict
                    )
                      .slice(0, 120)
                      .trim();
                    return {
                      ...current,
                      name: combined,
                      baseName: folderConflict,
                    };
                  })
                }
              >
                Keep both names
              </Button>
              <Button
                variant="plain"
                onClick={() =>
                  setEditing(current =>
                    current ? { ...current, baseName: folderConflict } : current
                  )
                }
              >
                Keep desktop name
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p className="ordin-folder-message" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="ordin-folder-message" role="status">
            {message}
          </p>
        )}
      </section>
    ) : null;
  const selectionBar = selected.size ? (
    <div
      className="ordin-folder-actions ordin-library-selection"
      role="group"
      aria-label="Selected files"
    >
      <strong>{selected.size} selected</strong>
      <span className="ordin-library-selection-rule" aria-hidden="true" />
      <label>
        Move to{' '}
        <select value={target} onChange={e => setTarget(e.currentTarget.value)}>
          <option value="">Choose destination</option>
          <option value={uncategorized}>Uncategorized</option>
          {folders.map(f => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      {!!moveConflicts.length && (
        <div className="ordin-sync-conflict" role="alert">
          <strong>Phone move needs review</strong>
          <p>
            The phone moved {moveConflicts.length} selected{' '}
            {moveConflicts.length === 1 ? 'file' : 'files'} after you selected
            them. Choose how to apply this desktop move.
          </p>
          <div className="ordin-sync-conflict-actions">
            <Button
              variant="primary"
              onClick={() =>
                select(
                  new Set(
                    [...selected].filter(id => !moveConflicts.includes(id))
                  )
                )
              }
            >
              Use phone locations
            </Button>
            <Button variant="secondary" onClick={() => move('merge')}>
              Merge moves
            </Button>
            <Button variant="plain" onClick={() => move('desktop')}>
              Keep desktop move
            </Button>
          </div>
        </div>
      )}
      <Button
        variant="primary"
        disabled={!target || !!moveConflicts.length}
        onClick={() => move()}
      >
        Move files
      </Button>
      <Button variant="plain" onClick={() => select(new Set())}>
        Clear selection
      </Button>
    </div>
  ) : null;
  return { scope, panel, selectionBar };
}
