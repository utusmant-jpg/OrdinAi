import { Button } from '@affine/component/ui/button';
import { Modal } from '@affine/component/ui/modal';
import { InformationIcon, LockIcon, WarningIcon } from '@blocksuite/icons/rc';
import { useEffect, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type { DefenseFinding } from '../sections/defense-record';
import { plainLocator } from '../sections/source-label';
import type { LibraryFile } from '../workspace-state';
import type { IssueCandidate } from './issue-scan';
import { type IssueScanResult, scanProjectIssues } from './issue-scan-runner';

type ScanResult = IssueScanResult;

// Scan results are kept per project only so a reopened dialog can show the
// previous leads instantly — opening a citation's exhibit closes this dialog,
// and without them the review position is lost. The scan is cheap (local text
// reads) and always reruns on open: the cache is a starting render, never the
// source of truth, so reindexed pages, added or disconnected discovery, and
// changed findings are always reflected once the fresh scan lands.
const resultCache = new Map<string, ScanResult>();

// Evidence-grounded issue scan dialog. The scan is deterministic — no model
// is involved — and every candidate is a lead with record citations, not a
// legal conclusion. Nothing leaves the device from this dialog.
export function IssueScanDialog({
  projectId,
  projectName,
  findings,
  files,
  close,
}: {
  projectId: string;
  projectName: string;
  findings: DefenseFinding[];
  files: LibraryFile[];
  close: () => void;
}) {
  const dock = useDocumentDock();
  const [state, setState] = useState<
    | { phase: 'scanning' }
    | { phase: 'error'; error: string }
    | {
        phase: 'done';
        candidates: IssueCandidate[];
        inventoryFiles: number;
        scannedFiles: number;
        scannedPassages: number;
        partialFiles: number;
      }
  >(() => {
    const cached = resultCache.get(projectId);
    return cached
      ? { phase: 'done' as const, ...cached }
      : { phase: 'scanning' as const };
  });
  useEffect(() => {
    let cancelled = false;
    const finish = (
      result:
        | { error: string }
        | {
            candidates: IssueCandidate[];
            inventoryFiles: number;
            scannedFiles: number;
            scannedPassages: number;
            partialFiles: number;
          }
    ) => {
      if (cancelled) return;
      setState(
        'error' in result
          ? { phase: 'error', error: result.error }
          : { phase: 'done', ...result }
      );
    };
    void (async () => {
      if (cancelled) return;
      const result = await scanProjectIssues(projectId, findings);
      if (!('error' in result)) resultCache.set(projectId, result);
      finish(result);
    })().catch(() => finish({ error: 'The scan could not complete.' }));
    return () => {
      cancelled = true;
    };
  }, [projectId, findings]);
  return (
    <Modal
      open
      onOpenChange={open => !open && close()}
      title={'Issues to look into: ' + projectName}
      width={640}
      contentOptions={{
        className: 'ordin-issue-scan',
        style: { overflowY: 'auto' },
      }}
    >
      <p className="ordin-issue-scan-intro">
        <LockIcon aria-hidden="true" />
        <span>
          Check evidence gaps, conflicting accounts and possible defense leads.
          Open each source to verify the wording and context. No model is used
          for this scan.
        </span>
      </p>
      {state.phase === 'scanning' && (
        <p role="status" className="ordin-issue-scan-progress">
          <span className="o-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          Scanning discovery…
        </p>
      )}
      {state.phase === 'error' && (
        <p role="alert" className="ordin-issue-scan-error">
          <WarningIcon aria-hidden="true" />
          {state.error}
        </p>
      )}
      {state.phase === 'done' && (
        <>
          <dl className="ordin-issue-scan-stats" aria-hidden="true">
            <div>
              <dt>Leads</dt>
              <dd data-tnum>{state.candidates.length}</dd>
            </div>
            <div>
              <dt>Files scanned</dt>
              <dd data-tnum>
                {state.scannedFiles}
                <small> of {state.inventoryFiles}</small>
              </dd>
            </div>
            <div>
              <dt>Passages</dt>
              <dd data-tnum>{state.scannedPassages}</dd>
            </div>
            {state.partialFiles > 0 && (
              <div data-tone="warning">
                <dt>Partial coverage</dt>
                <dd data-tnum>{state.partialFiles}</dd>
              </div>
            )}
          </dl>
          <p role="status" className="ordin-issue-scan-summary">
            Scanned {state.scannedFiles} files, {state.scannedPassages}{' '}
            passages. Inventory: {state.inventoryFiles} linked files, including{' '}
            {state.inventoryFiles - state.scannedFiles} without eligible text.{' '}
            {state.partialFiles} scanned files had partial coverage.{' '}
            {state.candidates.length || 'No'} candidate issue
            {state.candidates.length === 1 ? '' : 's'}.
          </p>
          <details className="ordin-issue-scan-limits">
            <summary>
              <InformationIcon aria-hidden="true" />A no-match does not show
              there is no issue or missing evidence.
            </summary>
            <p>
              Ordin checks saved passages, including machine readings that need
              confirmation against originals. Large indexed text files use a
              sample. Some material may still be processing.
            </p>
          </details>
          {state.candidates.length > 0 && (
            <ul className="ordin-issue-scan-list">
              {state.candidates.map(candidate => (
                <li key={candidate.id}>
                  <div className="ordin-issue-scan-head">
                    <h3>{candidate.title}</h3>
                    <span className="o-pill" data-tone="warning">
                      Review lead
                    </span>
                  </div>
                  <p>{candidate.detail}</p>
                  <details>
                    <summary>
                      Record citations ({candidate.citations.length})
                    </summary>
                    <ul>
                      {candidate.citations.map((citation, index) => {
                        const file = dock
                          ? files.find(
                              entry =>
                                entry.id === citation.fileId &&
                                entry.projectId === projectId
                            )
                          : undefined;
                        return (
                          <li key={index}>
                            {file ? (
                              <button
                                type="button"
                                className="ordin-issue-scan-cite"
                                aria-label={
                                  'Open ' +
                                  citation.fileName +
                                  ' at ' +
                                  citation.locator
                                }
                                title={
                                  citation.fileName +
                                  ' · ' +
                                  plainLocator(citation.locator)
                                }
                                onClick={event => {
                                  close();
                                  dock?.openDocument(
                                    file,
                                    citation.locator,
                                    {
                                      excerpt: citation.excerpt,
                                      label: 'Issue scan citation',
                                    },
                                    event.currentTarget
                                  );
                                }}
                              >
                                <strong>{citation.fileName}</strong> —{' '}
                                {plainLocator(citation.locator)}
                              </button>
                            ) : (
                              <span className="ordin-issue-scan-cite">
                                <strong>{citation.fileName}</strong> —{' '}
                                {plainLocator(citation.locator)}
                              </span>
                            )}
                            {citation.context && (
                              <small>{citation.context}</small>
                            )}
                            <blockquote>{citation.excerpt}</blockquote>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                  <p className="ordin-issue-scan-limitations">
                    {candidate.limitations}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="ordin-assistant-dialog-footer">
        <Button type="button" variant="plain" onClick={close}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
