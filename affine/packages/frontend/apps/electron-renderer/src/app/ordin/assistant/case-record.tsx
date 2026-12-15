import './case-record.css';

import { Modal } from '@affine/component/ui/modal';
import { ArrowRightSmallIcon } from '@blocksuite/icons/rc';
import { useMemo } from 'react';

import { useDocumentDock } from '../document-dock';
import {
  FileBrowserControls,
  FilePager,
  useFileBrowser,
} from '../sections/file-browser';
import { useMatterStatus } from '../sections/processing-detail';
import { fileReadiness } from '../ui/file-readiness';
import { FileKindIcon, plainKindLabel, Status } from '../ui/kit';
import type { LibraryFile, Project } from '../workspace-state';

function FileState({
  file,
  matter,
}: {
  file: LibraryFile;
  matter: ReturnType<typeof useMatterStatus>;
}) {
  const state = fileReadiness(file, matter);
  return (
    <Status tone={state.tone} busy={state.state === 'reading'}>
      {state.label}
    </Status>
  );
}

export function ProjectFiles({
  project,
  files,
  onClose,
}: {
  project: Project;
  files: LibraryFile[];
  onClose: () => void;
}) {
  const dock = useDocumentDock();
  const matter = useMatterStatus(project.id);
  const scoped = useMemo(
    () => files.filter(f => f.projectId === project.id),
    [files, project.id]
  );
  const browser = useFileBrowser(scoped, project);
  return (
    <Modal
      open
      onOpenChange={v => {
        if (!v) onClose();
      }}
      title="Case files"
      width={640}
      minHeight={0}
      contentOptions={{ className: 'ordin-project-files' }}
    >
      <p className="ordin-source-info">
        The files in {project.name}. Choose one to open it beside the chat.
      </p>
      <div className="ordin-project-files-scroll">
        {(scoped.length > 0 || !!project.exhibitFolders?.length) && (
          <FileBrowserControls browser={browser} label="Find a case file" />
        )}
        {browser.visible.length > 0 ? (
          <ul>
            {browser.visible.map(file => (
              <li key={file.id}>
                <button
                  type="button"
                  disabled={!file.sourceStatus || !dock}
                  onClick={() => {
                    if (!dock || !file.sourceStatus) return;
                    onClose();
                    dock.openDocument(file);
                  }}
                >
                  <FileKindIcon name={file.name} />
                  <span className="ordin-project-file-text">
                    <strong>{file.name}</strong>
                    <small>{plainKindLabel(file.name)}</small>
                  </span>
                  <FileState file={file} matter={matter} />
                  <ArrowRightSmallIcon aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ordin-source-info">
            {scoped.length
              ? 'No matching case files.'
              : 'This case has no files yet.'}
          </p>
        )}
        <FilePager
          label="Case files"
          total={browser.matches.length}
          page={browser.page}
          setPage={browser.setPage}
        />
      </div>
    </Modal>
  );
}
