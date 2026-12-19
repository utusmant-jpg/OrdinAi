import { Button } from '@affine/component/ui/button';
import { useState } from 'react';

import type { DefenseFinding } from '../sections/defense-record';
import { isUnconfirmedSpeech } from '../speech-lead';
import type {
  AssistantPageProps,
  CaseCitation,
  LibraryFile,
  Project,
} from '../workspace-state';

export type ProposalContext = {
  project: Project;
  files: LibraryFile[];
  update: AssistantPageProps['update'];
};
export function ProposeFinding({
  source,
  context,
}: {
  source: CaseCitation;
  context: ProposalContext;
}) {
  const [review, setReview] = useState(false);
  const [charge, setCharge] = useState('');
  const [element, setElement] = useState('');
  const [observation, setObservation] = useState(source.text);
  const [submitted, setSubmitted] = useState(false);
  const belongs = (file: LibraryFile) =>
    file.id === source.sourceId &&
    file.projectId === source.projectId &&
    !!file.sourceStatus;
  if (context.project.id !== source.projectId || !context.files.some(belongs))
    return null;
  if (isUnconfirmedSpeech(source))
    return (
      <p>
        A machine transcript cannot be proposed as a finding. Listen to the
        original, then record your own observation in My work.
      </p>
    );
  const same = (row: DefenseFinding) =>
    row.fileId === source.sourceId &&
    row.locator === source.locator &&
    row.charge === charge.trim() &&
    row.element === element.trim() &&
    row.observation === observation.trim();
  if (submitted && context.project.findings?.some(same))
    return (
      <p role="status">Proposed finding saved in My work.</p>
    );
  if (!review)
    return (
      <Button variant="secondary" onClick={() => setReview(true)}>
        Propose a finding
      </Button>
    );
  function submit() {
    if (!charge.trim() || !element.trim() || !observation.trim()) return;
    setSubmitted(true);
    const proposal: DefenseFinding = {
      id: crypto.randomUUID(),
      charge: charge.trim(),
      element: element.trim(),
      observation: observation.trim(),
      correction: '',
      witness: '',
      nextStep: '',
      direction: 'unresolved',
      status: 'proposed',
      privateNote: false,
      fileId: source.sourceId,
      locator: source.locator,
    };
    context.update(previous => {
      const project = previous.projects.find(p => p.id === source.projectId);
      if (
        !project ||
        !previous.files.some(belongs) ||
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
    <fieldset className="ordin-propose-finding">
      <legend>Propose a finding</legend>
      <p>
        Review the observation against the quoted passage. Counsel can confirm
        or dispute it in My work.
      </p>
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
        Proposed observation
        <textarea
          rows={3}
          value={observation}
          onChange={e => setObservation(e.currentTarget.value)}
        />
      </label>
      <div className="ordin-assistant-dialog-footer">
        <Button variant="plain" onClick={() => setReview(false)}>
          Cancel proposal
        </Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={!charge.trim() || !element.trim() || !observation.trim()}
        >
          Save proposed finding
        </Button>
      </div>
    </fieldset>
  );
}
