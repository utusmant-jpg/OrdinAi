import { Modal } from '@affine/component/ui/modal';

import type { Thread } from '../workspace-state';
import { caseReviewCoverage } from './case-review';
import { providerName, stopThread, useThreadRequest } from './conversation';

function evidenceModelParts(id: string) {
  if (id.startsWith('gemini:'))
    return { provider: 'Google Gemini', model: id.slice(7) };
  if (id.startsWith('openai:'))
    return { provider: 'OpenAI', model: id.slice(7) };
  return { provider: 'OpenAI', model: id };
}

const count = (n: number, one: string, many = one + 's') =>
  n + ' ' + (n === 1 ? one : many);

/**
 * Asks before anything from the case leaves this computer. It says who
 * receives it and exactly what is sent, with one clear choice to go ahead.
 */
export function SharingDialog({ thread }: { thread: Thread }) {
  const request = useThreadRequest(thread.id);
  const caseSharing =
    request && 'pending' in request ? request.caseSharing : undefined;
  const inspectionModel =
    caseSharing && 'inspection' in caseSharing.destination
      ? evidenceModelParts(caseSharing.destination.inspection.model)
      : undefined;

  if (!caseSharing || 'research' in caseSharing.destination) return null;
  const { coverage, sources, destination } = caseSharing;
  const inspection =
    'inspection' in destination ? destination.inspection : undefined;
  const receiver = inspection
    ? `${inspectionModel?.provider ?? 'OpenAI'} · ${inspectionModel?.model ?? ''}`
    : 'model' in destination
      ? `${providerName(destination.model.provider)} · ${destination.model.model}`
      : '';
  const sourceFiles = new Set(sources.map(source => source.sourceId)).size;
  return (
    <Modal
      open
      width="min(640px, 94vw)"
      onOpenChange={open => {
        if (!open) stopThread(thread.id);
      }}
      title={
        inspection
          ? 'Let Ordin look at this part of the file again?'
          : coverage.caseReview
            ? 'Share case-review excerpts?'
            : sources.length
              ? 'Send these excerpts to get an answer?'
              : 'Send the case draft to get an answer?'
      }
    >
      <div className="ordin-consent">
        <p className="ordin-consent-lede">
          {inspection
            ? 'To check a detail, Ordin needs to send one small part of a file to the service below. Nothing is sent until you choose.'
            : 'To write an answer, Ordin needs to send the text below to the service you connected. Nothing is sent until you choose.'}
        </p>
        <dl className="ordin-consent-facts">
          <div>
            <dt>Sent to</dt>
            <dd>{receiver}</dd>
          </div>
          <div>
            <dt>Ordin looked in</dt>
            <dd data-tnum>
              {count(coverage.searchedFiles, 'file')} ·{' '}
              {coverage.filesWithPassages ?? 0} with text
            </dd>
          </div>
          <div>
            <dt>What is sent</dt>
            <dd data-tnum>
              {inspection
                ? 'One small part of one file'
                : sources.length
                  ? `${count(sources.length, 'excerpt')} and this conversation`
                  : 'This conversation only'}
            </dd>
          </div>
        </dl>
        <div className="ordin-consent-notes">
          {(coverage.matchingFiles !== undefined &&
            coverage.matchingFiles > sourceFiles) ||
          !!coverage.limitedFiles?.length ? (
            <p>
              {coverage.matchingFiles !== undefined &&
                coverage.matchingFiles > sourceFiles &&
                `Ordin found matches in ${count(coverage.matchingFiles, 'file')}, but not all of them are included below. `}
              {!!coverage.limitedFiles?.length &&
                `${count(coverage.limitedFiles.length, 'file')} could not be fully read.`}
            </p>
          ) : null}
          {coverage.caseReview && (
            <p>
              {caseReviewCoverage(coverage.filesWithPassages ?? 0, sourceFiles)}
            </p>
          )}
          {inspection ? (
            <>
              <p>
                Ordin will send only this part of{' '}
                <strong>{inspection.fileName}</strong>:{' '}
                {inspection.mode === 'audio'
                  ? `${inspection.seconds ?? 0} seconds of sound, starting ${inspection.start ?? 0} seconds in`
                  : inspection.mode === 'frame'
                    ? `one picture from the video, ${inspection.start ?? 0} seconds in`
                    : inspection.mode === 'pdf-page'
                      ? `page ${inspection.page ?? 0}`
                      : 'the picture'}
                . It goes to {inspectionModel?.provider} ·{' '}
                {inspectionModel?.model}. What comes back is saved with the
                file and may be used in the answer. Nothing else in the file is
                looked at.
              </p>
              <p>
                The service may charge for this. Check what it reports against
                the original file before you rely on it.
              </p>
            </>
          ) : (
            <>
              {'originalRecheck' in destination &&
                destination.originalRecheck && (
                  <p>
                    To check a detail, Ordin may also look again at short parts
                    of the files in this case: one page, one photo, one video
                    frame, or up to a minute of audio. Those parts are sent to
                    the service that reads your files, and what it finds is
                    saved with the file.
                  </p>
                )}
              {sources.length > 0 && (
                <p>
                  Each excerpt is sent with its file name and where it is in
                  the file.
                </p>
              )}
              {sources.length > 0 && (
                <details className="ordin-assistant-share-passages" open>
                  <summary>Excerpts to send ({sources.length})</summary>
                  <ol>
                    {sources.map((source, index) => (
                      <li key={index}>
                        <strong>
                          {source.sourceName} · {source.locator}
                        </strong>
                        <p>{source.text}</p>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              <details className="ordin-assistant-share-passages">
                <summary>See exactly what is sent</summary>
                <pre className="ordin-assistant-request-preview">
                  {'messages' in destination
                    ? JSON.stringify(destination.messages, null, 2)
                    : ''}
                </pre>
              </details>
            </>
          )}
        </div>
        <div className="ordin-consent-footer">
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            onClick={() => stopThread(thread.id)}
          >
            Cancel
          </button>
          <span className="ordin-consent-spacer" />
          <button
            type="button"
            className="o-btn"
            onClick={caseSharing.keepLocal}
            title="Nothing is sent. Ordin shows the matching text it found on this computer."
          >
            Don’t send, just show matches
          </button>
          <button
            type="button"
            className="o-btn"
            onClick={caseSharing.approveAlways}
            title="Stop asking for this case. You can turn this off on the case home page."
          >
            Always allow for this case
          </button>
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            onClick={caseSharing.approve}
          >
            {inspection
              ? 'Look with ' + (inspectionModel?.provider ?? 'OpenAI')
              : 'Share and answer'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
