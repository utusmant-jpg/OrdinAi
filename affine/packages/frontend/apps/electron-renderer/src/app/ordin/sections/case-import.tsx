import type {} from '@affine/electron/ordin-case';
import { useRef, useState } from 'react';

import { workspaceSaveComplete } from '../workspace-persistence';
import type { SectionPageProps } from '../workspace-state';
type CaseImportProps = Pick<SectionPageProps, 'update' | 'navigate'>;

/** Import state for a Lawborne case manifest, shared by its button and status. */
export function useCaseImport({ update }: Pick<CaseImportProps, 'update'>) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [project, setProject] = useState('');
  async function read(file: File) {
    if (!window.ordinCase || busy) return;
    setBusy(true);
    setNotice('Verifying originals and indexing case files…');
    setProject('');
    try {
      const response = await window.ordinCase.importManifest(file);
      if (!response.ok) {
        setNotice(response.error);
        return;
      }
      const { project, files, threads, skipped } = response.value;
      update(state => {
        const old = state.projects.find(p => p.id === project.id);
        const previous = old?.findings ?? [];
        const importedFindings = new Map(project.findings.map(f => [f.id, f]));
        const merged = old
          ? {
              ...old,
              findings: [
                ...previous.map(f => {
                  const imported = importedFindings.get(f.id);
                  return imported
                    ? {
                        ...f,
                        sourceState: imported.sourceState,
                        fileId: imported.fileId ?? f.fileId,
                      }
                    : f;
                }),
                ...project.findings.filter(
                  f => !previous.some(v => v.id === f.id)
                ),
              ],
            }
          : project;
        const ids = new Set(files.map(f => f.id));
        const chatIds = new Set(state.threads.map(t => t.id));
        return {
          ...state,
          projects: [
            merged,
            ...state.projects.filter(p => p.id !== project.id),
          ],
          files: [...files, ...state.files.filter(f => !ids.has(f.id))],
          threads: [
            ...threads.filter(t => !chatIds.has(t.id)),
            ...state.threads,
          ],
        };
      });
      await workspaceSaveComplete();
      setProject(project.id);
      setNotice(
        files.length +
          ' verified originals, ' +
          threads.length +
          ' chats, ' +
          project.findings.length +
          ' findings. Verification checks the original file hashes. See Case coverage for readability.' +
          (skipped.length ? ' Needs attention: ' + skipped.join('; ') : '')
      );
    } catch {
      setNotice(
        'The case import could not finish. You can reopen the same manifest to retry.'
      );
    } finally {
      setBusy(false);
      if (picker.current) picker.current.value = '';
    }
  }
  return { picker, busy, notice, project, read, setNotice };
}

type CaseImportState = ReturnType<typeof useCaseImport>;

/**
 * The hidden manifest picker for a Lawborne case. There is no button for it
 * in the app; release checks import their test cases through it.
 */
export function CaseImportButton({ state }: { state: CaseImportState }) {
  const { picker, read, setNotice } = state;
  return (
    <input
      hidden
      aria-label="Lawborne case manifest"
      ref={picker}
      type="file"
      accept="application/json,.json"
      onChange={e => {
        const f = e.target.files?.[0];
        if (f)
          read(f).catch(() => setNotice('Could not open the selected case.'));
      }}
    />
  );
}

/** Progress and result of a case import, with the way into the new matter. */
export function CaseImportStatus({
  state,
  navigate,
}: {
  state: CaseImportState;
  navigate: CaseImportProps['navigate'];
}) {
  const { busy, notice, project } = state;
  if (!notice && !project) return null;
  return (
    <section
      className="ordin-import-panel"
      data-state={busy ? 'busy' : project ? 'done' : 'notice'}
      aria-labelledby="ordin-case-import-title"
    >
      <div className="ordin-import-summary">
        <div>
          <h2 id="ordin-case-import-title">
            {busy
              ? 'Importing Lawborne case'
              : project
                ? 'Case imported'
                : 'Lawborne case import'}
          </h2>
          {notice && (
            <p className="ordin-import-notice" role="status">
              {notice}
            </p>
          )}
        </div>
        {project && (
          <div className="ordin-sec-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="sm"
              onClick={() =>
                navigate({ section: 'assistant', projectId: project })
              }
            >
              Open imported case
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
