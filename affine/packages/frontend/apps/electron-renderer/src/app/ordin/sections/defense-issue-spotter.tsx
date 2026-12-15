import { useEffect, useState } from 'react';

import type { IssueCandidate } from '../assistant/issue-scan';
import {
  type IssueScanResult,
  scanProjectIssues,
} from '../assistant/issue-scan-runner';
import { useDocumentDock } from '../document-dock';
import { EmptyState } from '../ui/kit';
import {
  type LibraryFile,
  type Project,
  type SectionPageProps,
} from '../workspace-state';
import {
  CiteChip,
  RsIcon,
  shortFileName,
  shortLocator,
} from './review-suite-ui';
import { SaveReview } from './save-review';

type ScanState =
  | { phase: 'scanning' }
  | { phase: 'error'; error: string }
  | ({ phase: 'done' } & IssueScanResult);

/**
 * Suggestions: things in the files that defense lawyers usually check. The
 * scan runs on this computer without a model; each suggestion is a lead to
 * read, with the places it comes from one click away.
 */
export function DefenseIssueSpotter({
  project,
  state,
  onCount,
  update,
}: {
  project: Project;
  state: SectionPageProps['state'];
  navigate: SectionPageProps['navigate'];
  update?: SectionPageProps['update'];
  /** Tells the host how many suggestions there are, once the scan is done. */
  onCount?: (count: number | undefined) => void;
}) {
  const dock = useDocumentDock();
  const [scan, setScan] = useState<ScanState>({ phase: 'scanning' });
  const files = state.files.filter(
    (file): file is LibraryFile => file.projectId === project.id
  );
  const revision = JSON.stringify(
    files.map(f => [
      f.id,
      f.updatedAt,
      f.sourceStatus,
      f.recordingProgress?.done,
    ])
  );
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setScan({ phase: 'scanning' });
    scanProjectIssues(
      project.id,
      project.findings ?? [],
      controller.signal,
      project.productions
    )
      .then(result => {
        if (cancelled) return;
        setScan(
          'error' in result
            ? { phase: 'error', error: result.error }
            : { phase: 'done', ...result }
        );
      })
      .catch(() => {
        if (!cancelled)
          setScan({
            phase: 'error',
            error: 'The issue scan could not complete.',
          });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [project.id, project.findings, project.productions, revision]);
  const found = scan.phase === 'done' ? scan.candidates.length : undefined;
  useEffect(() => onCount?.(found), [found, onCount]);
  const openCitation = (
    candidate: IssueCandidate,
    citation: IssueCandidate['citations'][number],
    trigger: HTMLButtonElement
  ) => {
    const file = files.find(
      entry => entry.id === citation.fileId && entry.projectId === project.id
    );
    if (!file || !dock) return;
    dock.openDocument(
      file,
      citation.locator,
      {
        excerpt: citation.excerpt,
        label: candidate.title,
      },
      trigger
    );
  };
  return (
    <section
      aria-label="Automatic defense issue spotter"
      className="ordin-defense-issue-spotter"
    >
      <header className="ordin-rs-head">
        <div className="ordin-rs-head-text">
          <h3>Suggestions from the files</h3>
          <p>Save any lead you want to keep. No model is used for this scan.</p>
        </div>
      </header>
      {scan.phase === 'scanning' && (
        <p role="status" className="ordin-rs-note odf-busy">
          <span className="o-spinner" aria-hidden="true" />
          Looking through the files…
        </p>
      )}
      {scan.phase === 'error' && (
        <p role="alert" className="ordin-rs-alert">
          <RsIcon.Alert />
          <span>{scan.error}</span>
        </p>
      )}
      {scan.phase === 'done' && (
        <>
          <p className="ordin-rs-note" role="status">
            Looked through {scan.scannedFiles}{' '}
            {scan.scannedFiles === 1 ? 'file' : 'files'}.{' '}
            {scan.partialFiles > 0 &&
              (scan.partialFiles === 1
                ? '1 file was only partly read, so something may be missed. '
                : scan.partialFiles +
                  ' files were only partly read, so something may be missed. ')}
            {scan.candidates.length || 'No'}{' '}
            {scan.candidates.length === 1 ? 'suggestion' : 'suggestions'}.
          </p>
          {!scan.candidates.length && (
            <EmptyState icon={<RsIcon.Search />} title="No suggestions">
              <p>
                Nothing stood out in this scan. That does not mean there is
                nothing to find: read the files and add your own findings.
              </p>
            </EmptyState>
          )}
          {!!scan.candidates.length && (
            <ol className="ordin-issue-spotter-list">
              {scan.candidates.map(candidate => (
                <li key={candidate.id}>
                  <article>
                    <div className="ordin-issue-spotter-head">
                      <h4>{candidate.title}</h4>
                      {update && (
                        <SaveReview
                          project={project}
                          update={update}
                          text={candidate.title + ' — ' + candidate.detail}
                          citations={candidate.citations.map(c => ({
                            projectId: project.id,
                            sourceId: c.fileId,
                            sourceName: c.fileName,
                            locator: c.locator,
                            quote: c.excerpt,
                          }))}
                        />
                      )}
                    </div>
                    <p>{candidate.detail}</p>
                    <details>
                      <summary>
                        Where this comes from ({candidate.citations.length})
                      </summary>
                      <ul>
                        {candidate.citations.map((citation, index) => {
                          const file = files.find(
                            entry =>
                              entry.id === citation.fileId &&
                              entry.projectId === project.id &&
                              entry.sourceStatus
                          );
                          return (
                            <li key={index}>
                              <blockquote>{citation.excerpt}</blockquote>
                              {citation.context && (
                                <small>{citation.context}</small>
                              )}
                              <CiteChip
                                name={citation.fileName}
                                locator={citation.locator}
                                label={
                                  shortFileName(citation.fileName) +
                                  ' · ' +
                                  shortLocator(citation.locator)
                                }
                                onOpen={
                                  file && dock
                                    ? trigger =>
                                        openCitation(
                                          candidate,
                                          citation,
                                          trigger
                                        )
                                    : undefined
                                }
                              />
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                    <p className="ordin-rs-fineprint">
                      {candidate.limitations}
                    </p>
                  </article>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
