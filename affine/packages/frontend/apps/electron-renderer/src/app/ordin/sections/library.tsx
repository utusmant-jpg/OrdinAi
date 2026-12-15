import './library.css';
import './files-page.css';

import { Button } from '@affine/component/ui/button';
import { Input } from '@affine/component/ui/input';
import {
  delimitedDelimiter,
  type DiscoveryContent,
  isPlainTextExhibit,
  isTextLineLocator,
  isTextRowLocator,
  pdfWithheldPages,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import { isRecordingName } from '@affine/electron/ordin-recordings';
import {
  FileIcon,
  FilterIcon,
  FolderIcon,
  ImageIcon,
  InformationIcon,
  PageIcon,
  SearchIcon,
  SettingsIcon,
  TextIcon,
  UploadIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  CasePreparation,
  type CasePreparationProgress,
} from '../assistant/case-preparation';
import { useDocumentDock } from '../document-dock';
import { fileReadiness, plainDetail, textStatus } from '../ui/file-readiness';
import {
  EmptyState,
  FileKindIcon,
  plainKindLabel,
  type SegOption,
  SegTabs,
  Status,
} from '../ui/kit';
import { workspaceSaveComplete } from '../workspace-persistence';
import type { LibraryFile, SectionPageProps } from '../workspace-state';
import { dateLabel, fileSize, PageHeader } from './common';
import { EvidenceProcessing } from './evidence-processing';
import { useExhibitFolders } from './exhibit-folders';
import {
  FileBrowserFilters,
  type FileGroup,
  fileKind,
  FilePager,
  inFileGroup,
  uncategorized,
  useFileBrowser,
} from './file-browser';
import { IdentifierSearch } from './identifier-search';
import { IndexedTextReader } from './indexed-text-reader';
import { fileVersionLabels, mergeFiles } from './library-files';
import {
  ImportProgressNotice,
  TextPreparationProgress,
} from './library-progress';
import { OriginalViewer, sourceLocation } from './original-viewer';
import {
  FileProcessingDetail,
  ProcessingSummary,
  useEvidenceModels,
  useMatterStatus,
} from './processing-detail';
import { fileIntoProductionFolders } from './production-folders';
import { ProductionLedger } from './production-ledger';
import { RecordingIndex } from './recording-index';
import { plainLocator, sourceLabel, withheldSummary } from './source-label';
import { VisualBrowser } from './visual-browser';

function LibraryToolbar({
  browser,
  files,
  visualSearch,
  identifierSearch,
  preparingText,
  preparationDetail,
  scope,
}: {
  browser: ReturnType<typeof useFileBrowser>;
  files: LibraryFile[];
  visualSearch?: ReactNode;
  identifierSearch?: ReactNode;
  preparingText: number;
  /** Page counts and time estimate, kept out of the status announcement. */
  preparationDetail?: ReactNode;
  /** Folder picker and folder actions, shown with the other tools. */
  scope?: ReactNode;
}) {
  const id = useId();
  const [panel, setPanel] = useState<'filters' | 'visual' | 'identifiers'>();
  const filterCount =
    Number(!!browser.kind) +
    Number(!!browser.readiness) +
    Number(browser.order !== 'name');
  const [tools, setTools] = useState<boolean>();
  // A docked reader can leave very little space for the file list. Only
  // collapse unused tools. Preserve explicit choices, filters and edits.
  const toolbar = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!toolbar.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < 760);
    });
    observer.observe(toolbar.current);
    return () => observer.disconnect();
  }, []);
  const toolsOpen =
    (tools ?? (!narrow && !!browser.project?.exhibitFolders?.length)) ||
    filterCount > 0 ||
    !!browser.folder ||
    !!panel;
  const toggle = (next: typeof panel) =>
    setPanel(current => (current === next ? undefined : next));
  const groups = useMemo(() => {
    const count = (group: FileGroup) =>
      files.filter(file => inFileGroup(file, group)).length;
    const options: SegOption<FileGroup>[] = [
      { value: 'all', label: 'All files', count: files.length },
      { value: 'document', label: 'Documents', count: count('document') },
      { value: 'recording', label: 'Recordings', count: count('recording') },
      { value: 'image', label: 'Photos', count: count('image') },
    ];
    if (count('other'))
      options.push({ value: 'other', label: 'Other', count: count('other') });
    if (count('attention'))
      options.push({
        value: 'attention',
        label: 'Needs attention',
        count: count('attention'),
      });
    return options;
  }, [files]);
  return (
    <div className="ordin-library-toolbar" ref={toolbar}>
      <div className="ofl-bar">
        <SegTabs
          label="Kind of file"
          options={groups}
          value={
            groups.some(g => g.value === browser.group) ? browser.group : 'all'
          }
          onChange={browser.changeGroup}
          idPrefix="ofl"
        />
        <span className="ofl-bar-end">
          <Input
            className="ordin-library-search"
            aria-label="Search files"
            placeholder="Find a file by name"
            value={browser.query}
            onChange={browser.changeQuery}
            preFix={<SearchIcon aria-hidden="true" />}
          />
          <button
            type="button"
            className="o-btn"
            data-active={toolsOpen || undefined}
            aria-expanded={toolsOpen}
            aria-controls={id + '-tools'}
            onClick={() => {
              setTools(!toolsOpen);
              if (toolsOpen) setPanel(undefined);
            }}
          >
            <FilterIcon aria-hidden="true" />
            More tools
          </button>
        </span>
      </div>
      <div
        id={id + '-tools'}
        className="ofl-tools"
        hidden={!toolsOpen}
        onFocus={() => setTools(true)}
      >
        {scope}
        <span className="ofl-tools-end">
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            data-active={panel === 'filters' || filterCount > 0 || undefined}
            aria-label={
              filterCount ? `Sort and filter, ${filterCount} active` : undefined
            }
            aria-expanded={panel === 'filters'}
            aria-controls={id + '-filters'}
            onClick={() => toggle('filters')}
          >
            <FilterIcon aria-hidden="true" />
            Sort and filter
            {filterCount > 0 && (
              <span className="ordin-library-filter-count" aria-hidden="true">
                {filterCount}
              </span>
            )}
          </button>
          {visualSearch && (
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              data-active={panel === 'visual' || undefined}
              aria-expanded={panel === 'visual'}
              aria-controls={id + '-visual'}
              onClick={() => toggle('visual')}
            >
              <ImageIcon aria-hidden="true" /> Search photos and video
            </button>
          )}
          {identifierSearch && (
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              data-active={panel === 'identifiers' || undefined}
              aria-expanded={panel === 'identifiers'}
              aria-controls={id + '-identifiers'}
              onClick={() => toggle('identifiers')}
            >
              <TextIcon aria-hidden="true" />
              Find phone numbers, plates and IDs
            </button>
          )}
        </span>
      </div>
      <div
        id={id + '-filters'}
        className="ordin-library-filters"
        hidden={panel !== 'filters'}
      >
        <FileBrowserFilters browser={browser} />
        {filterCount > 0 && (
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            data-size="sm"
            onClick={() => {
              browser.changeKind('');
              browser.changeReadiness('');
              browser.changeOrder('name');
            }}
          >
            Reset filters
          </button>
        )}
      </div>
      {identifierSearch && (
        <div id={id + '-identifiers'} hidden={panel !== 'identifiers'}>
          {identifierSearch}
        </div>
      )}
      {visualSearch && panel === 'visual' && (
        <div id={id + '-visual'}>{visualSearch}</div>
      )}
      <div className="ordin-library-activity" role="status">
        {preparingText > 0 && (
          <span>
            Reading {preparingText} {preparingText === 1 ? 'file' : 'files'}…
          </span>
        )}
      </div>
      {preparingText > 0 && preparationDetail}
    </div>
  );
}

function SourceReader({
  file,
  locator,
}: {
  file: LibraryFile;
  locator?: string;
}) {
  const [content, setContent] = useState<DiscoveryContent>();
  const [issue, setIssue] = useState('');
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const bridge = window.ordinDiscovery;
    if (!bridge || !file.projectId || !file.passageCount) return;
    let live = true;
    const fail = () => {
      if (live)
        setIssue(
          'Could not load the saved passages. Reopen the file to try again.'
        );
    };
    void bridge
      .read(file.projectId, file.id)
      .then(result => {
        if (!live) return;
        if (
          result.ok &&
          result.value.id === file.id &&
          result.value.projectId === file.projectId
        ) {
          setContent(result.value);
          const exact = result.value.passages.findIndex(
            p => p.locator === locator
          );
          const page = locator?.match(/\bpage\s+(\d+)\b/i);
          const fallback = page
            ? result.value.passages.findIndex(p =>
                new RegExp(
                  '^Page ' + sourceLocation(locator).page + '(?:\\b|$)',
                  'i'
                ).test(p.locator)
              )
            : -1;
          setIndex(Math.max(0, exact >= 0 ? exact : fallback));
        } else if (!result.ok && result.originalState) {
          setContent(undefined);
          setIssue(result.error);
        } else fail();
      })
      .catch(fail);
    return () => {
      live = false;
    };
  }, [file.id, file.projectId, file.passageCount, file.updatedAt, locator]);
  if (!file.passageCount) return null;
  if (issue) return <p role="alert">{issue}</p>;
  const passage = content?.passages[index];
  if (!content || !passage)
    return (
      <p className="ordin-library-loading" role="status">
        <span className="o-spinner" aria-hidden="true" />
        Loading saved passages…
      </p>
    );
  return (
    <section className="ordin-source-reader" aria-label="Extracted source">
      <div className="ordin-source-reader-bar">
        <label>
          Show{' '}
          <select
            className="ordin-field"
            value={index}
            title={passage.locator}
            onChange={e => setIndex(Number(e.currentTarget.value))}
          >
            {content.passages.map((p, i) => (
              <option key={p.locator} value={i}>
                {plainLocator(p.locator)}
              </option>
            ))}
          </select>
        </label>
        <span className="ordin-source-reader-count" aria-hidden="true">
          {index + 1} / {content.passages.length}
        </span>
      </div>
      <div className="ordin-source-body">{passage.text}</div>
    </section>
  );
}

export function Library(props: SectionPageProps) {
  return <LibraryPage key={props.route.projectId ?? ''} {...props} />;
}
function LibraryPage({ state, update, navigate, route }: SectionPageProps) {
  const dock = useDocumentDock();
  const [importMode, setImportMode] = useState<'files' | 'folder'>();
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState<string>();
  const [changingLink, setChangingLink] = useState(false);
  const [unverifiedOriginal, setUnverifiedOriginal] = useState<string>();
  const [selection, setSelected] = useState<Set<string>>(() => new Set());
  const [recordingProgress, setRecordingProgress] =
    useState<CasePreparationProgress>();
  const [processingFor, setProcessingFor] = useState<string>();
  const projectId = route.projectId;
  const project = state.projects.find(p => p.id === projectId);
  const matter = useMatterStatus(project?.id);
  const models = useEvidenceModels();
  const importProject = project?.id;
  // Reconcile native records after an interrupted import or renderer restart.
  useEffect(() => {
    const bridge = window.ordinDiscovery;
    if (!bridge || bridge.onFileUpdated || !importProject) return;
    let live = true;
    const recover = async () => {
      const started = Date.now();
      const result = await bridge.list(importProject);
      if (!live) return;
      if (result.ok) {
        const incoming = result.value.filter(
          f => f.projectId === importProject
        );
        const ids = new Set(incoming.map(f => f.id));
        update(s => {
          const files = s.files.filter(
            f =>
              f.projectId !== importProject ||
              f.originalStorage !== 'linked' ||
              f.updatedAt >= started ||
              ids.has(f.id)
          );
          return mergeFiles(
            files.length === s.files.length ? s : { ...s, files },
            incoming
          );
        });
      } else setNotice('Could not refresh this case’s files.');
    };
    void recover().catch(() => {
      if (live) setNotice('Could not refresh this case’s files.');
    });
    return () => {
      live = false;
    };
  }, [importProject, update]);
  const files = useMemo(
    () => state.files.filter(f => f.projectId === projectId),
    [state.files, projectId]
  );
  const browser = useFileBrowser(files, project);
  const duplicateNames = useMemo(() => {
    const seen = new Set<string>();
    const duplicateNames = new Set<string>();
    for (const file of files) {
      if (seen.has(file.name)) duplicateNames.add(file.name);
      seen.add(file.name);
    }
    return duplicateNames;
  }, [files]);
  const versions = useMemo(() => fileVersionLabels(files), [files]);
  const preparingText = files.filter(
    f => f.pdfCoverage?.state === 'indexing' || f.imageOcr === 'pending'
  ).length;
  const selected = useMemo(
    () => new Set(files.filter(f => selection.has(f.id)).map(f => f.id)),
    [files, selection]
  );
  const matchingSelected = browser.matches.filter(f =>
    selected.has(f.id)
  ).length;
  const allMatchingSelected = matchingSelected === browser.matches.length;
  const file = files.find(f => f.id === route.id);
  const openedLink = useRef('');
  const linkedOriginal =
    dock && !route.details && file?.sourceStatus ? file : undefined;
  useEffect(() => {
    if (!dock || !linkedOriginal) {
      openedLink.current = '';
      return;
    }
    const key = JSON.stringify([linkedOriginal.id, route.locator]);
    if (openedLink.current !== key) {
      openedLink.current = key;
      dock.openDocument(linkedOriginal, route.locator);
    }
  }, [dock, linkedOriginal, route.locator]);
  function details(f: LibraryFile) {
    navigate({
      section: 'library',
      projectId: f.projectId,
      id: f.id,
      details: true,
    });
  }
  function open(f: LibraryFile) {
    if (dock && f.sourceStatus) dock.openDocument(f);
    else navigate({ section: 'library', projectId: f.projectId, id: f.id });
  }
  async function addFiles(mode: 'files' | 'folder') {
    if (importMode || !importProject || !window.ordinDiscovery) return;
    setImportMode(mode);
    setNotice('');
    try {
      const result = await window.ordinDiscovery.chooseFiles(
        importProject,
        mode
      );
      if (!result.ok) {
        setNotice(result.error);
        return;
      }
      const { files, skipped, production } = result.value;
      const imported = files.filter(f => f.projectId === importProject);
      let filing = undefined as
        | ReturnType<typeof fileIntoProductionFolders>
        | undefined;
      update(s => {
        const merged = mergeFiles(s, imported);
        // A production folder keeps its own structure: each file goes into a
        // project folder named after the production folder it came from.
        const current = merged.projects.find(p => p.id === importProject);
        filing =
          mode === 'folder' && current
            ? fileIntoProductionFolders(current.exhibitFolders, imported)
            : undefined;
        if (!production && !filing?.filed) return merged;
        return {
          ...merged,
          projects: merged.projects.map(project =>
            project.id === importProject
              ? {
                  ...project,
                  ...(production
                    ? {
                        productions: [
                          production,
                          ...(project.productions ?? []),
                        ],
                      }
                    : {}),
                  ...(filing?.filed ? { exhibitFolders: filing.folders } : {}),
                  updatedAt: Date.now(),
                }
              : project
          ),
        };
      });
      await workspaceSaveComplete();
      browser.reset();
      const revised = production?.items.filter(
        item => item.status === 'replacement'
      ).length;
      const copies = production?.items.filter(
        item => item.status === 'duplicate'
      ).length;
      setNotice(
        [
          files.length
            ? `Imported ${files.length} ${files.length === 1 ? 'file' : 'files'}.`
            : '',
          filing?.filed
            ? filingNotice(filing.filed, files.length, filing.used)
            : '',
          revised
            ? revised +
              (revised === 1 ? ' revised exhibit.' : ' revised exhibits.')
            : '',
          copies
            ? copies +
              (copies === 1 ? ' exact copy' : ' exact copies') +
              ' already in Files.'
            : '',
          ...skipped,
        ]
          .filter(Boolean)
          .join('\n')
      );
    } catch {
      setNotice('Could not import the selected files. Try again.');
    } finally {
      setImportMode(undefined);
    }
  }
  async function updateLink(f: LibraryFile, remove: boolean) {
    const bridge = window.ordinDiscovery;
    if (!bridge || !f.projectId || changingLink) return;
    setChangingLink(true);
    setNotice('');
    try {
      if (!remove) {
        setUnverifiedOriginal(f.id);
        const result = await bridge.verifyOriginal?.(f.projectId, f.id);
        if (result?.ok && result.value === 'current') {
          setRefresh(n => n + 1);
          setUnverifiedOriginal(undefined);
        }
        setNotice(
          result?.ok
            ? {
                current: 'Original verified against the imported file.',
                changed:
                  'The original changed since import. Use the original version or add the changed file as a new exhibit.',
                unavailable:
                  'The original is unavailable. Restore it to its original location and try again.',
              }[result.value]
            : 'Could not verify the original.'
        );
        return;
      }
      const result = await bridge.removeLink?.(f.projectId, f.id);
      if (!result?.ok || !result.value) {
        setNotice('Could not remove the file link.');
        return;
      }
      update(s => ({
        ...s,
        files: s.files.filter(
          item => item.id !== f.id || item.projectId !== f.projectId
        ),
      }));
      setConfirmRemove(undefined);
      setNotice('Link removed. The original file was not deleted.');
      navigate({ section: 'library', projectId: f.projectId });
    } catch {
      setNotice(
        remove
          ? 'Could not remove the file link.'
          : 'Could not verify the original.'
      );
    } finally {
      setChangingLink(false);
    }
  }
  const folders = useExhibitFolders({
    project: project ?? { id: '', name: '', updatedAt: 0 },
    update,
    view: browser.folder,
    changeFolder: browser.changeFolder,
    selected,
    select: setSelected,
  });
  if (route.id && !linkedOriginal) {
    const owner = state.projects.find(p => p.id === file?.projectId);
    const version = file && versions.get(file.id);
    const status = file && textStatus(file);
    const ready = file && fileReadiness(file, matter);
    return (
      <div className="ordin-library-detail" data-contents>
        <PageHeader
          crumbs={
            project
              ? [
                  {
                    label: project.name,
                    onClick: () =>
                      navigate({ section: 'projects', id: project.id }),
                  },
                  {
                    label: 'Files',
                    onClick: () => navigate({ section: 'library', projectId }),
                  },
                ]
              : [
                  {
                    label: 'Library',
                    onClick: () => navigate({ section: 'library', projectId }),
                  },
                ]
          }
          title={file?.name ?? 'File unavailable'}
          className="ofd-head"
          meta={
            file &&
            status &&
            ready && (
              <>
                <Status
                  tone={ready.tone}
                  busy={ready.state === 'reading'}
                  title={ready.state === 'waiting' ? ready.label : status.label}
                >
                  {ready.label}
                </Status>
                <span className="ofd-kind">
                  {[
                    plainKindLabel(file.name),
                    plainDetail(file, ready),
                    fileSize(file.size),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </>
            )
          }
          action={
            file?.sourceStatus &&
            unverifiedOriginal !== file.id &&
            dock && (
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                data-size="lg"
                onClick={() => dock.openDocument(file, route.locator)}
              >
                <PageIcon aria-hidden="true" />
                Open this file
              </button>
            )
          }
        />
        {notice && (
          <p className="ordin-library-notice ordin-source-notice" role="status">
            {notice}
          </p>
        )}
        {!file && (
          <EmptyState icon={<FileIcon />} title="This file is not in the case">
            <p>It may have been removed from the case.</p>
          </EmptyState>
        )}
        {file && (
          <>
            <details
              className="ok-more ordin-file-information"
              open={route.details}
            >
              <summary>About this file</summary>
              <dl className="ordin-sec-properties">
                <dt>Size</dt>
                <dd>{fileSize(file.size)}</dd>
                <dt>Added or updated</dt>
                <dd>{dateLabel(file.updatedAt)}</dd>
                <dt>Case</dt>
                <dd>{owner?.name ?? 'Not in a case'}</dd>
                {version && (
                  <>
                    <dt>Version</dt>
                    <dd>{version}</dd>
                  </>
                )}
                {file.productionPath && (
                  <>
                    <dt>Came from</dt>
                    <dd className="ordin-library-provenance">
                      {file.productionPath}
                    </dd>
                  </>
                )}
                {file.bates && (
                  <>
                    <dt>Bates</dt>
                    <dd className="ordin-library-provenance">{file.bates}</dd>
                  </>
                )}
                {file.sha256 && (
                  <>
                    <dt>Fingerprint (SHA-256)</dt>
                    <dd className="ordin-library-provenance">
                      <code>{file.sha256}</code>
                    </dd>
                  </>
                )}
                <dt>Kept at</dt>
                <dd>
                  {file.originalStorage === 'linked'
                    ? 'Where you saved it. Ordin does not copy it, so keep it in the same place.'
                    : file.sourceStatus
                      ? 'A copy saved inside Ordin'
                      : 'Where you saved it'}
                </dd>
                {file.sourceStatus && (
                  <>
                    <dt>What Ordin read</dt>
                    <dd>
                      {(fileReadiness(file).state === 'ready' &&
                        plainDetail(file)) ||
                        sourceLabel(file)}
                    </dd>
                    {file.coverageNotes?.map(note => (
                      <dd key={note}>{note}</dd>
                    ))}
                  </>
                )}
              </dl>
            </details>
            {file.originalStorage === 'linked' && (
              <div className="ordin-library-link-actions">
                <Button
                  disabled={changingLink}
                  onClick={() => void updateLink(file, false)}
                >
                  Check the original file
                </Button>
                {confirmRemove === file.id ? (
                  <>
                    <p className="ordin-library-confirm">
                      Remove this file from the case? The original on your
                      computer is not deleted.
                    </p>
                    <Button
                      disabled={changingLink}
                      variant="error"
                      onClick={() => void updateLink(file, true)}
                    >
                      Yes, remove it
                    </Button>
                    <Button
                      disabled={changingLink}
                      onClick={() => setConfirmRemove(undefined)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    disabled={changingLink}
                    onClick={() => setConfirmRemove(file.id)}
                  >
                    Remove from this case
                  </Button>
                )}
              </div>
            )}
            {file.sourceStatus && unverifiedOriginal !== file.id && (
              <>
                {file.pdfCoverage?.state === 'stopped' &&
                  file.projectId &&
                  window.ordinDiscovery?.retryPdf && (
                    <Button
                      onClick={() => {
                        if (!file.projectId) return;
                        void window.ordinDiscovery
                          ?.retryPdf?.(file.projectId, file.id)
                          .then(result => {
                            if (result.ok)
                              update(s => mergeFiles(s, [result.value]));
                            else setNotice(result.error);
                          })
                          .catch(() =>
                            setNotice('Could not resume reading this PDF.')
                          );
                      }}
                    >
                      {file.pdfCoverage.failedPages?.length
                        ? 'Try reading again'
                        : 'Continue reading'}
                    </Button>
                  )}
                {!!file.pdfCoverage?.reviewPages?.length && (
                  <p className="ordin-library-callout" data-tone="warning">
                    <WarningIcon aria-hidden="true" />
                    Ordin was unsure here. Check its reading against the
                    original on{' '}
                    {file.pdfCoverage.reviewPages.length === 1
                      ? 'page'
                      : 'pages'}{' '}
                    {file.pdfCoverage.reviewPages.join(', ')}.
                    {dock && (
                      <Button
                        variant="plain"
                        onClick={() =>
                          dock.openDocument(
                            file,
                            'Page ' + file.pdfCoverage?.reviewPages?.[0]
                          )
                        }
                      >
                        Open first flagged page
                      </Button>
                    )}
                  </p>
                )}
                {!!file.pdfCoverage?.failedPages?.length && (
                  <p className="ordin-library-callout" data-tone="danger">
                    <WarningIcon aria-hidden="true" />
                    Ordin could not read{' '}
                    {file.pdfCoverage.failedPages.length === 1
                      ? 'page '
                      : 'pages '}
                    {file.pdfCoverage.failedPages.join(', ')}.
                  </p>
                )}
                {file.pdfCoverage && pdfWithheldPages(file.pdfCoverage) > 0 && (
                  <p className="ordin-library-callout" data-tone="info">
                    {withheldSummary(file.pdfCoverage)} in the produced copy
                    (pages{' '}
                    {[
                      ...(file.pdfCoverage.redacted ?? []),
                      ...(file.pdfCoverage.blank ?? []),
                    ]
                      .sort(([a], [b]) => a - b)
                      .map(([first, last]) =>
                        first === last ? String(first) : first + '–' + last
                      )
                      .join(', ')}
                    ). Nothing on them can be read, so they are not counted as
                    missing text.
                  </p>
                )}
                {file.pdfCoverage && file.pdfCoverage.gaps.length > 0 && (
                  <p className="ordin-library-callout" data-tone="warning">
                    <WarningIcon aria-hidden="true" />
                    Some words may be missing on pages{' '}
                    {file.pdfCoverage.gaps
                      .map(([first, last]) =>
                        first === last ? String(first) : first + '–' + last
                      )
                      .join(', ')}
                    .
                  </p>
                )}
                {dock ? null : (
                  <OriginalViewer
                    file={file}
                    matter={matter}
                    locator={route.locator}
                    onProcessed={latest => {
                      if (
                        latest.id === file.id &&
                        latest.projectId === file.projectId
                      )
                        update(s => mergeFiles(s, [latest]));
                    }}
                  />
                )}
                {file.projectId &&
                ((usesTextIndex(file) && !route.locator) ||
                  ((usesTextIndex(file) || isPlainTextExhibit(file)) &&
                    (isTextLineLocator(route.locator) ||
                      (usesTextIndex(file) &&
                        isTextRowLocator(route.locator))))) &&
                window.ordinDiscovery?.textPage ? (
                  !file.textIndexed || file.passageCount ? (
                    <IndexedTextReader
                      key={JSON.stringify([file.id, route.locator, refresh])}
                      projectId={file.projectId}
                      file={file}
                      fileId={file.id}
                      locator={route.locator}
                      rows={!!delimitedDelimiter(file.name)}
                    />
                  ) : null
                ) : (
                  <SourceReader
                    locator={route.locator}
                    key={JSON.stringify([
                      file.id,
                      file.updatedAt,
                      refresh,
                      route.locator,
                    ])}
                    file={file}
                  />
                )}
                <RecordingIndex
                  key={'recording-index:' + file.id}
                  file={file}
                  onProcessed={latest => {
                    if (
                      latest.projectId === file.projectId &&
                      latest.id === file.id
                    )
                      update(s => mergeFiles(s, [latest]));
                  }}
                />
                {file.sourceFormat !== 'pdf' && !/\.pdf$/i.test(file.name) && (
                  <EvidenceProcessing
                    key={file.id}
                    file={file}
                    onProcessed={latest => {
                      if (
                        latest.id === file.id &&
                        latest.projectId === file.projectId
                      ) {
                        update(s => mergeFiles(s, [latest]));
                        setRefresh(n => n + 1);
                      }
                    }}
                  />
                )}
                {file.projectId &&
                  (isRecordingName(file.name) ||
                    /\.(?:png|jpeg|jpg|webp|pdf)$/i.test(file.name)) && (
                    <Button
                      variant="plain"
                      className="ordin-library-settings-link"
                      prefix={<SettingsIcon />}
                      onClick={() =>
                        navigate({ section: 'settings', id: 'evidence' })
                      }
                    >
                      Reading settings
                    </Button>
                  )}
              </>
            )}
          </>
        )}
      </div>
    );
  }
  const canAdd = !importMode && !!window.ordinDiscovery;
  return (
    <div className="ordin-library-page" data-contents>
      <PageHeader
        crumbs={
          project
            ? [
                {
                  label: project.name,
                  onClick: () =>
                    navigate({ section: 'projects', id: project.id }),
                },
              ]
            : []
        }
        title="Files"
        description={
          project && files.length
            ? 'Everything in this case. Click a file to open it beside this list.'
            : undefined
        }
        action={
          project &&
          files.length > 0 && (
            <>
              <button
                type="button"
                className="o-btn"
                data-size="lg"
                disabled={!canAdd}
                aria-busy={importMode === 'folder' || undefined}
                title="Add every file in a folder, keeping its sub-folders"
                onClick={() => void addFiles('folder')}
              >
                <FolderIcon aria-hidden="true" />
                Add a folder
              </button>
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                data-size="lg"
                disabled={!canAdd}
                aria-busy={importMode === 'files' || undefined}
                onClick={() => void addFiles('files')}
              >
                <UploadIcon aria-hidden="true" />
                Add files
              </button>
            </>
          )
        }
      />
      {!projectId && !!state.projects.length && (
        <label className="ordin-source-destination">
          Show files for{' '}
          <select
            value={importProject ?? ''}
            onChange={e =>
              navigate({
                section: 'library',
                projectId: e.currentTarget.value || undefined,
              })
            }
          >
            <option value="">Files not in a case</option>
            {state.projects.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {importMode && importProject && (
        <ImportProgressNotice
          projectId={importProject}
          folder={importMode === 'folder'}
        />
      )}
      {notice && (
        <p className="ordin-library-notice ordin-source-notice" role="status">
          {notice}
        </p>
      )}
      {project && (
        <CasePreparation
          project={project}
          files={files}
          matterName={id => state.projects.find(p => p.id === id)?.name}
          onProcessed={file => update(s => mergeFiles(s, [file]))}
          onProgress={setRecordingProgress}
          onReport={report =>
            update(s => ({
              ...s,
              projects: s.projects.map(item =>
                item.id === project.id
                  ? {
                      ...item,
                      recordingPreparation: report,
                      updatedAt: Date.now(),
                    }
                  : item
              ),
            }))
          }
        />
      )}
      {project && <ProcessingSummary files={files} matter={matter} />}
      <section
        className="ordin-library-browser"
        aria-label="Browse files"
        data-selectable={!!project || undefined}
        data-empty={!files.length || undefined}
      >
        {files.length > 0 && (
          <LibraryToolbar
            browser={browser}
            files={files}
            preparingText={preparingText}
            preparationDetail={<TextPreparationProgress files={files} />}
            scope={project && folders.scope}
            visualSearch={
              project &&
              window.ordinDiscovery &&
              files.some(f =>
                ['Video', 'Image'].includes(fileKind(f.name))
              ) && (
                <VisualBrowser
                  key={project.id}
                  projectId={project.id}
                  files={files}
                  onOpen={(file, locator) => {
                    if (dock && file.sourceStatus)
                      dock.openDocument(file, locator);
                    else
                      navigate({
                        section: 'library',
                        projectId,
                        id: file.id,
                        locator,
                      });
                  }}
                />
              )
            }
            identifierSearch={
              project &&
              window.ordinDiscovery && (
                <IdentifierSearch
                  projectId={project.id}
                  project={project}
                  update={update}
                  files={files}
                  onOpen={(file, locator) => {
                    if (dock && file.sourceStatus)
                      dock.openDocument(file, locator);
                    else
                      navigate({
                        section: 'library',
                        projectId,
                        id: file.id,
                        locator,
                      });
                  }}
                />
              )
            }
          />
        )}
        {project && (
          <ProductionLedger
            state={state}
            key={project.id}
            project={project}
            files={files}
            navigate={navigate}
          />
        )}
        {project && files.length === 0 && folders.scope}
        {project && folders.panel}
        {browser.matches.length > 0 ? (
          <>
            <div className="ofl-head">
              {project && (
                <label className="ofl-select-all">
                  <input
                    type="checkbox"
                    aria-label="Select matching files"
                    title="Select every file shown, across all pages"
                    checked={allMatchingSelected}
                    ref={input => {
                      if (input)
                        input.indeterminate =
                          matchingSelected > 0 && !allMatchingSelected;
                    }}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      setSelected(current => {
                        const next = new Set(current);
                        for (const { id } of browser.matches) {
                          if (checked) next.add(id);
                          else next.delete(id);
                        }
                        return next;
                      });
                    }}
                  />
                  <span aria-hidden="true">Select all</span>
                </label>
              )}
              <span className="ordin-library-count">
                {browser.matches.length === files.length
                  ? `${files.length} ${files.length === 1 ? 'file' : 'files'}`
                  : `${browser.matches.length} of ${files.length} files`}
              </span>
            </div>
            <ul
              className="ordin-library-list ofl-list"
              aria-label="Files in this case"
              id="ofl-panel"
            >
              {browser.visible.map(f => {
                const folder = browser.folder
                  ? undefined
                  : browser.foldersByFile.get(f.id);
                const version = versions.get(f.id);
                const productionPath =
                  duplicateNames.has(f.name) && f.productionPath !== f.name
                    ? f.productionPath
                    : undefined;
                const label = [f.name, version, productionPath]
                  .filter(Boolean)
                  .join(', ');
                const incomplete =
                  matter?.state === 'finished' &&
                  matter.gaps.some(g => g.fileId === f.id);
                const status = incomplete
                  ? { label: 'Incomplete', tone: 'warning' as const }
                  : textStatus(f);
                const preparing =
                  recordingProgress?.fileId === f.id && isRecordingName(f.name)
                    ? recordingProgress
                    : undefined;
                const ready = incomplete
                  ? ({
                      state: 'attention',
                      label: 'Partly read',
                      tone: 'warning',
                    } as const)
                  : fileReadiness(f, matter, !!preparing);
                const detail = sourceLabel(f);
                // Once a file is read, a short plain line is enough; until then
                // the row says exactly what is holding it up.
                const plain =
                  ready.state === 'attention' || ready.state === 'saved'
                    ? detail
                    : plainDetail(f, ready) ||
                      (ready.state === 'waiting' ? 'Not read yet' : detail);
                const preparingPercent = preparing?.state?.total
                  ? Math.min(
                      100,
                      Math.round(
                        (preparing.state.done / preparing.state.total) * 100
                      )
                    )
                  : undefined;
                const working = ready.state === 'reading';
                return (
                  <li
                    key={f.id}
                    className="ordin-library-row ofl-row"
                    data-selected={selected.has(f.id) || undefined}
                    data-working={working || undefined}
                    data-expanded={processingFor === f.id || undefined}
                  >
                    <div className="ofl-row-main">
                      {project && (
                        <input
                          type="checkbox"
                          aria-label={'Select ' + label}
                          checked={selected.has(f.id)}
                          onChange={event => {
                            const checked = event.currentTarget.checked;
                            setSelected(current => {
                              const next = new Set(current);
                              if (checked) next.add(f.id);
                              else next.delete(f.id);
                              return next;
                            });
                          }}
                        />
                      )}
                      <FileKindIcon name={f.name} />
                      <div className="ordin-library-file ofl-file">
                        <button
                          type="button"
                          className="ordin-library-open ofl-open"
                          aria-label={label}
                          title={f.name}
                          onClick={() => open(f)}
                        >
                          {f.name}
                        </button>
                        <span className="ofl-meta">
                          <span>{plainKindLabel(f.name)}</span>
                          {plain && <span>{plain}</span>}
                          <span className="ordin-library-size">
                            {fileSize(f.size)}
                          </span>
                          {version && (
                            <span className="ordin-library-tag">{version}</span>
                          )}
                          {productionPath && (
                            <span
                              className="ordin-library-path"
                              title={productionPath}
                            >
                              {productionPath}
                            </span>
                          )}
                          {folder && (
                            <button
                              type="button"
                              className="ordin-library-chip"
                              title={'Show folder ' + folder.name}
                              onClick={() => browser.changeFolder(folder.id)}
                            >
                              <FolderIcon aria-hidden="true" />
                              {folder.name}
                            </button>
                          )}
                        </span>
                        {preparing && (
                          <span
                            className="ordin-library-file-progress"
                            role="progressbar"
                            aria-label={'Preparing ' + f.name}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={preparingPercent}
                            data-indeterminate={
                              preparingPercent === undefined ? true : undefined
                            }
                          >
                            <span
                              style={
                                preparingPercent === undefined
                                  ? undefined
                                  : { width: preparingPercent + '%' }
                              }
                            />
                          </span>
                        )}
                      </div>
                      <span className="ordin-library-text ofl-status">
                        <Status
                          tone={ready.tone}
                          busy={working}
                          title={
                            ready.state === 'waiting'
                              ? ready.label + ' · ' + plain
                              : status.label + ' · ' + detail
                          }
                        >
                          {ready.label}
                        </Status>
                      </span>
                      <button
                        type="button"
                        className="o-btn ordin-library-details"
                        data-variant="ghost"
                        data-size="sm"
                        title="See how Ordin read this file"
                        aria-label={'Processing details for ' + label}
                        aria-expanded={processingFor === f.id}
                        onClick={() =>
                          setProcessingFor(current =>
                            current === f.id ? undefined : f.id
                          )
                        }
                      >
                        <InformationIcon aria-hidden="true" />
                        Details
                      </button>
                    </div>
                    {processingFor === f.id && (
                      <FileProcessingDetail
                        file={f}
                        matter={matter}
                        models={models}
                        onMore={() => details(f)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <footer className="ordin-library-footer">
              {folders.selectionBar}
              <FilePager
                total={browser.matches.length}
                page={browser.page}
                setPage={browser.setPage}
                label="Files"
              />
            </footer>
          </>
        ) : files.length ? (
          !browser.query.trim() &&
          !browser.kind &&
          !browser.readiness &&
          browser.group === 'all' &&
          browser.folder &&
          browser.folder !== uncategorized ? (
            <EmptyState icon={<FolderIcon />} title="This folder is empty">
              <p>Tick files in All files, then move them here.</p>
              <button
                type="button"
                className="o-btn"
                onClick={() => browser.changeFolder('')}
              >
                View all files
              </button>
            </EmptyState>
          ) : (
            <EmptyState icon={<SearchIcon />} title="No matching files">
              <p>Try another name, or show every file again.</p>
              <button type="button" className="o-btn" onClick={browser.reset}>
                Clear filters
              </button>
            </EmptyState>
          )
        ) : (
          <div className="ofl-drop">
            <span className="ok-empty-icon" aria-hidden="true">
              <UploadIcon />
            </span>
            <h2>
              {project ? 'Add the discovery for this case' : 'No files yet'}
            </h2>
            <p>
              {project
                ? 'Reports, statements, photos, video and audio. Ordin keeps your originals where they are and reads each one for you.'
                : 'Open a case to see or add its files.'}
            </p>
            {project && (
              <div className="ofl-drop-actions">
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  data-size="lg"
                  disabled={!canAdd}
                  onClick={() => void addFiles('files')}
                >
                  <UploadIcon aria-hidden="true" />
                  Choose files
                </button>
                <button
                  type="button"
                  className="o-btn"
                  data-size="lg"
                  disabled={!canAdd}
                  onClick={() => void addFiles('folder')}
                >
                  <FolderIcon aria-hidden="true" />
                  Choose a production folder
                </button>
              </div>
            )}
            {project && !window.ordinDiscovery && (
              <p className="ordin-sec-empty-hint">
                Adding files is available in the Ordin desktop app.
              </p>
            )}
            {!state.projects.length && (
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                data-size="lg"
                onClick={() => navigate({ section: 'projects' })}
              >
                Create a case
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function filingNotice(filed: number, imported: number, folders: number) {
  const where = `${folders} ${folders === 1 ? 'folder' : 'folders'} named after the production's own folders`;
  return filed === imported
    ? `Filed them into ${where}.`
    : `Filed ${filed} of them into ${where}. The rest are in Uncategorized.`;
}
