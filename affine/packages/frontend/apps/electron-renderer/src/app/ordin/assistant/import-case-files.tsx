import { Modal } from '@affine/component/ui/modal';
import type {
  DiscoveryBridge,
  DiscoveryFile,
} from '@affine/electron/ordin-discovery';
import { isRecordingName } from '@affine/electron/ordin-recordings';
import { useEffect, useRef, useState } from 'react';

import { mergeFiles } from '../sections/library-files';
import { workspaceSaveComplete } from '../workspace-persistence';
import type { Project, SectionPageProps } from '../workspace-state';
import { indexedCaseFiles } from './case-retrieval';

type Props = {
  initialFiles?: File[];
  project?: Project;
  projects: Project[];
  update: SectionPageProps['update'];
  onProject: (id: string) => void;
  onReview: (ids: string[], notice: string) => void;
  onClose: () => void;
  onLibrary: () => void;
  newChat: boolean;
};
export function ImportCaseFiles({
  initialFiles,
  project,
  projects,
  update,
  onProject,
  onReview,
  onClose,
  onLibrary,
  newChat,
}: Props) {
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [retained, setRetained] = useState(false);
  const latest = useRef({ onReview, onClose, update });
  latest.current = { onReview, onClose, update };
  const previous = useRef<{
    id: string;
    attempt: number;
    request: ReturnType<DiscoveryBridge['chooseFiles']>;
  }>(undefined);
  const projectId = project?.id;
  useEffect(() => {
    if (!projectId) return;
    const bridge = window.ordinDiscovery;
    if (!bridge) {
      setIssue('Open the Ordin desktop app to add files to a case.');
      return;
    }
    let live = true;
    setRetained(false);
    setIssue('');
    // Strict Mode can replay effects while the native picker is open. Reuse its
    // promise for this project and attempt, and detach stale view callbacks.
    if (
      previous.current?.id !== projectId ||
      previous.current.attempt !== attempt
    ) {
      previous.current = {
        id: projectId,
        attempt,
        request: Promise.resolve().then(() =>
          !attempt && initialFiles?.length && bridge.importSelection
            ? bridge.importSelection(projectId, initialFiles)
            : bridge.chooseFiles(projectId)
        ),
      };
    }
    void previous.current.request
      .then(async result => {
        if (!live) return;
        if (!result.ok) {
          setIssue(result.error);
          return;
        }
        const files: DiscoveryFile[] = result.value.files.filter(
          f => f.projectId === projectId
        );
        const skipped = result.value.skipped;
        const production = result.value.production;
        if (!files.length && !skipped.length && !production) {
          latest.current.onClose();
          return;
        }
        latest.current.update(s => {
          if (!s.projects.some(p => p.id === projectId)) return s;
          const merged = mergeFiles(s, files);
          if (!production) return merged;
          return {
            ...merged,
            projects: merged.projects.map(p =>
              p.id === projectId
                ? {
                    ...p,
                    productions: [production, ...(p.productions ?? [])],
                    updatedAt: Date.now(),
                  }
                : p
            ),
          };
        });
        await workspaceSaveComplete();
        const ready = indexedCaseFiles(files, projectId).map(f => f.id);
        const suggested = indexedCaseFiles(files, projectId, true).map(
          f => f.id
        );
        const preparing = suggested.length - ready.length;
        const recordings = files.filter(file => isRecordingName(file.name));
        const imported = files.length;
        const counts = new Map<string, number>();
        for (const item of production?.items ?? [])
          counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
        const changes = Object.entries({
          new: 'new',
          duplicate: 'duplicate',
          replacement: 'replacement',
          missing: 'still missing',
          ambiguous: 'with multiple matches',
        })
          .filter(([key]) => counts.has(key))
          .map(([key, value]) => counts.get(key) + ' ' + value);
        const productionSummary = changes.length
          ? 'Production ledger recorded ' + changes.join(', ') + '.'
          : '';
        const summary = [
          productionSummary,
          imported
            ? `Imported ${imported} ${imported === 1 ? 'file' : 'files'}. ${ready.length} with indexed passages.`
            : '',
          preparing
            ? `${preparing} ${preparing === 1 ? 'PDF is' : 'PDFs are'} processing. Searchable pages will appear as they are read.`
            : '',
          recordings.length
            ? `${recordings.length} ${recordings.length === 1 ? 'recording is' : 'recordings are'} being inspected before the first question.`
            : '',
          ...skipped,
        ]
          .filter(Boolean)
          .join('\n');
        if (suggested.length || recordings.length) {
          latest.current.onReview(suggested, summary);
          return;
        }
        setRetained(imported > 0);
        setIssue(summary);
      })
      .catch(() => {
        if (live) setIssue('Could not import the selected files. Try again.');
      });
    return () => {
      live = false;
    };
  }, [projectId, attempt, initialFiles]);
  function chooseProject() {
    if (selection === 'new') {
      if (!name.trim()) return;
      const created = {
        id: crypto.randomUUID(),
        name: name.trim().slice(0, 200),
        updatedAt: Date.now(),
      };
      update(s => ({ ...s, projects: [created, ...s.projects] }));
      void workspaceSaveComplete().then(
        () => onProject(created.id),
        () => {}
      );
    } else if (projects.some(p => p.id === selection)) onProject(selection);
  }
  return (
    <Modal
      open
      title="Import case files"
      width={520}
      onOpenChange={open => !open && onClose()}
    >
      {project ? (
        <>
          <p className="ordin-source-info">
            The files you choose are kept with {project.name}.
          </p>
          {issue ? (
            <p
              style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
              role="status"
            >
              {issue}
            </p>
          ) : (
            <p role="status" className="oc-busy-line">
              <span className="o-spinner" aria-hidden="true" />
              {initialFiles?.length && !attempt
                ? 'Adding the files to this case…'
                : 'Choose the files in the window that opened. Ordin will read them.'}
            </p>
          )}
          <div className="ordin-assistant-dialog-footer">
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              onClick={onClose}
            >
              {issue ? 'Close' : 'Cancel'}
            </button>
            {issue && (
              <button
                type="button"
                className="o-btn"
                onClick={() => setAttempt(a => a + 1)}
              >
                Choose files again
              </button>
            )}
            {retained && (
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                onClick={onLibrary}
              >
                View case files
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p>
            {newChat
              ? 'Files belong to a case. Choose the case, and Ordin will start a new chat there. This chat stays in History.'
              : 'Files belong to a case. Choose which case these files are for.'}
          </p>
          <label className="ordin-assistant-field-label">
            Case{' '}
            <select
              aria-label="Project for imported files"
              className="ordin-assistant-input"
              value={selection}
              onChange={e => setSelection(e.currentTarget.value)}
            >
              <option value="">Choose a case</option>
              {projects.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="new">Start a new case</option>
            </select>
          </label>
          {selection === 'new' && (
            <label className="ordin-assistant-field-label">
              Name of the new case
              <input
                className="ordin-assistant-input"
                autoComplete="off"
                maxLength={200}
                value={name}
                onChange={e => setName(e.currentTarget.value)}
              />
            </label>
          )}
          <div className="ordin-assistant-dialog-footer">
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              disabled={!selection || (selection === 'new' && !name.trim())}
              onClick={chooseProject}
            >
              Choose files
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
