import './client-team.css';

import { Button } from '@affine/component/ui/button';
import type {
  RedactedPdfDerivative,
  RedactedPdfReference,
} from '@affine/electron/ordin-discovery';
import { type FormEvent, useCallback, useEffect, useState } from 'react';

import type {
  AssignmentHandoffApproval,
  ClientSummary,
  PleaOffer,
  Project,
  SectionPageProps,
  TeamAssignment,
  WorkspaceState,
} from '../workspace-state';
import { dateLabel, PageHeader } from './common';
import {
  DatePill,
  FileGlyph,
  InfoTip,
  RsIcon,
  SectionHead,
  StatusPill,
} from './review-suite-ui';

const instructionNames = {
  undecided: 'Undecided',
  accept: 'Accept',
  reject: 'Reject',
  counter: 'Counter',
  questions: 'Questions for counsel',
} as const;
const assignmentStatuses = {
  assigned: 'Assigned',
  'in-progress': 'In progress',
  complete: 'Complete',
} as const;

type Props = Pick<SectionPageProps, 'state' | 'update' | 'navigate'> & {
  project: Project;
};

function changeProject(
  update: Props['update'],
  projectId: string,
  change: (project: Project) => Project
) {
  update(state => ({
    ...state,
    projects: state.projects.map(project =>
      project.id === projectId ? change(project) : project
    ),
  }));
}

function field(form: FormData, name: string) {
  return String(form.get(name) || '').trim();
}

function offerTerms(offer: PleaOffer) {
  return [
    ['Charges', offer.charges],
    ['Custody', offer.custody],
    ['Supervision', offer.supervision],
    ['Financial terms', offer.financial],
    ['Other conditions', offer.conditions],
    ['Expires', offer.expiresAt || 'No expiry recorded'],
    ['Counsel-confirmed assumptions', offer.assumptions],
  ] as const;
}

function summaryVisibleToRecipient(summary?: ClientSummary) {
  if (!summary || summary.status === 'draft') return undefined;
  const approval = summary.approvalHistory?.at(-1);
  return approval && approval.body !== summary.body ? undefined : summary;
}
function offerRevision(offer: PleaOffer) {
  return offer.revision ?? 1;
}
function currentClientInstruction(offer: PleaOffer) {
  const revision = offerRevision(offer);
  if (offer.decisionRevision === revision)
    return offer.clientInstruction ?? 'undecided';
  return offer.decisionRevision === undefined && revision === 1
    ? (offer.clientInstruction ?? 'undecided')
    : 'undecided';
}
function decisionHistoryWithLegacy(offer: PleaOffer) {
  const history = [...(offer.decisionHistory ?? [])];
  const revision = offerRevision(offer);
  if (
    offer.clientInstruction &&
    offer.clientInstruction !== 'undecided' &&
    !history.some(
      decision =>
        decision.offerRevision === revision &&
        decision.instruction === offer.clientInstruction
    )
  )
    history.push({
      instruction: offer.clientInstruction,
      offerRevision: revision,
      recordedAt: offer.updatedAt || offer.createdAt,
    });
  return history;
}
type PacketScopeFile = {
  id: string;
  name: string;
  sha256?: string;
  productionPath?: string;
  replacesFileId?: string;
  redactedPdf?: RedactedPdfReference;
};
function derivativeScopeId(id: string) {
  return 'redacted-pdf:' + id;
}
function redactedPdfReference(
  derivative: RedactedPdfDerivative
): RedactedPdfReference {
  return {
    id: derivative.id,
    sourceFileId: derivative.sourceFileId,
    fileName: derivative.fileName,
    sha256: derivative.sha256,
    bytes: derivative.bytes,
    originalSha256: derivative.originalSha256,
    includedPages: derivative.includedPages,
  };
}
function recipientPreview(
  assignment: TeamAssignment,
  state: WorkspaceState,
  project: Project,
  derivatives: RedactedPdfDerivative[]
) {
  const files: PacketScopeFile[] = assignment.fileIds.flatMap(id => {
    if (id.startsWith('redacted-pdf:')) {
      const derivative = derivatives.find(
        item => derivativeScopeId(item.id) === id
      );
      if (!derivative) return [];
      const scoped: PacketScopeFile = {
        id,
        name: derivative.fileName,
        sha256: derivative.sha256,
        redactedPdf: redactedPdfReference(derivative),
      };
      return [scoped];
    }
    const file = state.files.find(
      item => item.projectId === project.id && item.id === id
    );
    if (!file) return [];
    const scoped: PacketScopeFile = {
      id: file.id,
      name: file.name,
      ...(file.sha256 ? { sha256: file.sha256 } : {}),
      ...(file.productionPath ? { productionPath: file.productionPath } : {}),
      ...(file.replacesFileId ? { replacesFileId: file.replacesFileId } : {}),
    };
    return [scoped];
  });
  const summary = summaryVisibleToRecipient(
    (project.clientSummaries ?? []).find(
      item => item.id === assignment.summaryId
    )
  );
  return {
    files,
    summary,
    summaryUnavailable: !!assignment.summaryId && !summary,
    missingFileIds: assignment.fileIds.filter(
      id => !files.some(file => file.id === id)
    ),
  };
}
function assignmentScope(
  assignment: TeamAssignment,
  state: WorkspaceState,
  project: Project,
  derivatives: RedactedPdfDerivative[]
) {
  const preview = recipientPreview(assignment, state, project, derivatives);
  return {
    assignee: assignment.assignee,
    role: assignment.role,
    task: assignment.task,
    files: preview.files.map(file => ({
      id: file.id,
      name: file.name,
      ...(file.sha256 ? { sha256: file.sha256 } : {}),
      ...(file.redactedPdf ? { redactedPdf: file.redactedPdf } : {}),
    })),
    ...(preview.summary
      ? {
          summary: {
            id: preview.summary.id,
            title: preview.summary.title,
            body: preview.summary.body,
          },
        }
      : {}),
  };
}
function scopeKey(scope: ReturnType<typeof assignmentScope>) {
  return JSON.stringify(scope);
}
function currentHandoffApproval(
  assignment: TeamAssignment,
  key: string
): AssignmentHandoffApproval | undefined {
  return [...(assignment.handoffApprovals ?? [])]
    .reverse()
    .find(approval => approval.scopeKey === key);
}
function currentTimestamp() {
  return Date.now();
}
function fileScopeLabel(file: WorkspaceState['files'][number]) {
  return (
    file.name +
    (file.productionPath && file.productionPath !== file.name
      ? ' · ' + file.productionPath
      : '') +
    (file.sha256 ? ' · SHA-256 ' + file.sha256.slice(0, 12) : '') +
    (file.replacesFileId ? ' · replacement exhibit' : '')
  );
}
function derivativeScopeLabel(
  derivative: RedactedPdfDerivative,
  files: WorkspaceState['files']
) {
  const source = files.find(file => file.id === derivative.sourceFileId);
  return (
    derivative.fileName +
    ' · reviewed redacted PDF derivative' +
    (source ? ' from ' + source.name : '') +
    ' · pages ' +
    derivative.includedPages.join(', ') +
    ' · SHA-256 ' +
    derivative.sha256.slice(0, 12)
  );
}

export function ClientTeam({ project, state, update, navigate }: Props) {
  const [notice, setNotice] = useState('');
  const [derivativeNotice, setDerivativeNotice] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [derivatives, setDerivatives] = useState<RedactedPdfDerivative[]>([]);
  const files = state.files.filter(item => item.projectId === project.id);
  const loadDerivatives = useCallback(async () => {
    const api = window.ordinDiscovery?.listRedactedPdfs;
    if (!api) return;
    const result = await api(project.id).catch(() => undefined);
    if (!result?.ok) {
      setDerivativeNotice(
        result?.error ||
          'Saved redacted PDF derivatives could not be read; they are not selectable for a handoff.'
      );
      return;
    }
    setDerivativeNotice('');
    setDerivatives(result.value);
  }, [project.id]);
  useEffect(() => {
    void loadDerivatives().catch(() =>
      setDerivativeNotice(
        'Saved redacted PDF derivatives could not be read; they are not selectable for a handoff.'
      )
    );
  }, [loadDerivatives]);
  const offers = project.pleaOffers ?? [];
  const summaries = project.clientSummaries ?? [];
  const assignments = project.teamAssignments ?? [];
  const deadlines = [
    ...offers
      .filter(offer => offer.expiresAt)
      .map(offer => ({
        date: offer.expiresAt || '',
        label: 'Offer expires: ' + offer.title,
      })),
    ...assignments
      .filter(assignment => assignment.dueDate)
      .map(assignment => ({
        date: assignment.dueDate || '',
        label: assignment.assignee + ': ' + assignment.task,
      })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  function saveProject(change: (project: Project) => Project) {
    changeProject(update, project.id, change);
  }

  function addOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = field(form, 'title');
    const assumptions = field(form, 'assumptions');
    if (!title || !assumptions) {
      setNotice('Enter the offer name and counsel’s comparison assumptions.');
      return;
    }
    const now = Date.now();
    const offer: PleaOffer = {
      id: crypto.randomUUID(),
      title,
      charges: field(form, 'charges'),
      custody: field(form, 'custody'),
      supervision: field(form, 'supervision'),
      financial: field(form, 'financial'),
      conditions: field(form, 'conditions'),
      expiresAt: field(form, 'expiresAt') || undefined,
      assumptions,
      clientInstruction: 'undecided',
      revision: 1,
      decisionRevision: 1,
      decisionHistory: [],
      createdAt: now,
      updatedAt: now,
    };
    saveProject(item => ({
      ...item,
      pleaOffers: [...(item.pleaOffers ?? []), offer],
      updatedAt: now,
    }));
    event.currentTarget.reset();
    setNotice(
      'Offer recorded. Confirm its assumptions before relying on the comparison.'
    );
  }

  function patchOffer(id: string, patch: Partial<PleaOffer>) {
    saveProject(item => ({
      ...item,
      pleaOffers: (item.pleaOffers ?? []).map(offer =>
        offer.id === id ? { ...offer, ...patch, updatedAt: Date.now() } : offer
      ),
      updatedAt: Date.now(),
    }));
  }

  function reviseOffer(event: FormEvent<HTMLFormElement>, offer: PleaOffer) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    patchOffer(offer.id, {
      title: field(form, 'title') || offer.title,
      charges: field(form, 'charges'),
      custody: field(form, 'custody'),
      supervision: field(form, 'supervision'),
      financial: field(form, 'financial'),
      conditions: field(form, 'conditions'),
      expiresAt: field(form, 'expiresAt') || undefined,
      assumptions: field(form, 'assumptions'),
      revision: offerRevision(offer) + 1,
      assumptionsConfirmedAt: undefined,
      clientInstruction: 'undecided',
      decisionRevision: undefined,
      decisionHistory: decisionHistoryWithLegacy(offer),
    });
    setNotice(
      'Offer revision ' +
        (offerRevision(offer) + 1) +
        ' recorded. The prior client instruction is preserved as history but does not apply to the revised terms.'
    );
  }

  function recordInstruction(offer: PleaOffer, instruction: string) {
    const revision = offerRevision(offer);
    const now = Date.now();
    patchOffer(offer.id, {
      clientInstruction: instruction as PleaOffer['clientInstruction'],
      decisionRevision: revision,
      decisionBy: undefined,
      decisionAt: undefined,
      decisionNote: undefined,
      decisionHistory: [
        ...decisionHistoryWithLegacy(offer),
        {
          instruction: instruction as NonNullable<
            PleaOffer['clientInstruction']
          >,
          offerRevision: revision,
          recordedAt: now,
        },
      ],
    });
  }

  function addSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = field(form, 'summaryTitle');
    const body = field(form, 'summaryBody');
    if (!title || !body) {
      setNotice('Enter the client summary title and plain-language text.');
      return;
    }
    const now = Date.now();
    const summary: ClientSummary = {
      id: crypto.randomUUID(),
      title,
      body,
      interpreterFriendly: form.has('interpreterFriendly'),
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    saveProject(item => ({
      ...item,
      clientSummaries: [...(item.clientSummaries ?? []), summary],
      updatedAt: now,
    }));
    event.currentTarget.reset();
    setNotice(
      'Draft client summary saved; attorney review is required before handoff.'
    );
  }

  function patchSummary(id: string, patch: Partial<ClientSummary>) {
    saveProject(item => ({
      ...item,
      clientSummaries: (item.clientSummaries ?? []).map(summary =>
        summary.id === id
          ? { ...summary, ...patch, updatedAt: Date.now() }
          : summary
      ),
      updatedAt: Date.now(),
    }));
  }

  function editSummaryBody(summary: ClientSummary, body: string) {
    const preserveLegacyApproval =
      body !== summary.body &&
      summary.status !== 'draft' &&
      !summary.approvalHistory?.length &&
      summary.reviewedBy &&
      summary.approvedAt;
    patchSummary(summary.id, {
      body,
      ...(preserveLegacyApproval
        ? {
            approvalHistory: [
              {
                id: crypto.randomUUID(),
                body: summary.body,
                reviewedBy: summary.reviewedBy as string,
                approvedAt: summary.approvedAt as number,
                ...(summary.sharedAt ? { sharedAt: summary.sharedAt } : {}),
              },
            ],
          }
        : {}),
      ...(body !== summary.body && summary.status !== 'draft'
        ? {
            status: 'draft' as const,
            reviewedBy: undefined,
            approvedAt: undefined,
            sharedAt: undefined,
          }
        : {}),
    });
  }

  function approveSummary(summary: ClientSummary) {
    const attorney = reviewer.trim();
    if (!attorney) return;
    const now = Date.now();
    patchSummary(summary.id, {
      status: 'approved',
      reviewedBy: attorney,
      approvedAt: now,
      sharedAt: undefined,
      approvalHistory: [
        ...(summary.approvalHistory ?? []),
        {
          id: crypto.randomUUID(),
          body: summary.body,
          reviewedBy: attorney,
          approvedAt: now,
        },
      ],
    });
    setNotice(
      'Summary approved exactly as reviewed. Editing the wording will require a new approval.'
    );
  }

  function recordSummaryHandoff(summary: ClientSummary) {
    const now = Date.now();
    const approval = summary.approvalHistory?.at(-1);
    patchSummary(summary.id, {
      status: 'shared-local',
      sharedAt: now,
      approvalHistory: approval
        ? (summary.approvalHistory ?? []).map(item =>
            item.id === approval.id ? { ...item, sharedAt: now } : item
          )
        : summary.approvalHistory,
    });
    setNotice(
      'Handoff recorded against the exact approved summary text. No external sharing occurred.'
    );
  }

  function addAssignment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const assignee = field(form, 'assignee');
    const task = field(form, 'task');
    const role = field(form, 'role') as TeamAssignment['role'];
    const fileIds = form.getAll('files').map(String);
    if (!assignee || !task) {
      setNotice('Enter the team member and assignment.');
      return;
    }
    if (role === 'expert' && !fileIds.length) {
      setNotice('Select the specific exhibits the expert may review.');
      return;
    }
    const now = Date.now();
    const assignment: TeamAssignment = {
      id: crypto.randomUUID(),
      assignee,
      role,
      task,
      dueDate: field(form, 'dueDate') || undefined,
      fileIds,
      summaryId: field(form, 'summaryId') || undefined,
      status: 'assigned',
      revision: 1,
      handoffApprovals: [],
      createdAt: now,
      updatedAt: now,
    };
    saveProject(item => ({
      ...item,
      teamAssignments: [...(item.teamAssignments ?? []), assignment],
      updatedAt: now,
    }));
    event.currentTarget.reset();
    setNotice('Assignment recorded with only the selected exhibits in scope.');
  }

  function patchAssignment(id: string, patch: Partial<TeamAssignment>) {
    saveProject(item => ({
      ...item,
      teamAssignments: (item.teamAssignments ?? []).map(assignment =>
        assignment.id === id
          ? { ...assignment, ...patch, updatedAt: Date.now() }
          : assignment
      ),
      updatedAt: Date.now(),
    }));
  }

  function updateAssignmentScope(
    event: FormEvent<HTMLFormElement>,
    assignment: TeamAssignment
  ) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const assignee = field(form, 'assignee');
    const task = field(form, 'task');
    const fileIds = form.getAll('files').map(String);
    if (!assignee || !task) {
      setNotice('Enter the team member and assignment.');
      return;
    }
    if (assignment.role === 'expert' && !fileIds.length) {
      setNotice('Select the specific exhibits the expert may review.');
      return;
    }
    patchAssignment(assignment.id, {
      assignee,
      task,
      fileIds,
      summaryId: field(form, 'summaryId') || undefined,
      revision: (assignment.revision ?? 1) + 1,
    });
    setNotice(
      'Assignment scope updated. Prior handoff approvals are preserved but stale; review and approve the new exact scope before export.'
    );
  }

  function approveHandoff(assignment: TeamAssignment) {
    const attorney = reviewer.trim();
    if (!attorney) {
      setNotice('Enter the reviewing attorney before approving a handoff.');
      return;
    }
    const preview = recipientPreview(assignment, state, project, derivatives);
    if (preview.summaryUnavailable) {
      setNotice(
        'The selected client summary is not currently approved. Re-approve its exact revised wording before approving this handoff.'
      );
      return;
    }
    if (preview.missingFileIds.length) {
      setNotice(
        'A selected exhibit is no longer available in this matter. Update the assignment scope instead of silently omitting it.'
      );
      return;
    }
    if (preview.files.some(file => !file.sha256)) {
      setNotice(
        'Every selected exhibit needs a recorded SHA-256 digest before the exact handoff scope can be approved.'
      );
      return;
    }
    const scope = assignmentScope(assignment, state, project, derivatives);
    const now = Date.now();
    const approval: AssignmentHandoffApproval = {
      id: crypto.randomUUID(),
      scopeKey: scopeKey(scope),
      assignee: scope.assignee,
      role: scope.role,
      task: scope.task,
      files: scope.files.map(file => ({
        ...file,
        sha256: file.sha256 as string,
      })),
      ...(scope.summary ? { summary: scope.summary } : {}),
      reviewedBy: attorney,
      approvedAt: now,
    };
    patchAssignment(assignment.id, {
      handoffApprovals: [...(assignment.handoffApprovals ?? []), approval],
    });
    setNotice(
      'Exact handoff scope approved. Any changed exhibit, summary wording or assignment scope requires a new approval.'
    );
  }

  async function exportPacket(
    assignment: TeamAssignment,
    approval: AssignmentHandoffApproval
  ) {
    const result = await window.ordinDiscovery?.exportTeamPacket?.({
      projectId: project.id,
      assignee: approval.assignee,
      role: approval.role,
      task: approval.task,
      exhibits: approval.files,
      ...(approval.summary ? { summary: approval.summary } : {}),
    });
    if (!result?.ok) {
      setNotice(result?.error || 'Could not create the team packet.');
      return;
    }
    if (result.value) {
      const exportedAt = currentTimestamp();
      patchAssignment(assignment.id, {
        handoffApprovals: (assignment.handoffApprovals ?? []).map(item =>
          item.id === approval.id ? { ...item, exportedAt } : item
        ),
      });
    }
    setNotice(
      result.value
        ? 'Team packet created at ' +
            result.value +
            ' from the approved snapshot. Its manifest labels each approved copy separately: original selections are whole original exhibit copies, while explicit redacted selections are the exact reviewed redacted PDF derivatives. It was not sent and has no revocation or identity enforcement.'
        : 'Team packet export canceled.'
    );
  }

  const comparisonReady = offers.filter(offer => offer.assumptionsConfirmedAt);
  const decided = offers.filter(
    offer => currentClientInstruction(offer) !== 'undecided'
  ).length;
  const approvedSummaries = summaries.filter(
    summary => summary.status !== 'draft'
  ).length;
  const activeAssignments = assignments.filter(
    assignment => assignment.status !== 'complete'
  ).length;
  return (
    <div className="ordin-client-team ordin-rs" data-page>
      <PageHeader
        crumbs={[
          {
            label: 'Review',
            onClick: () =>
              navigate({
                section: 'projects',
                id: 'review',
                projectId: project.id,
                tab: 'more',
              }),
          },
        ]}
        title="Client and team"
        description="Plea offers and what your client decided, summaries you write for your client, and work you hand to your team. Everything here stays on this computer until you export it yourself."
        action={
          <p className="ordin-client-boundary">
            <StatusPill tone="info" icon={<RsIcon.Lock />}>
              Private
            </StatusPill>
            <InfoTip align="end" label="About handoffs">
              Nothing here uses a network, shares with a real recipient or
              enforces identity.
            </InfoTip>
          </p>
        }
      />
      {derivativeNotice && (
        <p role="note" className="ordin-rs-callout ordin-client-note">
          <RsIcon.Alert />
          {derivativeNotice}
        </p>
      )}

      <section
        className="ordin-sec-group ordin-client-overview"
        aria-label="Deadlines and decisions"
      >
        <h2 className="o-visually-hidden">Deadlines and client decisions</h2>
        <dl className="ordin-client-stats">
          <div>
            <dt>Offers</dt>
            <dd data-tnum>{offers.length}</dd>
          </div>
          <div>
            <dt>Client decisions</dt>
            <dd>
              <p>
                Client instructions recorded: {decided} of {offers.length}{' '}
                offers.
              </p>
              <span
                className="ordin-rs-meter"
                aria-hidden="true"
                style={{
                  ['--value' as string]: String(
                    offers.length ? decided / offers.length : 0
                  ),
                }}
              />
            </dd>
          </div>
          <div>
            <dt>Approved summaries</dt>
            <dd data-tnum>
              {approvedSummaries}
              <small>of {summaries.length}</small>
            </dd>
          </div>
          <div>
            <dt>Open assignments</dt>
            <dd data-tnum>{activeAssignments}</dd>
          </div>
        </dl>
        {deadlines.length > 0 && (
          <div className="ordin-client-deadlines">
            <h3 className="ordin-client-label">Upcoming</h3>
            <ul className="ordin-client-list">
              {deadlines.map(item => (
                <li key={item.label + item.date}>
                  <DatePill iso={item.date} />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section
        className="ordin-sec-group ordin-rs-section"
        aria-label="Plea offer comparison"
      >
        <SectionHead
          icon={<RsIcon.Scale />}
          title="Plea offers"
          count={offers.length}
        />
        {offers.length > 0 && (
          <div className="ordin-client-cards ordin-offer-cards">
            {offers.map(offer => {
              const instruction = currentClientInstruction(offer);
              return (
                <article
                  className="ordin-client-card ordin-offer"
                  key={offer.id}
                  data-instruction={instruction}
                >
                  <header className="ordin-client-card-head">
                    <div>
                      <h3>{offer.title}</h3>
                      <p className="ordin-offer-rev" data-tnum>
                        Offer revision {offerRevision(offer)}
                      </p>
                    </div>
                    {offer.expiresAt ? (
                      <DatePill iso={offer.expiresAt} prefix="Expires" />
                    ) : (
                      <StatusPill icon={<RsIcon.Calendar />}>
                        No expiry
                      </StatusPill>
                    )}
                  </header>
                  <dl className="ordin-offer-terms">
                    {offerTerms(offer)
                      .filter(([name]) => name !== 'Expires')
                      .map(([name, value]) => (
                        <div
                          key={name}
                          data-empty={value ? undefined : ''}
                          data-assumptions={
                            name === 'Counsel-confirmed assumptions'
                              ? ''
                              : undefined
                          }
                        >
                          <dt>{name}</dt>
                          <dd>{value || 'Not recorded'}</dd>
                        </div>
                      ))}
                  </dl>
                  <div className="ordin-offer-decision">
                    <label className="ordin-client-check ordin-offer-confirm">
                      <input
                        type="checkbox"
                        aria-label={
                          'Counsel confirmed assumptions for ' + offer.title
                        }
                        checked={!!offer.assumptionsConfirmedAt}
                        onChange={event =>
                          patchOffer(offer.id, {
                            assumptionsConfirmedAt: event.currentTarget.checked
                              ? Date.now()
                              : undefined,
                          })
                        }
                      />
                      Counsel confirmed these assumptions
                    </label>
                    <label className="ordin-offer-instruction">
                      Client instruction
                      <select
                        aria-label={'Client instruction for ' + offer.title}
                        value={instruction}
                        onChange={event =>
                          recordInstruction(offer, event.currentTarget.value)
                        }
                      >
                        {Object.entries(instructionNames).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {offer.decisionRevision === offerRevision(offer) &&
                    offer.decisionBy &&
                    offer.decisionAt && (
                      <p className="ordin-client-meta">
                        Current instruction recorded by {offer.decisionBy} on{' '}
                        {dateLabel(offer.decisionAt)}
                        {offer.decisionNote ? ` — ${offer.decisionNote}` : ''}
                      </p>
                    )}
                  {offer.decisionHistory?.at(-1) &&
                    offer.decisionHistory.at(-1)?.offerRevision !==
                      offerRevision(offer) && (
                      <p role="note" className="ordin-client-warn">
                        <RsIcon.Clock />
                        <span>
                          The displayed instruction is undecided because the
                          prior decision applied to revision{' '}
                          {offer.decisionHistory.at(-1)?.offerRevision}, not the
                          current terms.
                        </span>
                      </p>
                    )}
                  <div className="ordin-client-disclosures">
                    {(offer.decisionHistory ?? []).length > 0 && (
                      <details>
                        <summary>Client instruction history</summary>
                        <ul className="ordin-rs-timeline">
                          {(offer.decisionHistory ?? []).map(decision => (
                            <li
                              key={decision.recordedAt + decision.instruction}
                            >
                              Revision {decision.offerRevision}:{' '}
                              {instructionNames[decision.instruction]} recorded{' '}
                              {dateLabel(decision.recordedAt)}
                              {decision.recordedBy
                                ? ` by ${decision.recordedBy}`
                                : ''}
                              {decision.note ? ` — ${decision.note}` : ''}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <details>
                      <summary>Revise offer terms</summary>
                      <form
                        className="ordin-sec-form"
                        aria-label={'Revise offer ' + offer.title}
                        onSubmit={event => reviseOffer(event, offer)}
                      >
                        <label>
                          Offer name
                          <input
                            name="title"
                            defaultValue={offer.title}
                            maxLength={180}
                          />
                        </label>
                        <label>
                          Charges
                          <input
                            name="charges"
                            defaultValue={offer.charges}
                            maxLength={1200}
                          />
                        </label>
                        <label>
                          Custody
                          <input
                            name="custody"
                            defaultValue={offer.custody}
                            maxLength={1200}
                          />
                        </label>
                        <label>
                          Supervision
                          <input
                            name="supervision"
                            defaultValue={offer.supervision}
                            maxLength={1200}
                          />
                        </label>
                        <label>
                          Financial terms
                          <input
                            name="financial"
                            defaultValue={offer.financial}
                            maxLength={1200}
                          />
                        </label>
                        <label>
                          Expiry date
                          <input
                            name="expiresAt"
                            type="date"
                            data-empty={offer.expiresAt ? undefined : ''}
                            onInput={e =>
                              e.currentTarget.toggleAttribute(
                                'data-empty',
                                !e.currentTarget.value
                              )
                            }
                            defaultValue={offer.expiresAt ?? ''}
                          />
                        </label>
                        <label className="wide">
                          Other conditions
                          <textarea
                            name="conditions"
                            rows={2}
                            defaultValue={offer.conditions}
                            maxLength={2400}
                          />
                        </label>
                        <label className="wide">
                          Counsel assumptions used for comparison
                          <textarea
                            name="assumptions"
                            rows={3}
                            defaultValue={offer.assumptions}
                            maxLength={4000}
                          />
                        </label>
                        <div className="wide ordin-sec-actions">
                          <Button type="submit" variant="secondary">
                            Save revised offer
                          </Button>
                        </div>
                      </form>
                    </details>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {offers.length >= 2 && (
          <div className="ordin-client-comparison">
            <div className="ordin-client-comparison-head">
              <h3>Side-by-side terms</h3>
              <p className="ordin-rs-fineprint">
                No guilt, sentence or outcome prediction is made.
              </p>
            </div>
            {comparisonReady.length < 2 && (
              <p role="note" className="ordin-client-warn">
                <RsIcon.Clock />
                <span>
                  Confirm assumptions on at least two offers before relying on
                  this comparison.
                </span>
              </p>
            )}
            <div className="ordin-client-table">
              <table>
                <thead>
                  <tr>
                    <th>Term</th>
                    {offers.map(offer => (
                      <th key={offer.id}>{offer.title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      'charges',
                      'custody',
                      'supervision',
                      'financial',
                      'conditions',
                    ] as const
                  ).map(key => (
                    <tr key={key}>
                      <th>{key[0].toUpperCase() + key.slice(1)}</th>
                      {offers.map(offer => (
                        <td
                          key={offer.id}
                          data-empty={offer[key] ? undefined : ''}
                        >
                          {offer[key] || 'Not recorded'}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr>
                    <th>Assumptions</th>
                    {offers.map(offer => (
                      <td key={offer.id}>
                        <span
                          className="ordin-client-assume"
                          data-confirmed={
                            offer.assumptionsConfirmedAt ? '' : undefined
                          }
                        >
                          {offer.assumptionsConfirmedAt
                            ? 'Confirmed ' +
                              dateLabel(offer.assumptionsConfirmedAt) +
                              ': '
                            : 'Not yet confirmed: '}
                        </span>
                        {offer.assumptions}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}

        <details className="ok-more ordin-client-add">
          <summary>
            Record an offer
            <small>Charges, custody, conditions and when it expires</small>
          </summary>
          <div className="ok-more-body">
            <form
              className="ordin-sec-form ordin-client-new"
              onSubmit={addOffer}
              aria-label="New offer"
            >
              <label className="wide">
                Offer name
                <input name="title" required maxLength={180} />
              </label>
              <label>
                Charges
                <input name="charges" maxLength={1200} />
              </label>
              <label>
                Custody
                <input name="custody" maxLength={1200} />
              </label>
              <label>
                Supervision
                <input name="supervision" maxLength={1200} />
              </label>
              <label>
                Financial terms
                <input name="financial" maxLength={1200} />
              </label>
              <label>
                Expiry date
                <input
                  name="expiresAt"
                  type="date"
                  data-empty=""
                  onInput={e =>
                    e.currentTarget.toggleAttribute(
                      'data-empty',
                      !e.currentTarget.value
                    )
                  }
                />
              </label>
              <label className="wide">
                Other conditions
                <textarea name="conditions" rows={2} maxLength={2400} />
              </label>
              <label className="wide">
                Counsel assumptions used for comparison
                <textarea
                  name="assumptions"
                  required
                  rows={3}
                  maxLength={4000}
                  placeholder="Example: current charging document, no sentence prediction, synthetic calculations only"
                />
              </label>
              <div className="wide ordin-sec-actions">
                <Button variant="primary" type="submit">
                  Record offer
                </Button>
              </div>
            </form>
          </div>
        </details>
      </section>

      <section
        className="ordin-sec-group ordin-rs-section"
        aria-label="Client summaries"
      >
        <SectionHead
          icon={<RsIcon.Doc />}
          title="Client summaries"
          count={summaries.length}
          action={
            <label className="ordin-client-signer">
              <RsIcon.User />
              <input
                aria-label="Reviewing attorney"
                placeholder="Reviewing attorney"
                value={reviewer}
                onChange={event => setReviewer(event.currentTarget.value)}
                maxLength={180}
              />
            </label>
          }
        />
        {summaries.length > 0 && (
          <div className="ordin-client-cards ordin-summary-cards">
            {summaries.map(summary => (
              <article
                className="ordin-client-card ordin-summary"
                key={summary.id}
                data-status={summary.status}
              >
                <header className="ordin-client-card-head">
                  <div>
                    <h3>{summary.title}</h3>
                    {summary.interpreterFriendly && (
                      <p className="ordin-client-meta">
                        Interpreter-friendly wording
                      </p>
                    )}
                  </div>
                  <p
                    className="ordin-summary-status"
                    data-status={summary.status}
                  >
                    {summary.status === 'draft' ? (
                      <RsIcon.Clock />
                    ) : summary.status === 'approved' ? (
                      <RsIcon.ShieldCheck />
                    ) : (
                      <RsIcon.Check />
                    )}
                    <span className="o-visually-hidden">Status: </span>
                    {summary.status === 'draft'
                      ? 'Draft — not approved for sharing'
                      : summary.status === 'approved'
                        ? 'Approved for handoff'
                        : 'Handoff recorded'}
                    {summary.reviewedBy
                      ? ' · reviewed by ' + summary.reviewedBy
                      : ''}
                  </p>
                </header>
                <textarea
                  aria-label={'Edit summary ' + summary.title}
                  className="ordin-summary-body"
                  rows={4}
                  value={summary.body}
                  maxLength={12000}
                  onChange={event =>
                    editSummaryBody(summary, event.currentTarget.value)
                  }
                />
                <div className="ordin-sec-actions">
                  <Button
                    type="button"
                    variant={
                      summary.status === 'draft' ? 'primary' : 'secondary'
                    }
                    disabled={!reviewer.trim() || summary.status !== 'draft'}
                    title={
                      !reviewer.trim() && summary.status === 'draft'
                        ? 'Enter the reviewing attorney first'
                        : undefined
                    }
                    onClick={() => approveSummary(summary)}
                  >
                    Approve after attorney review
                  </Button>
                  <Button
                    type="button"
                    variant={
                      summary.status === 'approved' ? 'primary' : 'plain'
                    }
                    disabled={summary.status !== 'approved'}
                    onClick={() => recordSummaryHandoff(summary)}
                  >
                    Record handoff
                  </Button>
                </div>
                {summary.status === 'shared-local' && (
                  <section
                    className="ordin-recipient-preview"
                    aria-label={'Handoff preview for ' + summary.title}
                  >
                    <h4>Approved handoff preview</h4>
                    <p>
                      {summary.approvalHistory?.at(-1)?.body ?? summary.body}
                    </p>
                    <p className="ordin-rs-fineprint">
                      No external sharing occurred; this is the exact approved
                      text as recorded.
                    </p>
                  </section>
                )}
                {(summary.approvalHistory ?? []).length > 0 && (
                  <details>
                    <summary>Approval and handoff history</summary>
                    <ul className="ordin-rs-timeline">
                      {(summary.approvalHistory ?? []).map(approval => (
                        <li key={approval.id}>
                          Reviewed by {approval.reviewedBy} on{' '}
                          {dateLabel(approval.approvedAt)}
                          {approval.sharedAt
                            ? '; handoff recorded ' +
                              dateLabel(approval.sharedAt)
                            : '; not handed off'}
                          . Exact approved text is preserved in this record.
                          <details>
                            <summary>View approved text</summary>
                            <p className="ordin-client-quote">
                              {approval.body}
                            </p>
                          </details>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            ))}
          </div>
        )}
        <details className="ok-more ordin-client-add">
          <summary>
            Write a client summary
            <small>
              A plain-language note for your client that you approve before
              sharing
            </small>
          </summary>
          <div className="ok-more-body">
            <form
              className="ordin-sec-form ordin-client-new"
              onSubmit={addSummary}
              aria-label="New client summary"
            >
              <label className="wide">
                Summary title
                <input name="summaryTitle" required maxLength={180} />
              </label>
              <label className="wide">
                Plain-language summary
                <textarea
                  name="summaryBody"
                  required
                  rows={4}
                  maxLength={12000}
                />
              </label>
              <div className="wide ordin-sec-actions">
                <label className="ordin-client-check">
                  <input type="checkbox" name="interpreterFriendly" />
                  Interpreter-friendly wording
                </label>
                <Button variant="primary" type="submit">
                  Save draft summary
                </Button>
              </div>
            </form>
          </div>
        </details>
      </section>

      <section
        className="ordin-sec-group ordin-rs-section"
        aria-label="Scoped team assignments"
      >
        <SectionHead
          icon={<RsIcon.User />}
          title="Team assignments"
          count={assignments.length}
        />
        <details className="ok-more ordin-client-add">
          <summary>
            Assign work
            <small>
              Give a team member a task and the exact files they may see
            </small>
          </summary>
          <div className="ok-more-body">
            <form
              className="ordin-sec-form ordin-client-new"
              onSubmit={addAssignment}
              aria-label="New team assignment"
            >
              <label>
                Team member
                <input name="assignee" required maxLength={180} />
              </label>
              <label>
                Role
                <select name="role" defaultValue="expert">
                  <option value="attorney">Attorney</option>
                  <option value="staff">Staff</option>
                  <option value="investigator">Investigator</option>
                  <option value="expert">Expert</option>
                  <option value="client">Client</option>
                </select>
              </label>
              <label>
                Due date
                <input
                  name="dueDate"
                  type="date"
                  data-empty=""
                  onInput={e =>
                    e.currentTarget.toggleAttribute(
                      'data-empty',
                      !e.currentTarget.value
                    )
                  }
                />
              </label>
              <label>
                Approved summary to include
                <select name="summaryId" defaultValue="">
                  <option value="">No summary</option>
                  {summaries
                    .filter(summary => summary.status !== 'draft')
                    .map(summary => (
                      <option key={summary.id} value={summary.id}>
                        {summary.title}
                      </option>
                    ))}
                </select>
              </label>
              <label className="wide">
                Assignment
                <textarea name="task" required rows={3} maxLength={4000} />
              </label>
              <fieldset className="wide">
                <legend>Exhibits in scope</legend>
                {files.length ? (
                  files.map(file => (
                    <label className="ordin-client-check" key={file.id}>
                      <input type="checkbox" name="files" value={file.id} />
                      {fileScopeLabel(file)}
                    </label>
                  ))
                ) : (
                  <p>No original exhibits are available in this matter.</p>
                )}
                {derivatives.map(derivative => (
                  <label
                    className="ordin-client-check"
                    key={derivativeScopeId(derivative.id)}
                  >
                    <input
                      type="checkbox"
                      name="files"
                      value={derivativeScopeId(derivative.id)}
                    />
                    {derivativeScopeLabel(derivative, files)}
                  </label>
                ))}
              </fieldset>
              <div className="wide ordin-sec-actions">
                <Button variant="primary" type="submit">
                  Record assignment
                </Button>
              </div>
            </form>
          </div>
        </details>
        {assignments.length > 0 && (
          <div className="ordin-client-cards ordin-assignment-cards">
            {assignments.map(assignment => {
              const preview = recipientPreview(
                assignment,
                state,
                project,
                derivatives
              );
              const scope = assignmentScope(
                assignment,
                state,
                project,
                derivatives
              );
              const key = scopeKey(scope);
              const approval = currentHandoffApproval(assignment, key);
              const hasEarlierApproval =
                (assignment.handoffApprovals ?? []).length > 0;
              return (
                <article
                  className="ordin-client-card ordin-assignment"
                  key={assignment.id}
                  data-status={assignment.status}
                >
                  <header className="ordin-client-card-head">
                    <div className="ordin-assignment-who">
                      <span
                        className="ordin-assignment-avatar"
                        aria-hidden="true"
                      >
                        {assignment.assignee
                          .split(/\s+/)
                          .filter(part => /^[\p{L}]/u.test(part))
                          .slice(-2)
                          .map(part => part[0])
                          .join('')
                          .toUpperCase()}
                      </span>
                      <div>
                        <h3>
                          {assignment.assignee} · {assignment.role}
                        </h3>
                        <p className="ordin-client-meta" data-tnum>
                          Assignment scope revision {assignment.revision ?? 1}
                          {approval ? ' · handoff approved' : ''}
                        </p>
                      </div>
                    </div>
                    <div className="ordin-assignment-state">
                      {assignment.dueDate && (
                        <DatePill iso={assignment.dueDate} prefix="Due" />
                      )}
                      <label className="ordin-assignment-status">
                        <select
                          aria-label={'Status for ' + assignment.assignee}
                          value={assignment.status}
                          onChange={event =>
                            patchAssignment(assignment.id, {
                              status: event.currentTarget
                                .value as TeamAssignment['status'],
                            })
                          }
                        >
                          {Object.entries(assignmentStatuses).map(
                            ([id, name]) => (
                              <option key={id} value={id}>
                                {name}
                              </option>
                            )
                          )}
                        </select>
                      </label>
                    </div>
                  </header>
                  <p className="ordin-assignment-task">{assignment.task}</p>
                  {hasEarlierApproval && !approval && (
                    <p role="note" className="ordin-client-warn">
                      <RsIcon.Clock />
                      <span>
                        Prior handoff approval is stale because the exact
                        exhibit, summary or assignment scope changed.
                      </span>
                    </p>
                  )}
                  {preview.summaryUnavailable && (
                    <p role="note" className="ordin-client-warn">
                      <RsIcon.Clock />
                      <span>
                        The selected client summary is not currently approved
                        and is not included in the preview.
                      </span>
                    </p>
                  )}
                  {preview.missingFileIds.length > 0 && (
                    <p
                      role="note"
                      className="ordin-client-warn"
                      data-tone="danger"
                    >
                      <RsIcon.Alert />
                      <span>
                        A selected exhibit is missing and cannot be approved or
                        silently omitted.
                      </span>
                    </p>
                  )}
                  <div className="ordin-assignment-scope">
                    {preview.files.length ? (
                      preview.files.map(file => (
                        <span
                          key={file.id}
                          className="ordin-cite"
                          data-static=""
                        >
                          <FileGlyph name={file.name} />
                          <span className="ordin-cite-name">{file.name}</span>
                          {file.redactedPdf && (
                            <span className="ordin-cite-loc">Redacted</span>
                          )}
                        </span>
                      ))
                    ) : (
                      <span className="ordin-rs-quiet">
                        No exhibits in scope
                      </span>
                    )}
                  </div>
                  <label className="ordin-assignment-outcome">
                    <span className="o-visually-hidden">Outcome or notes</span>
                    <textarea
                      aria-label={'Outcome for ' + assignment.assignee}
                      rows={2}
                      placeholder="Outcome or notes"
                      value={assignment.outcome ?? ''}
                      onChange={event =>
                        patchAssignment(assignment.id, {
                          outcome: event.currentTarget.value,
                        })
                      }
                    />
                  </label>
                  <div className="ordin-sec-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!reviewer.trim()}
                      title={
                        reviewer.trim()
                          ? undefined
                          : 'Enter the reviewing attorney first'
                      }
                      onClick={() => approveHandoff(assignment)}
                    >
                      Approve exact handoff
                    </Button>
                    <Button
                      type="button"
                      variant={approval ? 'primary' : 'secondary'}
                      disabled={!approval}
                      onClick={() =>
                        approval && void exportPacket(assignment, approval)
                      }
                    >
                      Export approved local packet
                    </Button>
                    <InfoTip label="What the packet contains" align="end">
                      Original selections are copied as whole original exhibits,
                      including contents and metadata. An explicitly selected
                      redacted PDF derivative is copied as the exact reviewed
                      derivative identified in the approved scope; Ordin does
                      not silently substitute another version.
                    </InfoTip>
                  </div>
                  <div className="ordin-client-disclosures">
                    {(assignment.handoffApprovals ?? []).length > 0 && (
                      <details>
                        <summary>Handoff approval history</summary>
                        <ul className="ordin-rs-timeline">
                          {(assignment.handoffApprovals ?? []).map(item => (
                            <li key={item.id}>
                              Approved by {item.reviewedBy} on{' '}
                              {dateLabel(item.approvedAt)}
                              {item.exportedAt
                                ? '; exported ' + dateLabel(item.exportedAt)
                                : '; not exported'}
                              {item.id === approval?.id
                                ? '; current exact scope'
                                : '; preserved prior scope'}
                              .
                              <details>
                                <summary>View approved scope</summary>
                                <p>
                                  {item.assignee} · {item.role}: {item.task}
                                </p>
                                {item.summary && (
                                  <p>
                                    Summary “{item.summary.title}”:{' '}
                                    {item.summary.body}
                                  </p>
                                )}
                                <ul>
                                  {item.files.map(file => (
                                    <li key={file.id}>
                                      {file.name}
                                      {file.redactedPdf
                                        ? ' · reviewed redacted PDF derivative'
                                        : ' · whole original'}{' '}
                                      · SHA-256 {file.sha256}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <details className="ordin-recipient-details">
                      <summary>
                        Preview what {assignment.assignee} can see
                      </summary>
                      <section
                        className="ordin-recipient-preview"
                        aria-label={
                          'Recipient preview for ' + assignment.assignee
                        }
                      >
                        <h4>Recipient preview</h4>
                        <p className="ordin-rs-fineprint">
                          Preview only: identity enforcement, revocation and
                          external sharing are not in place.
                        </p>
                        <p>{assignment.task}</p>
                        {preview.summaryUnavailable && (
                          <p>
                            No currently approved client summary is included.
                          </p>
                        )}
                        {preview.summary && (
                          <article>
                            <h5>{preview.summary.title}</h5>
                            <p>{preview.summary.body}</p>
                          </article>
                        )}
                        <h5>Selected exhibits</h5>
                        {preview.files.length ? (
                          <ul>
                            {preview.files.map(file => (
                              <li key={file.id}>
                                {file.name} ·{' '}
                                {file.redactedPdf
                                  ? 'reviewed redacted PDF copy, pages ' +
                                    file.redactedPdf.includedPages.join(', ')
                                  : 'whole original copy'}
                                {file.sha256
                                  ? ' · SHA-256 ' + file.sha256
                                  : ' · digest unavailable'}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p>No exhibits included.</p>
                        )}
                      </section>
                    </details>
                    <details>
                      <summary>Update assignment scope</summary>
                      <form
                        key={
                          assignment.updatedAt +
                          ':' +
                          (summaries.find(
                            summary => summary.id === assignment.summaryId
                          )?.updatedAt ?? 0)
                        }
                        className="ordin-sec-form"
                        aria-label={
                          'Update assignment for ' + assignment.assignee
                        }
                        onSubmit={event =>
                          updateAssignmentScope(event, assignment)
                        }
                      >
                        <label>
                          Team member
                          <input
                            name="assignee"
                            defaultValue={assignment.assignee}
                            maxLength={180}
                          />
                        </label>
                        <label>
                          Approved summary to include
                          <select
                            name="summaryId"
                            defaultValue={assignment.summaryId ?? ''}
                          >
                            <option value="">No summary</option>
                            {summaries
                              .filter(summary => summary.status !== 'draft')
                              .map(summary => (
                                <option key={summary.id} value={summary.id}>
                                  {summary.title}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label className="wide">
                          Assignment
                          <textarea
                            name="task"
                            rows={3}
                            defaultValue={assignment.task}
                            maxLength={4000}
                          />
                        </label>
                        <fieldset className="wide">
                          <legend>Exhibits in scope</legend>
                          {files.map(file => (
                            <label className="ordin-client-check" key={file.id}>
                              <input
                                type="checkbox"
                                name="files"
                                value={file.id}
                                defaultChecked={assignment.fileIds.includes(
                                  file.id
                                )}
                              />
                              {fileScopeLabel(file)}
                            </label>
                          ))}
                          {derivatives.map(derivative => {
                            const scopedId = derivativeScopeId(derivative.id);
                            return (
                              <label
                                className="ordin-client-check"
                                key={scopedId}
                              >
                                <input
                                  type="checkbox"
                                  name="files"
                                  value={scopedId}
                                  defaultChecked={assignment.fileIds.includes(
                                    scopedId
                                  )}
                                />
                                {derivativeScopeLabel(derivative, files)}
                              </label>
                            );
                          })}
                        </fieldset>
                        <div className="wide ordin-sec-actions">
                          <Button type="submit" variant="secondary">
                            Save updated scope
                          </Button>
                        </div>
                      </form>
                    </details>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      {notice && (
        <p role="status" className="ordin-rs-toast">
          {notice}
        </p>
      )}
    </div>
  );
}
