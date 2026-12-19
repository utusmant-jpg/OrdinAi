import { Button } from '@affine/component/ui/button';
import { useState } from 'react';

import type { DefenseFinding } from '../sections/defense-record';
import { plainLocator } from '../sections/source-label';
import type { CaseCitation, LibraryFile } from '../workspace-state';
import type { DiscrepancyAssessment } from './discrepancies';
import type { ProposalContext } from './propose-finding';

export function ProposeDiscrepancyFinding({
  assessment,
  context,
  openSource,
}: {
  assessment: DiscrepancyAssessment;
  context: ProposalContext;
  openSource: (source: CaseCitation, trigger?: HTMLButtonElement) => void;
}) {
  const [review, setReview] = useState(false);
  const [charge, setCharge] = useState('');
  const [element, setElement] = useState('Timeline or factual discrepancy');
  const [firstObservation, setFirstObservation] = useState(
    assessment.firstClaim
  );
  const [secondObservation, setSecondObservation] = useState(
    assessment.secondClaim
  );
  const [submitted, setSubmitted] = useState(false);
  const first = assessment.first[0];
  const second = assessment.second[0];
  if (!assessment.promotable || !first || !second) return null;
  const belongs = (file: LibraryFile, source: CaseCitation) =>
    file.id === source.sourceId &&
    file.projectId === source.projectId &&
    !!file.sourceStatus;
  if (
    context.project.id !== first.projectId ||
    context.project.id !== second.projectId ||
    !context.files.some(file => belongs(file, first)) ||
    !context.files.some(file => belongs(file, second))
  )
    return null;
  const same = (row: DefenseFinding) =>
    row.fileId === first.sourceId &&
    row.locator === first.locator &&
    row.secondFileId === second.sourceId &&
    row.secondLocator === second.locator &&
    row.charge === charge.trim() &&
    row.element === element.trim() &&
    row.observation === firstObservation.trim() &&
    row.secondObservation === secondObservation.trim();
  if (submitted && context.project.findings?.some(same))
    return <p role="status">Proposed discrepancy finding saved in My work.</p>;
  if (!review)
    return (
      <Button variant="secondary" onClick={() => setReview(true)}>
        Propose discrepancy finding
      </Button>
    );
  function submit() {
    if (
      !charge.trim() ||
      !element.trim() ||
      !firstObservation.trim() ||
      !secondObservation.trim()
    )
      return;
    setSubmitted(true);
    const proposal: DefenseFinding = {
      id: crypto.randomUUID(),
      charge: charge.trim(),
      element: element.trim(),
      observation: firstObservation.trim(),
      secondObservation: secondObservation.trim(),
      correction: '',
      witness: '',
      question: 'What fact or event time does each exhibit establish?',
      nextStep:
        'Counsel review both linked originals before confirming this discrepancy.',
      direction: 'unresolved',
      status: 'proposed',
      privateNote: false,
      fileId: first.sourceId,
      locator: first.locator,
      secondFileId: second.sourceId,
      secondLocator: second.locator,
      comparisonKind: 'cross-exhibit-contradiction',
      sourceState: 'current',
    };
    context.update(previous => {
      const project = previous.projects.find(p => p.id === first.projectId);
      if (
        !project ||
        !previous.files.some(file => belongs(file, first)) ||
        !previous.files.some(file => belongs(file, second)) ||
        project.findings?.some(same)
      )
        return previous;
      return {
        ...previous,
        projects: previous.projects.map(p =>
          p.id === project.id
            ? {
                ...p,
                updatedAt: Date.now(),
                findings: [...(p.findings ?? []), proposal],
              }
            : p
        ),
      };
    });
  }
  return (
    <fieldset className="ordin-propose-finding ordin-propose-discrepancy">
      <legend>Propose a cross-exhibit discrepancy finding</legend>
      <p>
        The citation pair is structurally verified for this packet. It is saved
        only as a proposed finding; counsel must review both originals before
        confirming it.
      </p>
      <div className="ordin-discrepancy-sides">
        <section aria-label="First cited account">
          <h4>First account</h4>
          <p>{firstObservation}</p>
          <Button
            variant="plain"
            type="button"
            onClick={event => openSource(first, event.currentTarget)}
          >
            Open {first.sourceName} at {plainLocator(first.locator)}
          </Button>
        </section>
        <section aria-label="Second cited account">
          <h4>Second account</h4>
          <p>{secondObservation}</p>
          <Button
            variant="plain"
            type="button"
            onClick={event => openSource(second, event.currentTarget)}
          >
            Open {second.sourceName} at {plainLocator(second.locator)}
          </Button>
        </section>
      </div>
      <label>
        Charge
        <input
          className="ordin-assistant-input"
          value={charge}
          onChange={e => setCharge(e.currentTarget.value)}
        />
      </label>
      <label>
        Element or issue
        <input
          className="ordin-assistant-input"
          value={element}
          onChange={e => setElement(e.currentTarget.value)}
        />
      </label>
      <label>
        First proposed account
        <textarea
          rows={3}
          value={firstObservation}
          onChange={e => setFirstObservation(e.currentTarget.value)}
        />
      </label>
      <label>
        Second proposed account
        <textarea
          rows={3}
          value={secondObservation}
          onChange={e => setSecondObservation(e.currentTarget.value)}
        />
      </label>
      <div className="ordin-assistant-dialog-footer">
        <Button variant="plain" onClick={() => setReview(false)}>
          Cancel proposal
        </Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={
            !charge.trim() ||
            !element.trim() ||
            !firstObservation.trim() ||
            !secondObservation.trim()
          }
        >
          Save proposed discrepancy
        </Button>
      </div>
    </fieldset>
  );
}
