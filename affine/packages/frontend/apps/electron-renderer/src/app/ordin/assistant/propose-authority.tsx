import { Button } from '@affine/component/ui/button';
import type { ResearchSource } from '@affine/electron/ordin-research';
import { useState } from 'react';

import {
  type DefenseFinding,
  legalPinpointMatches,
  legalPinpointName,
} from '../sections/defense-record';
import { authorityFromResearch } from './authority-pins';
import type { ProposalContext } from './propose-finding';

export function ProposeAuthority({
  source,
  context,
}: {
  source: ResearchSource;
  context: ProposalContext;
}) {
  const [open, setOpen] = useState(false);
  const [findingId, setFindingId] = useState('');
  const [posture, setPosture] = useState<'supporting' | 'adverse'>(
    source.posture === 'adverse' ? 'adverse' : 'supporting'
  );
  const [submitted, setSubmitted] = useState(false);
  const findings = (context.project.findings ?? []).filter(
    row => !row.privateNote
  );
  if (!source.excerpt?.trim() || source.excerptKind === 'search-snippet')
    return null;
  if (!source.citation?.trim())
    return (
      <p className="ordin-source-info">
        No verified legal citation is saved for this source. Verify the citation
        and attach it from the authority form in My work.
      </p>
    );
  const passage = source.excerpt.slice(0, 6000);
  const matches = legalPinpointMatches(source, passage);
  const located = matches.length === 1 ? matches[0] : undefined;
  const target = findings.find(row => row.id === findingId);
  const alreadyPinned = (row: DefenseFinding) =>
    (row.authorities ?? []).some(
      authority =>
        authority.url === source.url &&
        authority.passage === passage &&
        authority.posture === posture
    );
  if (submitted)
    return (
      <p role="status">
        Authority pinned to My work as a proposed, unreviewed
        attachment.
      </p>
    );
  function pin() {
    const authority = authorityFromResearch(source, posture);
    if (!authority) return;
    setSubmitted(true);
    context.update(previous => {
      const project = previous.projects.find(
        row => row.id === context.project.id
      );
      if (!project) return previous;
      const rows = project.findings ?? [];
      let nextFindings: DefenseFinding[];
      if (target && rows.some(row => row.id === target.id)) {
        if (rows.some(row => row.id === target.id && alreadyPinned(row)))
          return previous;
        nextFindings = rows.map(row =>
          row.id === target.id
            ? { ...row, authorities: [...(row.authorities ?? []), authority] }
            : row
        );
      } else {
        const proposal: DefenseFinding = {
          id: crypto.randomUUID(),
          charge: 'Legal research',
          element: source.title.slice(0, 240),
          observation:
            'Authority pinned from chat research. Counsel review of weight, posture, treatment, and pinpoint is required before use in a filing.',
          correction: '',
          witness: '',
          nextStep: '',
          direction: posture === 'adverse' ? 'undermines' : 'supports',
          status: 'proposed',
          privateNote: false,
          locator: '',
          authorities: [authority],
        };
        nextFindings = [...rows, proposal];
      }
      return {
        ...previous,
        projects: previous.projects.map(row =>
          row.id === project.id
            ? { ...row, updatedAt: Date.now(), findings: nextFindings }
            : row
        ),
      };
    });
  }
  if (!open)
    return (
      <Button variant="plain" onClick={() => setOpen(true)}>
        Pin authority to worksheet
      </Button>
    );
  return (
    <fieldset className="ordin-propose-finding">
      <legend>Pin this authority</legend>
      <p>
        Saves a proposed, unreviewed authority attachment in the defense
        worksheet for the matter and later motion packets. Weight and posture
        are research candidates until counsel verifies them.
      </p>
      {!!findings.length && (
        <label>
          Attach to worksheet issue
          <select
            className="ordin-assistant-input"
            value={findingId}
            onChange={event => setFindingId(event.currentTarget.value)}
          >
            <option value="">New proposed legal-research issue</option>
            {findings.map(row => (
              <option key={row.id} value={row.id}>
                {[row.charge, row.element].filter(Boolean).join(' — ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Role for the defense
        <select
          className="ordin-assistant-input"
          value={posture}
          onChange={event =>
            setPosture(event.currentTarget.value as 'supporting' | 'adverse')
          }
        >
          <option value="supporting">Supporting authority</option>
          <option value="adverse">Adverse authority</option>
        </select>
      </label>
      {located && (
        <p className="ordin-source-info">
          Pinpoint candidate: {legalPinpointName(located)} ·{' '}
          {located.part.replace('_', ' ')}
        </p>
      )}
      {!located && (
        <p className="ordin-source-info">
          No single verified pinpoint; the attachment is saved with its pinpoint
          unverified.
        </p>
      )}
      <div className="ordin-assistant-dialog-footer">
        <Button variant="plain" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button variant="primary" onClick={pin}>
          Pin authority
        </Button>
      </div>
    </fieldset>
  );
}
