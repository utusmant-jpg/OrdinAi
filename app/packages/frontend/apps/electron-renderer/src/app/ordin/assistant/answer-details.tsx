import { isRecordingName } from '@affine/electron/ordin-recordings';
import { neutralizeSystemMessage } from '@affine/electron/ordin-research';
import { WarningIcon } from '@blocksuite/icons/rc';

import { researchNoticeText } from '../research/notice';
import type { Message } from '../workspace-state';
import { omittedPdfPages, type projectSourceCounts } from './case-retrieval';
import { caseReviewCoverage } from './case-review';
import { citedFileCount } from './quote-verification';

// Why a file could not be fully used for an answer, in everyday words.
const limitationLabel = {
  unreadable: 'Ordin could not open what it saved',
  changed: 'The file changed after it was added',
  unavailable: 'The file is missing',
  'no-text': 'No words Ordin could read',
  unexamined: 'Not looked at yet',
  unprepared: 'Not listened to yet',
  partial: 'Partly read',
  processing: 'Still being read',
} as const;

/** "2 recordings not read yet", "1 photo not read yet". */
export function notReadYet(names: string[]) {
  const kind = (name: string) =>
    isRecordingName(name)
      ? 'recording'
      : /\.(?:jpe?g|png|gif|webp|heic|tiff?|bmp)$/i.test(name)
        ? 'photo'
        : 'file';
  const kinds = new Set(names.map(kind));
  const noun = kinds.size === 1 ? [...kinds][0] : 'file';
  return (
    names.length +
    ' ' +
    noun +
    (names.length === 1 ? '' : 's') +
    ' not read yet'
  );
}

const files = (count: number) => count + (count === 1 ? ' file' : ' files');

/**
 * Under an answer: which files Ordin looked in to write it, folded to one
 * quiet line. Anything that limits the answer (recordings not read yet, files
 * still being read) is said on that line so it is never hidden.
 */
export function AnswerDetails({
  message,
  current,
}: {
  message: Message;
  current?: {
    counts: ReturnType<typeof projectSourceCounts>;
    searchable: Map<string, string>;
  };
}) {
  const coverage = message.sourceCoverage;
  const cited = coverage
    ? citedFileCount(message.text, message.sources ?? [])
    : 0;
  const trace = message.researchTrace?.map(step =>
    step.step === 'synthesis'
      ? { ...step, detail: researchNoticeText(step.detail) }
      : step
  );
  const notice = researchNoticeText(message.researchNotice);
  if (
    !coverage &&
    !notice &&
    !trace?.length &&
    !message.researchSupport?.length
  )
    return null;
  const limits = (coverage?.limitedFiles ?? []).filter(
    file => file.limitation !== 'partial'
  );
  // Say plainly when recordings or photos were left out because they have
  // not been read yet, and when files are still being read.
  const unread = limits.filter(
    file => file.limitation === 'unexamined' || file.limitation === 'unprepared'
  );
  const reading = limits.filter(file => file.limitation === 'processing');
  const significantLimits = limits.length - unread.length - reading.length;
  const extraMatches =
    coverage?.matchingFiles !== undefined &&
    coverage.matchingFiles > coverage.representedFiles;
  // Indexing PDFs can also appear in limitedFiles. Completed and stopped
  // PDFs can have gaps, so keep their page details without counting them.
  const readingIds = new Set(reading.map(file => file.id));
  for (const pdf of coverage?.pdfs ?? []) {
    if (pdf.coverage.state === 'indexing') readingIds.add(pdf.fileId);
  }
  const stillReading = readingIds.size;
  const alerts = [
    unread.length ? notReadYet(unread.map(file => file.name)) : '',
    stillReading
      ? stillReading +
        (stillReading === 1
          ? ' file is still being read'
          : ' files are still being read')
      : '',
    significantLimits
      ? significantLimits +
        (significantLimits === 1
          ? ' file has limited text'
          : ' files have limited text')
      : '',
  ].filter(Boolean);
  // Older replies used "partial" for a reading note even when every page
  // was indexed. Show current preparation separately from the saved search
  // statistics. Preserve explicit gaps recorded at the time of the answer.
  const saved = coverage?.project;
  const refreshed =
    current && saved?.partial && current.counts.imported === saved.imported
      ? current
      : undefined;
  const project = refreshed?.counts ?? saved;
  const details = coverage?.limitedFiles?.filter(
    file =>
      file.limitation !== 'partial' ||
      refreshed?.searchable.get(file.id) !== file.name ||
      coverage?.pdfs?.some(pdf => pdf.fileId === file.id) ||
      file.notes?.length
  );

  return (
    <>
      {coverage?.caseReview && (
        <p className="ordin-answer-limit">
          <WarningIcon aria-hidden="true" />
          <span>
            {caseReviewCoverage(
              coverage.filesWithPassages ?? 0,
              coverage.representedFiles
            )}
          </span>
        </p>
      )}
      <details className="ordin-answer-details">
        <summary>
          <span className="ordin-answer-details-label">
            {message.agentResearch ? 'Research details' : 'What Ordin looked at'}
          </span>
          {coverage && (
            <span className="ordin-answer-details-stat" data-tnum>
              {files(coverage.searchedFiles)} searched, {cited} cited
            </span>
          )}
          {!!trace?.length &&
            (message.agentResearch ? (
              <span className="ordin-answer-details-stat">
                {message.researchSources?.length ?? 0}{' '}
                {message.researchSources?.length === 1 ? 'source' : 'sources'}
              </span>
            ) : (
              <span className="o-pill">Research steps</span>
            ))}
          {alerts.map(alert => (
            <span key={alert} className="ordin-answer-details-note">
              <WarningIcon aria-hidden="true" />
              {alert}
            </span>
          ))}
        </summary>
        <div className="ordin-answer-details-body">
          {coverage && (
            <dl className="ordin-coverage-stats" data-tnum>
              <div>
                <dt>{coverage.wholeCase ? 'Case files checked' : 'Searched'}</dt>
                <dd>{coverage.searchedFiles}</dd>
              </div>
              <div>
                <dt>Files with text Ordin could read</dt>
                <dd>{coverage.filesWithPassages ?? 0}</dd>
              </div>
              <div>
                <dt>Used for this answer</dt>
                <dd>
                  {message.sources?.length ?? 0}{' '}
                  {message.sources?.length === 1 ? 'excerpt' : 'excerpts'} from{' '}
                  {files(coverage.representedFiles)}
                </dd>
              </div>
              {extraMatches && (
                <div>
                  <dt>Other files that may be relevant</dt>
                  <dd>
                    {coverage.matchingFiles} · ask again to include them
                  </dd>
                </div>
              )}
            </dl>
          )}
          {project && (
            <p className="ordin-coverage-project" data-tnum>
              <span>{refreshed ? 'Files now' : 'At answer time'}</span>
              <span className="o-pill">{project.imported} in the case</span>
              {project.searchable > 0 && (
                <span className="o-pill" data-tone="success">
                  {project.searchable} read
                </span>
              )}
              {project.partial > 0 && (
                <span
                  className="o-pill"
                  data-tone="warning"
                  title="Some pages or parts could not be read, such as scans without readable text"
                >
                  {project.partial} partly read
                </span>
              )}
              {project.notSearchable > 0 && (
                <span className="o-pill" data-tone="danger">
                  {project.notSearchable} not read
                </span>
              )}
            </p>
          )}
          {!!details?.length && (
            <section className="ordin-coverage-list">
              <h4>Files Ordin could not fully read</h4>
              <ul>
                {details.map(file => (
                  <li key={file.id}>
                    <span className="ordin-coverage-file" title={file.name}>
                      {file.name}
                    </span>
                    <span
                      className="o-pill"
                      data-tone={
                        file.limitation === 'partial' ||
                        file.limitation === 'processing'
                          ? 'warning'
                          : 'danger'
                      }
                    >
                      {limitationLabel[file.limitation]}
                    </span>
                    {!!file.notes?.length && (
                      <span className="ordin-coverage-note">
                        {file.notes.join(' · ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!coverage?.pdfs?.length && (
            <section className="ordin-coverage-list">
              <h4>PDF page coverage</h4>
              <ul>
                {coverage.pdfs.map(({ fileId, name, coverage: pdf }) => {
                  const omitted = omittedPdfPages(pdf);
                  return (
                    <li key={fileId}>
                      <span className="ordin-coverage-file" title={name}>
                        {name}
                      </span>
                      <span className="o-pill" data-tnum>
                        {pdf.searchable}
                        {pdf.pages === null ? '' : ' of ' + pdf.pages} pages
                        read
                      </span>
                      {(pdf.pages === null || omitted.length > 0) && (
                        <span className="ordin-coverage-note" data-tnum>
                          {pdf.pages === null && 'Total pages unknown. '}
                          {omitted.length > 0 &&
                            'Missing pages ' +
                              omitted
                                .map(([first, last]) =>
                                  first === last ? first : first + '–' + last
                                )
                                .join(', ')}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {!!message.researchSupport?.length && (
            <section
              className="ordin-coverage-list"
              aria-label="Supporting passages"
            >
              <h4>Supporting passages</h4>
              {message.researchSupport.map((claim, i) => (
                <details key={i} className="ordin-research-support">
                  <summary>
                    {claim.text} [{claim.ref}]
                  </summary>
                  <blockquote>{claim.quote}</blockquote>
                  <span className="ordin-coverage-note">
                    {message.researchSources?.[claim.ref - 1]?.title}
                  </span>
                </details>
              ))}
            </section>
          )}
          {!!trace?.length && (
            <section
              className="ordin-coverage-list"
              aria-label="Research trace"
              data-testid="research-trace"
            >
              <h4>Research steps</h4>
              <ol className="ordin-research-trace">
                {trace.map((step, index) => (
                  <li key={index} data-status={step.status}>
                    <span className="ordin-research-trace-label">
                      {step.label}
                    </span>
                    <span
                      className="o-pill"
                      data-tone={
                        step.status === 'done'
                          ? 'success'
                          : step.status === 'failed'
                            ? 'danger'
                            : undefined
                      }
                    >
                      {step.status === 'done'
                        ? step.results !== undefined
                          ? step.results +
                            (step.results === 1 ? ' result' : ' results')
                          : 'done'
                        : step.status}
                    </span>
                    {step.detail && (
                      <span className="ordin-coverage-note">{step.detail}</span>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}
          {notice && (
            <p className="ordin-coverage-note">
              {neutralizeSystemMessage(notice)}
            </p>
          )}
        </div>
      </details>
    </>
  );
}
