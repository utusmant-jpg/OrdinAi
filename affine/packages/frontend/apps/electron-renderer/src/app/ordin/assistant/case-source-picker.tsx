import { Modal } from '@affine/component/ui/modal';
import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import { useMemo, useState } from 'react';

import {
  FileBrowserControls,
  FilePager,
  useFileBrowser,
} from '../sections/file-browser';
import { sourceLabel } from '../sections/source-label';
import type {
  LibraryFile,
  Project,
  ProjectSourceCounts,
} from '../workspace-state';
import { CasePreparation } from './case-preparation';
import { MAX_FILES } from './case-retrieval';

export function CaseSourcePicker({
  files,
  projectCounts,
  project,
  selected,
  importNotice,
  onApply,
  onClose,
  onOpenOriginal,
  onOpenFiles,
  onPrepared,
  preparationFiles,
}: {
  files: LibraryFile[];
  projectCounts?: ProjectSourceCounts;
  project?: Project;
  selected: string[];
  importNotice?: string;
  onApply: (ids: string[]) => void;
  onClose: () => void;
  onOpenOriginal?: (file: LibraryFile, chosenIds: string[]) => void;
  onOpenFiles?: (chosenIds: string[]) => void;
  onPrepared?: (file: DiscoveryFile) => void;
  preparationFiles?: LibraryFile[];
}) {
  const scoped = useMemo(
    () =>
      project ? files.filter(file => file.projectId === project.id) : files,
    [files, project]
  );
  const [chosen, setChosen] = useState(() =>
    [...new Set(selected)]
      .filter(id => scoped.some(file => file.id === id))
      .slice(0, MAX_FILES)
  );
  const browser = useFileBrowser(scoped, project);
  const available = Math.max(0, MAX_FILES - chosen.length);
  const unselected = browser.matches.filter(file => !chosen.includes(file.id));
  const additions = unselected.slice(0, available);
  const hasFilters = !!(
    browser.folder ||
    browser.query.trim() ||
    browser.kind ||
    browser.readiness
  );
  return (
    <Modal
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title="Choose case sources"
      description="Tick the files Ordin should look in for your next question. It will leave the others alone."
      descriptionClassName="ordin-dialog-description"
      minHeight={0}
      contentOptions={{ className: 'ordin-case-picker' }}
      width={640}
    >
      <div className="ordin-case-picker-body">
        {importNotice && (
          <p
            role="status"
            style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
          >
            {importNotice}
          </p>
        )}
        <CasePreparation
          key={project?.id ?? 'no-project'}
          project={project}
          files={preparationFiles ?? scoped}
          onProcessed={onPrepared}
        />
        {projectCounts && (
          <p className="ordin-case-picker-counts" data-tnum>
            <span className="o-pill">
              {projectCounts.imported}{' '}
              {projectCounts.imported === 1 ? 'file' : 'files'} in the case
            </span>
            {projectCounts.searchable > 0 && (
              <span className="o-pill" data-tone="success">
                {projectCounts.searchable} read
              </span>
            )}
            {projectCounts.partial > 0 && (
              <span
                className="o-pill"
                data-tone="warning"
                title="Some pages or parts could not be read, such as scans without readable text"
              >
                {projectCounts.partial} partly read
              </span>
            )}
            {projectCounts.notSearchable > 0 && (
              <span className="o-pill" data-tone="danger">
                {projectCounts.notSearchable} not read
              </span>
            )}
          </p>
        )}
        {(scoped.length > 0 || !!project?.exhibitFolders?.length) && (
          <FileBrowserControls browser={browser} label="Find case files" />
        )}
        {scoped.length > 0 && (
          <div className="ordin-case-source-selection">
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              disabled={!additions.length}
              aria-label={
                additions.length < unselected.length
                  ? `Select first ${additions.length} matching indexed files`
                  : hasFilters
                    ? 'Select all matching indexed files'
                    : 'Select all indexed files in this project'
              }
              onClick={() =>
                setChosen(previous => [
                  ...new Set([...previous, ...additions.map(file => file.id)]),
                ])
              }
            >
              {additions.length < unselected.length
                ? `Tick the first ${additions.length} shown`
                : hasFilters
                  ? 'Tick all shown'
                  : 'Tick all files'}
            </button>
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              data-variant="ghost"
              disabled={!chosen.length}
              onClick={() => setChosen([])}
            >
              Clear selection
            </button>
            <p aria-live="polite">
              {chosen.length} of {scoped.length} files chosen
              {scoped.length > MAX_FILES
                ? ` · You can choose up to ${MAX_FILES} at a time`
                : ''}
            </p>
          </div>
        )}
        <div className="ordin-assistant-choices">
          {browser.visible.map(file => (
            <div key={file.id}>
              <label className="ordin-assistant-choice">
                <input
                  type="checkbox"
                  checked={chosen.includes(file.id)}
                  disabled={!chosen.includes(file.id) && available === 0}
                  onChange={event =>
                    setChosen(
                      event.currentTarget.checked
                        ? [...chosen, file.id]
                        : chosen.filter(id => id !== file.id)
                    )
                  }
                />
                <span>
                  {file.name} <small>{sourceLabel(file)}</small>
                </span>
              </label>
              {onOpenOriginal && (
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="ghost"
                  aria-label={'Open original: ' + file.name}
                  onClick={() => onOpenOriginal(file, chosen)}
                >
                  Open
                </button>
              )}
            </div>
          ))}
          {!browser.visible.length && (
            <p className="ordin-case-picker-empty">
              {scoped.length
                ? 'No matching case files.'
                : 'This case has no files Ordin can read yet. Add files to the case first.'}
            </p>
          )}
        </div>
        <FilePager
          label="Case source results"
          total={browser.matches.length}
          page={browser.page}
          setPage={browser.setPage}
        />
      </div>
      <div className="ordin-assistant-dialog-footer">
        {onOpenFiles && (
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            onClick={() => onOpenFiles(chosen)}
          >
            See all case files
          </button>
        )}
        <span className="ordin-consent-spacer" />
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
          aria-label="Use selected files"
          onClick={() => onApply(chosen)}
        >
          Look in these files
        </button>
      </div>
    </Modal>
  );
}
