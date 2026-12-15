import './defense-review.css';
import '../sync-conflict.css';

import { ArrowRightSmallIcon, PlusIcon } from '@blocksuite/icons/rc';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import { createAuditEvent, sha256Hex } from '../protection';
import { useExternalText } from '../sync-external-text';
import { fileReadiness } from '../ui/file-readiness';
import { EmptyState, type SegOption, SegTabs, Status } from '../ui/kit';
import {
  type LibraryFile,
  type Project,
  type SectionPageProps,
} from '../workspace-state';
import { dateLabel, PageHeader } from './common';
import {
  CountAnalysisView,
  CountPicker,
  ReviewLaw,
} from './count-analysis-view';
import { DefenseIssueSpotter } from './defense-issue-spotter';
import {
  applyPacketRedactions,
  canIncludeFinding,
  type CountSource,
  type DefenseAuthority,
  type DefenseFinding,
  defensePacket,
  type FindingReview,
  findingSourceState,
  isPersonalFinding,
  type MotionDraftCheck,
  motionDraftReview,
  packetFileName,
  packetNames,
  parseRedactionTerms,
  type StatementAssessment,
  statementAssessments,
  type WitnessStatementPair,
} from './defense-record';
import { FilePager, usePagedItems } from './file-browser';
import {
  Btn as Button,
  FileGlyph,
  InfoTip,
  RsEmpty,
  RsIcon,
  SourceBlocked,
  SourceChip,
  StatusPill,
} from './review-suite-ui';
import { ReviewSaves } from './save-review';
import { plainLocator } from './source-label';

/**
 * The parts of My findings. The list comes first; each expert tool has its
 * own named view so only one thing is on screen at a time.
 */
export const findingsViews = [
  'list',
  'suggestions',
  'charges',
  'files',
  'witnesses',
  'share',
] as const;
export type FindingsView = (typeof findingsViews)[number];

// Imported findings can have no charge or element. Use the same readable
// title when picking evidence for a document as on the finding itself.
function findingTitle(row: DefenseFinding) {
  const title =
    row.element?.trim() ||
    row.question?.trim() ||
    row.observation?.trim() ||
    row.locator ||
    'Finding';
  return title.length > 140 ? title.slice(0, 139).trimEnd() + '…' : title;
}

/** Review state in words, with an icon, never color alone. */
function ReviewPill({ status }: { status: DefenseFinding['status'] }) {
  if (status === 'confirmed') return <Status tone="success">Confirmed</Status>;
  if (status === 'disputed') return <Status tone="info">Disputed</Status>;
  return <Status tone="info">Proposed</Status>;
}
function SourcePill({
  state,
}: {
  state: ReturnType<typeof findingSourceState>;
}) {
  if (state === 'changed')
    return <Status tone="danger">The file changed</Status>;
  if (state === 'unavailable')
    return <Status tone="danger">The file is missing</Status>;
  return null;
}

const directions = {
  unresolved: 'Not decided yet',
  supports: 'Supports the charge',
  undermines: 'Undercuts the charge',
};
const statuses = {
  proposed: 'Proposed',
  confirmed: 'Confirmed',
  disputed: 'Disputed',
};
type Kind = keyof typeof packetNames;
type Direction = DefenseFinding['direction'];
function FindingForm({
  files,
  save,
  cancel,
}: {
  files: LibraryFile[];
  save: (item: DefenseFinding) => void;
  cancel: () => void;
}) {
  const [count, selectCount] = useState<CountSource>();
  const [chargeText, setChargeText] = useState('');
  const [direction, setDirection] = useState<Direction>('unresolved'),
    [fileId, setFileId] = useState('');
  const [error, setError] = useState('');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name) || '').trim();
    const charge = field('charge'),
      element = field('element'),
      observation = field('observation'),
      locator = field('locator');
    if (!charge || !element || !observation) {
      setError(
        'Write what you noticed, and the charge and element it is about.'
      );
      return;
    }
    if (
      (direction !== 'unresolved' && !fileId) ||
      (fileId && (!files.some(f => f.id === fileId) || !locator))
    ) {
      setError(
        'Choose the file this comes from and write the page or time in it.'
      );
      return;
    }
    save({
      id: crypto.randomUUID(),
      charge,
      ...(count ? { countSource: count } : {}),
      element,
      observation,
      correction: '',
      witness: field('witness'),
      question: field('question'),
      nextStep: field('next'),
      status: 'proposed',
      privateNote: form.has('private'),
      direction,
      fileId: fileId || undefined,
      sourceState: fileId ? 'current' : 'unlinked',
      locator: fileId ? locator : '',
    });
  }
  return (
    <form
      className="ordin-defense-form odf-new"
      onSubmit={submit}
      aria-label="New finding"
    >
      <h3 className="wide odf-form-title">Add a finding</h3>
      <label className="wide">
        What you noticed
        <textarea
          autoFocus
          name="observation"
          required
          rows={3}
          maxLength={3500}
          placeholder="For example: the report says he agreed to the search, but on the video he says no."
        />
      </label>
      <label>
        Charge or count
        <input
          required
          name="charge"
          value={chargeText}
          onChange={e => setChargeText(e.target.value)}
          maxLength={180}
          placeholder="For example: Count I, possession"
        />
      </label>
      <label>
        Element or issue
        <input
          required
          name="element"
          maxLength={500}
          placeholder="For example: consent to search"
        />
      </label>
      <label>
        File it comes from
        <select
          value={fileId}
          required={direction !== 'unresolved'}
          onChange={e => setFileId(e.currentTarget.value)}
        >
          <option value="">No file yet</option>
          {files.map(file => (
            <option value={file.id} key={file.id}>
              {file.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Page or time in the file
        <input
          name="locator"
          maxLength={240}
          disabled={!fileId}
          required={!!fileId}
          placeholder={
            fileId ? 'For example: Page 2 or 0:31' : 'Choose a file first'
          }
        />
      </label>
      <details className="wide ok-more odf-form-more">
        <summary>
          More details
          <small>Witness, next step, charging document, private note</small>
        </summary>
        <div className="ok-more-body ordin-defense-form">
          <label>
            Which way does it point?
            <select
              value={direction}
              onChange={e => setDirection(e.currentTarget.value as Direction)}
            >
              {Object.entries(directions).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Witness
            <input name="witness" maxLength={200} />
          </label>
          <label className="wide">
            Question answered
            <input name="question" maxLength={500} />
          </label>
          <label className="wide">
            Next step
            <textarea name="next" rows={2} maxLength={1500} />
          </label>
          <CountPicker
            files={files}
            selected={count}
            select={next => {
              if (
                next?.count !== count?.count &&
                (!chargeText || chargeText === count?.count)
              )
                setChargeText(next?.count ?? '');
              selectCount(next);
            }}
          />
          <label className="ordin-defense-check ordin-defense-private wide">
            <input type="checkbox" name="private" />
            <RsIcon.Lock />
            Private note: never included in anything you share
          </label>
        </div>
      </details>
      {error && (
        <p role="alert" className="wide ok-note" data-tone="warning">
          {error}
        </p>
      )}
      <div className="ordin-defense-actions wide">
        <button type="submit" className="o-btn" data-variant="primary">
          Save finding
        </button>
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
function accountLabel(row: DefenseFinding) {
  const account = row.observation;
  return (
    row.element +
    ' · ' +
    row.locator +
    ' · ' +
    (account.length > 90 ? account.slice(0, 90) + '…' : account)
  );
}
function StatementPairForm({
  first,
  second,
  files,
  save,
  cancel,
}: {
  first: DefenseFinding;
  second: DefenseFinding;
  files: LibraryFile[];
  save: (
    priorFindingId: string,
    laterFindingId: string,
    assessment: StatementAssessment,
    reason: string
  ) => void;
  cancel: () => void;
}) {
  const [priorId, setPriorId] = useState(first.id),
    [laterId, setLaterId] = useState(second.id),
    [assessment, setAssessment] =
      useState<StatementAssessment>('contradiction');
  const [error, setError] = useState('');
  const rows = [first, second];
  const chosen = [priorId, laterId]
    .map(id => rows.find(row => row.id === id))
    .filter((row): row is DefenseFinding => !!row);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const reason = String(fields.get('reason') || '').trim();
    if (!priorId || !laterId || priorId === laterId) {
      setError('Choose two different accounts.');
      return;
    }
    if (assessment !== 'contradiction' && !reason) {
      setError('Record why this lookalike lead is not a contradiction.');
      return;
    }
    save(priorId, laterId, assessment, reason);
  }
  return (
    <form
      className="ordin-defense-form"
      aria-label="Pair witness accounts"
      onSubmit={submit}
    >
      <label>
        Prior account
        <select
          value={priorId}
          onChange={e => setPriorId(e.currentTarget.value)}
        >
          {rows.map(row => (
            <option value={row.id} key={row.id}>
              {accountLabel(row)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Later account
        <select
          value={laterId}
          onChange={e => setLaterId(e.currentTarget.value)}
        >
          {rows.map(row => (
            <option value={row.id} key={row.id}>
              {accountLabel(row)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Counsel assessment
        <select
          value={assessment}
          onChange={e =>
            setAssessment(e.currentTarget.value as StatementAssessment)
          }
        >
          {Object.entries(statementAssessments).map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="wide">
        Reason or examination note
        <textarea
          name="reason"
          rows={3}
          maxLength={1500}
          placeholder="Why these accounts conflict, or why this lookalike lead is not a contradiction"
        />
      </label>
      <div className="wide">
        {chosen.map(row => {
          const file = files.find(f => f.id === row.fileId);
          return (
            <p key={row.id}>
              {row.observation + ' '}
              {file && (
                <>
                  — {file.name}, {plainLocator(row.locator)}
                </>
              )}
              {row.question && <> Question: {row.question}</>}
            </p>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="wide">
          {error}
        </p>
      )}
      <div className="ordin-defense-actions wide">
        <Button type="submit" variant="primary">
          Save comparison
        </Button>
        <Button type="button" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
function PairReviewEditor({
  pair,
  save,
}: {
  pair: WitnessStatementPair;
  save: (assessment: StatementAssessment, reason: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  if (!editing)
    return (
      <button
        type="button"
        className="o-btn ordin-review-btn"
        onClick={() => setEditing(true)}
      >
        <RsIcon.ShieldCheck />
        Review comparison
      </button>
    );
  return (
    <form
      className="ordin-defense-form"
      aria-label="Review witness comparison"
      onSubmit={e => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const assessment = String(
          fields.get('assessment')
        ) as StatementAssessment;
        const reason = String(fields.get('reason') || '').trim();
        if (assessment !== 'contradiction' && !reason) {
          setError('Record why this lookalike lead is not a contradiction.');
          return;
        }
        save(assessment, reason);
        setError('');
        setEditing(false);
      }}
    >
      <label>
        Counsel assessment
        <select name="assessment" defaultValue={pair.assessment}>
          {Object.entries(statementAssessments).map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="wide">
        Reason or examination note
        <textarea
          name="reason"
          rows={3}
          maxLength={1500}
          defaultValue={pair.reason}
        />
      </label>
      {error && (
        <p role="alert" className="wide">
          {error}
        </p>
      )}
      <div className="ordin-defense-actions wide">
        <Button type="submit" variant="primary">
          Save comparison review
        </Button>
        <Button type="button" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
function authorityOpenUrl(authority: DefenseAuthority) {
  if (
    authority.pinpointKind === 'reporter-page' &&
    authority.pinpointLabel &&
    /^\d{1,4}$/.test(authority.pinpointLabel) &&
    authority.url.startsWith('https://static.case.law/us/')
  )
    return authority.url + '#p' + authority.pinpointLabel;
  if (
    authority.pinpointFragment &&
    /^[A-Za-z][A-Za-z\d_]{0,80}$/.test(authority.pinpointFragment) &&
    (authority.url.startsWith('https://www.law.cornell.edu/uscode/text/') ||
      authority.url.startsWith('https://static.case.law/us/'))
  )
    return authority.url + '#' + authority.pinpointFragment;
  return authority.url;
}

function authorityTreatmentBadge(authority: DefenseAuthority) {
  switch (authority.treatmentStatus) {
    case 'good-law':
      return { tone: 'success' as const, label: 'Good Law' };
    case 'caution':
      return { tone: 'warning' as const, label: 'Caution' };
    case 'negative':
      return { tone: 'danger' as const, label: 'Negative Treatment' };
    default:
      return { tone: undefined, label: 'Unverified' };
  }
}
function authorityRankLabel(authority: DefenseAuthority) {
  switch (authority.bindingRank) {
    case 'enacted-law':
      return 'Enacted law';
    case 'supreme-court':
      return 'U.S. Supreme Court authority';
    case 'selected-court':
      return 'Selected-court authority';
    case 'home-jurisdiction':
      return 'Home-jurisdiction authority';
    case 'persuasive-court':
      return 'Persuasive-court authority';
    default:
      return 'Court weight unverified';
  }
}

function ReviewEditor({
  row,
  onSave,
}: {
  row: DefenseFinding;
  onSave: (review: FindingReview) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <button
        type="button"
        className="o-btn ordin-review-btn"
        onClick={() => setEditing(true)}
      >
        <RsIcon.ShieldCheck />
        Review finding
      </button>
    );
  return (
    <form
      className="ordin-defense-form"
      aria-label="Review finding"
      onSubmit={e => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const field = (name: string) => String(fields.get(name) ?? '').trim();
        const status = field('status') as DefenseFinding['status'];
        onSave({
          status,
          correction: field('correction'),
          reason: field('reason'),
          at: Date.now(),
          ...(status === 'confirmed' &&
          fields.has('lawChecked') &&
          field('instruction') &&
          field('edition')
            ? {
                law: {
                  authorityId: field('authorityId'),
                  edition: field('edition'),
                  instruction: field('instruction'),
                },
              }
            : {}),
        });
        setEditing(false);
      }}
    >
      <label>
        Review status
        <select name="status" defaultValue={row.status}>
          {Object.entries(statuses).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <ReviewLaw row={row} />
      <label className="wide">
        Review reason
        <input name="reason" maxLength={500} />
      </label>
      <label className="wide">
        Counsel correction
        <textarea
          name="correction"
          defaultValue={row.correction}
          maxLength={3500}
          rows={3}
        />
      </label>
      <div className="ordin-defense-actions wide">
        <Button type="submit" variant="primary">
          Save review
        </Button>
        <Button type="button" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
async function downloadPacket(text: string, kind: Kind, project: string) {
  const name = packetFileName(kind, project);
  const saveText = window.ordinDiscovery?.saveText;
  if (saveText) {
    const result = await saveText(name, text).catch(() => undefined);
    if (!result) return 'error';
    if (!result.ok) return 'error';
    return result.value ? 'saved' : 'canceled';
  }
  const url = URL.createObjectURL(
    new Blob([text], { type: 'text/plain;charset=utf-8' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'saved';
}
export function DefenseReview({
  project,
  state,
  update,
  navigate,
  embedded,
  hearing,
  onHearing,
  view: hostedView,
  onView,
}: {
  project: Project;
  /** Shown inside the Review page, which already carries the page heading. */
  embedded?: boolean;
  hearing?: boolean;
  onHearing?: () => void;
  /** The part to show, when the host page keeps it in its address. */
  view?: FindingsView;
  onView?: (view: FindingsView) => void;
} & Pick<SectionPageProps, 'state' | 'update' | 'navigate'>) {
  const dock = useDocumentDock();
  const [ownView, setOwnView] = useState<FindingsView>('list');
  const view = hostedView ?? ownView;
  const setView = (next: FindingsView) => {
    if (onView) onView(next);
    else setOwnView(next);
  };
  const hasSaves = !!(
    project.reviewBookmarks?.length || project.evidenceMarks?.length
  );
  const files = state.files.filter(file => file.projectId === project.id);
  const originals = files.filter(file => file.sourceStatus);
  // Limit per-finding validation to the originals it actually names. Shared
  // source checks still apply, without a full file scan for every finding.
  const byId = new Map(originals.map(file => [file.id, file]));
  const linkedFiles = (row: DefenseFinding) =>
    [row.fileId, row.secondFileId, row.countSource?.fileId].flatMap(id => {
      const file = id && byId.get(id);
      return file ? [file] : [];
    });
  const savedRows = project.findings ?? [];
  const replacedSourceIds = new Set(
    (project.productions ?? []).flatMap(batch =>
      (batch.items ?? []).flatMap((item: { replacesFileId?: string }) =>
        item.replacesFileId ? [item.replacesFileId] : []
      )
    )
  );
  for (const file of files)
    if (file.replacesFileId) replacedSourceIds.add(file.replacesFileId);
  const superseded = (row: DefenseFinding) =>
    [row.fileId, row.secondFileId, row.countSource?.fileId].some(
      id => id && replacedSourceIds.has(id)
    );
  const replacementAffected = savedRows.filter(superseded);
  const rows = savedRows.map(r =>
    superseded(r) ? { ...r, sourceState: 'changed' as const } : r
  );
  const pairs = project.statementPairs ?? [];
  const [adding, setAdding] = useState(false),
    [pairing, setPairing] = useState(false),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState<
      'mine' | 'automatic' | 'all' | DefenseFinding['status']
    >('mine');
  const [inventorySearch, setInventorySearch] = useState(''),
    [since, setSince] = useState('');
  const inventory = files.filter(
    file =>
      file.name.toLowerCase().includes(inventorySearch.trim().toLowerCase()) &&
      (!since || file.updatedAt >= new Date(since + 'T00:00').getTime())
  );
  const inventoryPages = usePagedItems(inventory);
  const [selection, setSelection] = useState<string[]>([]),
    [kind, setKind] = useState<Kind>('hearing');
  const [citationDigests, setCitationDigests] = useState<
    Record<string, string>
  >({});
  const [preview, setPreview] = useState<{
      text: string;
      ids: string;
      kind: Kind;
      pairs: string;
      redactions: number;
    }>(),
    [redactionText, setRedactionText] = useState(''),
    [notice, setNotice] = useState('');
  const motionDraftSync = useExternalText(project.motionDraft ?? '');
  const motionText = motionDraftSync.text;
  const setMotionText = motionDraftSync.setLocal;
  const [motionChecks, setMotionChecks] = useState<MotionDraftCheck[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  // The sentence selected in the motion draft, to find support for.
  const runExport = async (task: () => Promise<void>) => {
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    try {
      await task();
    } finally {
      exportLock.current = false;
      setExporting(false);
    }
  };
  const selected = rows.filter(r => selection.includes(r.id));
  const redactionTerms = parseRedactionTerms(redactionText);
  const basePacket = defensePacket(
    kind,
    selected,
    originals,
    citationDigests,
    pairs
  );
  const appliedPacket = applyPacketRedactions(
    basePacket.text || '',
    redactionTerms
  );
  const packet = {
    ...basePacket,
    text: basePacket.text ? appliedPacket.text : undefined,
    redactionCount: appliedPacket.count,
  };
  const current =
    !!preview &&
    preview.text === packet.text &&
    preview.kind === kind &&
    preview.ids === JSON.stringify(selection) &&
    preview.pairs === JSON.stringify(pairs);
  const term = search.trim().toLowerCase();
  const shown = rows.filter(
    r =>
      (filter === 'mine'
        ? isPersonalFinding(r)
        : filter === 'automatic'
          ? !isPersonalFinding(r)
          : filter === 'all' || r.status === filter) &&
      (!term ||
        [
          r.charge,
          r.element,
          r.observation,
          r.correction,
          r.witness,
          r.locator,
          r.nextStep,
          r.question,
        ].some(v => v?.toLowerCase().includes(term)))
  );
  const findingPages = usePagedItems(shown);
  const record = (change: (previous: DefenseFinding[]) => DefenseFinding[]) => {
    update(previous => ({
      ...previous,
      projects: previous.projects.map(p =>
        p.id === project.id
          ? { ...p, findings: change(p.findings || []), updatedAt: Date.now() }
          : p
      ),
    }));
    setPreview(undefined);
    setNotice('');
  };
  const recordPairs = (
    change: (previous: WitnessStatementPair[]) => WitnessStatementPair[]
  ) => {
    update(previous => ({
      ...previous,
      projects: previous.projects.map(p =>
        p.id === project.id
          ? {
              ...p,
              statementPairs: change(p.statementPairs || []),
              updatedAt: Date.now(),
            }
          : p
      ),
    }));
    setPreview(undefined);
    setNotice('');
  };
  const openSource = (file: LibraryFile, locator?: string) => {
    if (dock) dock.openDocument(file, locator);
    else
      navigate({
        section: 'library',
        projectId: project.id,
        id: file.id,
        locator,
      });
  };
  const packetVerificationFailed = () => {
    setPreview(undefined);
    setNotice(
      'Could not verify the cited originals. Try again before drafting the packet.'
    );
  };
  const recordPacketAudit = async (
    action: 'packet-previewed' | 'packet-exported',
    text: string,
    redactions: number
  ) => {
    const contentDigest = await sha256Hex(text);
    const event = await createAuditEvent(state.auditLog ?? [], {
      action,
      projectId: project.id,
      subject:
        packetNames[kind] +
        ' · ' +
        selection.length +
        (selection.length === 1 ? ' finding · ' : ' findings · ') +
        redactions +
        (redactions === 1 ? ' redaction' : ' redactions'),
      contentDigest,
    });
    update(previous => ({
      ...previous,
      auditLog: [...(previous.auditLog ?? []), event].slice(-1000),
    }));
  };
  const verifyPacket = async (
    action: (digests: Record<string, string>) => void | Promise<void>
  ) => {
    if (verifying) return;
    const cited = originals.filter(file =>
      selected.some(
        row =>
          row.fileId === file.id ||
          row.secondFileId === file.id ||
          row.countSource?.fileId === file.id
      )
    );
    if (!cited.length) {
      await action({});
      return;
    }
    setVerifying(true);
    try {
      const digests: Record<string, string> = {};
      for (const file of cited) {
        const result = await window.ordinDiscovery?.originalDigest?.(
          project.id,
          file.id
        );
        const digest = result?.ok ? result.value : '';
        const changed =
          result?.ok === false && result.originalState === 'changed';
        if (!/^[\da-f]{64}$/.test(digest)) {
          setPreview(undefined);
          setNotice(
            file.name +
              (changed ? ' changed since import.' : ' could not be verified.') +
              ' Resolve the original before including this finding.'
          );
          return;
        }
        digests[file.id] = digest;
      }
      await action(digests);
    } finally {
      setVerifying(false);
    }
  };
  const motionEvidenceIds = (text: string) => [
    ...new Set([...text.matchAll(/\[E:([-\w]+)\]/g)].map(match => match[1])),
  ];
  const verifyMotionOriginals = async (text: string) => {
    const ids = motionEvidenceIds(text);
    const cited = originals.filter(file =>
      rows.some(
        row =>
          ids.includes(row.id) &&
          (row.fileId === file.id ||
            row.secondFileId === file.id ||
            row.countSource?.fileId === file.id)
      )
    );
    const digests: Record<string, string> = {};
    for (const file of cited) {
      try {
        const result = await window.ordinDiscovery?.originalDigest?.(
          project.id,
          file.id
        );
        const digest = result?.ok ? result.value : '';
        if (/^[\da-f]{64}$/.test(digest)) digests[file.id] = digest;
      } catch {
        // A missing digest is reported by motionDraftReview as unverified.
      }
    }
    return digests;
  };
  const recheckMotion = async (text = motionText) => {
    if (verifying) return [] as MotionDraftCheck[];
    setVerifying(true);
    try {
      const digests = await verifyMotionOriginals(text);
      const checks = motionDraftReview(text, rows, originals, digests);
      setMotionChecks(checks);
      const errors = checks.filter(check => check.level === 'error').length;
      const warnings = checks.filter(check => check.level === 'warning').length;
      setNotice(
        errors
          ? 'Motion citation recheck found ' +
              errors +
              ' blocking issue' +
              (errors === 1 ? '' : 's') +
              '.'
          : warnings
            ? 'Motion citation recheck passed with ' +
              warnings +
              ' review warning' +
              (warnings === 1 ? '' : 's') +
              '.'
            : 'Motion citation recheck passed.'
      );
      return checks;
    } finally {
      setVerifying(false);
    }
  };
  const saveMotionDraft = () => {
    if (motionDraftSync.conflict) {
      setNotice('Resolve the phone edit conflict before saving this draft.');
      return;
    }
    update(previous => ({
      ...previous,
      projects: previous.projects.map(item =>
        item.id === project.id
          ? { ...item, motionDraft: motionText, updatedAt: Date.now() }
          : item
      ),
    }));
    setNotice(
      'Motion draft saved for counsel review. It is not a filing-ready document.'
    );
  };
  const counts = {
    blocked: shown.filter(
      row =>
        !row.privateNote &&
        ['changed', 'unavailable'].includes(
          findingSourceState(row, linkedFiles(row))
        )
    ).length,
  };
  const reviewedIds = new Set(
    rows.filter(r => r.status !== 'proposed').map(r => r.fileId)
  );
  const linkedReviewed = files.filter(f => reviewedIds.has(f.id)).length;
  const openLibrary = (
    <button
      type="button"
      className="o-btn"
      onClick={() => navigate({ section: 'library', projectId: project.id })}
    >
      Open Files
      <ArrowRightSmallIcon aria-hidden="true" />
    </button>
  );
  const toggle = (id: string) => {
    setSelection(ids =>
      ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]
    );
    setNotice('');
  };
  const includable =
    view === 'share'
      ? rows.filter(row => canIncludeFinding(row, linkedFiles(row)))
      : [];
  const [pickSearch, setPickSearch] = useState('');
  const pickTerm = pickSearch.trim().toLowerCase();
  const matches = pickTerm
    ? includable.filter(row =>
        [
          row.observation,
          row.correction,
          row.element,
          row.charge,
          row.witness,
          row.question,
          row.locator,
        ].some(text => text?.toLowerCase().includes(pickTerm))
      )
    : includable;
  const pickPages = usePagedItems(matches);
  const available = originals.filter(f => !replacedSourceIds.has(f.id));
  const startAdding = () => {
    setView('list');
    setAdding(true);
  };
  const views: SegOption<FindingsView | 'hearing'>[] = [
    { value: 'list', label: 'Findings and notes' },
    { value: 'charges', label: 'By charge' },
    { value: 'files', label: 'By file' },
    { value: 'witnesses', label: 'Witnesses' },
    ...(onHearing
      ? [{ value: 'hearing' as const, label: 'Hearing preparation' }]
      : []),
    { value: 'share', label: 'Make a document', count: selection.length },
    { value: 'suggestions', label: 'Suggestions' },
  ];
  return (
    <div className="ordin-defense ordin-rs" data-page>
      {!embedded && (
        <PageHeader
          crumbs={[
            {
              label: project.name,
              onClick: () => navigate({ section: 'projects', id: project.id }),
            },
          ]}
          title="My work"
        />
      )}
      <SegTabs
        label="Preparation tools"
        options={views}
        value={hearing ? 'hearing' : view}
        onChange={value =>
          value === 'hearing' ? onHearing?.() : setView(value)
        }
        size="sm"
        idPrefix="odf"
        className="odf-tabs"
      />
      {!hearing && view === 'list' && (
        <header className="odf-top">
          <div className="odf-top-text">
            <h2 className="ok-h2">Notes and findings</h2>
            <p>
              Saved items and notes stay here. Choose which findings go into a
              document.
            </p>
          </div>
          {!adding && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={startAdding}
            >
              <PlusIcon aria-hidden="true" />
              Add a finding
            </button>
          )}
        </header>
      )}
      {!hearing && !!replacementAffected.length && (
        <p role="alert" className="ordin-rs-alert">
          <RsIcon.Alert />
          <span>
            Supplemental production replaced the cited original for{' '}
            {replacementAffected.length}{' '}
            {replacementAffected.length === 1 ? 'finding' : 'findings'}.
            Existing findings still link to the version counsel reviewed;
            compare the replacement before relying on it.
          </span>
        </p>
      )}
      <div
        role={hearing ? undefined : 'tabpanel'}
        hidden={hearing}
        id={hearing ? undefined : 'odf-panel'}
        aria-labelledby={hearing ? undefined : 'odf-tab-' + view}
        className="odf-panel"
      >
        <section
          aria-label="Findings"
          className="odf-view"
          hidden={view !== 'list'}
        >
          {adding && (
            <FindingForm
              key={project.id}
              files={available}
              cancel={() => setAdding(false)}
              save={row => {
                record(previous => [row, ...previous]);
                setAdding(false);
                setFilter('mine');
                setSearch('');
                findingPages.setPage(0);
                setNotice('Finding saved.');
              }}
            />
          )}
          {(!!rows.length || hasSaves) && (
            <div className="ordin-defense-filters ordin-rs-toolbar">
              {!!rows.length && (
                <select
                  aria-label="Show findings"
                  value={filter}
                  onChange={event => {
                    setFilter(event.currentTarget.value as typeof filter);
                    findingPages.setPage(0);
                  }}
                >
                  <option value="mine">My items</option>
                  <option value="all">All findings</option>
                  {(filter === 'automatic' ||
                    rows.some(r => !isPersonalFinding(r))) && (
                    <option value="automatic">Generated with drafts</option>
                  )}
                  <option value="proposed">Proposed</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="disputed">Disputed</option>
                </select>
              )}
              <label className="ordin-rs-search">
                <span className="o-visually-hidden">Search findings</span>
                <RsIcon.Search />
                <input
                  type="search"
                  placeholder={
                    filter === 'mine'
                      ? 'Find notes, quotes and findings'
                      : 'Search findings'
                  }
                  value={search}
                  onChange={e => {
                    setSearch(e.currentTarget.value);
                    findingPages.setPage(0);
                  }}
                />
              </label>
            </div>
          )}
          {hasSaves && filter === 'mine' && (
            <ReviewSaves
              key={project.id + ':' + term}
              project={project}
              update={update}
              files={files}
              replaced={replacedSourceIds}
              open={openSource}
              term={term}
            />
          )}
          {!!counts.blocked && (
            <p className="ok-note" data-tone="warning">
              <RsIcon.Alert />
              <span>
                <strong>
                  {counts.blocked === 1
                    ? '1 finding points to a file that changed or is missing'
                    : counts.blocked +
                      ' findings point to a file that changed or is missing'}
                </strong>
                Check the file in Files before you rely on{' '}
                {counts.blocked === 1 ? 'it' : 'them'}.
              </span>
            </p>
          )}
          {!shown.length ? (
            filter === 'mine' && hasSaves ? null : filter !== 'mine' || term ? (
              <p className="ordin-rs-quiet">No findings match.</p>
            ) : (
              !adding && (
                <EmptyState icon={<RsIcon.Scale />} title="No saved work yet">
                  <p>
                    Save an item from the brief, mark a passage in Files or add
                    a finding here.
                  </p>
                </EmptyState>
              )
            )
          ) : (
            <ol className="ordin-defense-findings">
              {findingPages.visible.map(row => {
                const file = files.find(f => f.id === row.fileId);
                const secondFile = files.find(f => f.id === row.secondFileId);
                const sourceState = findingSourceState(row, originals);
                const canInclude = canIncludeFinding(row, originals);
                return (
                  <li key={row.id}>
                    <article
                      aria-label={[row.charge, findingTitle(row)]
                        .filter(Boolean)
                        .join(' · ')}
                      className="ordin-finding"
                      data-status={row.status}
                      data-source={sourceState}
                      data-private={row.privateNote ? '' : undefined}
                      data-selected={
                        selection.includes(row.id) ? '' : undefined
                      }
                    >
                      <header className="ordin-finding-head">
                        <div className="ordin-finding-title">
                          {row.charge && (
                            <p className="ordin-finding-charge">{row.charge}</p>
                          )}
                          <h3>{findingTitle(row)}</h3>
                        </div>
                        <div className="ordin-finding-pills">
                          <ReviewPill status={row.status} />
                          <SourcePill state={sourceState} />
                          {row.privateNote && (
                            <StatusPill
                              className="ordin-rs-private-pill"
                              icon={<RsIcon.Lock />}
                            >
                              Private note
                            </StatusPill>
                          )}
                        </div>
                      </header>
                      <div className="ordin-finding-what">
                        <p className="ordin-finding-label">
                          {row.correction
                            ? 'What was first noted'
                            : 'What you noticed'}
                        </p>
                        <blockquote
                          className="ordin-finding-quote"
                          data-superseded={row.correction ? '' : undefined}
                        >
                          {row.observation}
                        </blockquote>
                        {row.correction && (
                          <div className="ordin-finding-correction">
                            <p className="ordin-finding-label">
                              <RsIcon.ShieldCheck />
                              Corrected by counsel
                            </p>
                            <p>{row.correction}</p>
                          </div>
                        )}
                      </div>
                      <dl className="ordin-finding-body">
                        <div>
                          <dt>
                            {row.secondFileId
                              ? 'First place it comes from'
                              : 'Where it comes from'}
                          </dt>
                          <dd>
                            {sourceState === 'changed' ? (
                              <SourceBlocked>
                                The file changed since this was written
                              </SourceBlocked>
                            ) : sourceState === 'unavailable' ? (
                              <SourceBlocked>The file is missing</SourceBlocked>
                            ) : file ? (
                              <SourceChip
                                name={file.name}
                                locator={row.locator}
                                onOpen={() => openSource(file, row.locator)}
                              />
                            ) : row.fileId ? (
                              <SourceBlocked>The file is missing</SourceBlocked>
                            ) : (
                              <span className="ordin-rs-quiet">
                                No file linked yet
                              </span>
                            )}
                          </dd>
                        </div>
                        {row.secondFileId && (
                          <>
                            <div>
                              <dt>Second place it comes from</dt>
                              <dd>
                                {sourceState === 'current' && secondFile ? (
                                  <SourceChip
                                    name={secondFile.name}
                                    locator={row.secondLocator}
                                    onOpen={() =>
                                      openSource(
                                        secondFile,
                                        row.secondLocator ?? ''
                                      )
                                    }
                                  />
                                ) : (
                                  <SourceBlocked>
                                    The file is missing
                                  </SourceBlocked>
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt>What the second file says</dt>
                              <dd className="ordin-finding-quote">
                                {row.secondObservation}
                              </dd>
                            </div>
                            <div>
                              <dt>Check before use</dt>
                              <dd>
                                Ordin suggested that these two files do not
                                agree. Read both before you use this.
                              </dd>
                            </div>
                          </>
                        )}
                        <div>
                          <dt>Which way it points</dt>
                          <dd>{directions[row.direction]}</dd>
                        </div>
                        {row.witness && (
                          <div>
                            <dt>Witness</dt>
                            <dd>{row.witness}</dd>
                          </div>
                        )}
                        {row.question && (
                          <div>
                            <dt>Question answered</dt>
                            <dd>{row.question}</dd>
                          </div>
                        )}
                        {row.nextStep && (
                          <div>
                            <dt>Next step</dt>
                            <dd>{row.nextStep}</dd>
                          </div>
                        )}
                      </dl>
                      {!!row.authorities?.length && (
                        <section
                          aria-label="Legal authorities for this issue"
                          className="ordin-finding-authorities"
                        >
                          <h4>Legal authorities</h4>
                          {row.authorities.map(authority => (
                            <article
                              key={authority.id}
                              className="ordin-authority"
                              data-posture={authority.posture}
                            >
                              <p className="ordin-authority-cite">
                                <StatusPill
                                  tone={
                                    authority.posture === 'adverse'
                                      ? 'warning'
                                      : 'accent'
                                  }
                                >
                                  {authority.posture === 'adverse'
                                    ? 'Adverse'
                                    : 'Supporting'}
                                </StatusPill>
                                <StatusPill
                                  tone={
                                    authority.weight === 'unverified'
                                      ? undefined
                                      : 'info'
                                  }
                                >
                                  {authority.weight === 'unverified'
                                    ? 'weight not verified'
                                    : authority.weight}
                                </StatusPill>
                                <StatusPill
                                  tone={authorityTreatmentBadge(authority).tone}
                                >
                                  {authorityTreatmentBadge(authority).label}
                                </StatusPill>
                                <StatusPill tone="info">
                                  {authorityRankLabel(authority)}
                                </StatusPill>
                                <strong>{authority.citation}</strong>
                              </p>
                              <p>
                                {authority.court ||
                                  'Court/jurisdiction not verified'}{' '}
                                · {authority.date || 'date not verified'} ·{' '}
                                {authority.treatment ||
                                  'treatment unverified — no current-law check performed'}
                              </p>
                              <p>
                                Pinpoint:{' '}
                                {authority.pinpoint ||
                                  'unverified legal locator'}{' '}
                                · source part:{' '}
                                {authority.sourcePart === 'unverified' ||
                                !authority.sourcePart
                                  ? 'unverified'
                                  : authority.sourcePart.replace('_', ' ')}
                                {authority.edition
                                  ? ' · ' + authority.edition
                                  : ''}
                              </p>
                              {authority.holding && (
                                <p>
                                  <strong>Key holding:</strong>{' '}
                                  {authority.holding}
                                </p>
                              )}
                              {!!authority.topics?.length && (
                                <p className="ordin-authority-topics">
                                  {authority.topics.map(topic => (
                                    <span key={topic}>{topic}</span>
                                  ))}
                                </p>
                              )}
                              <blockquote>{authority.passage}</blockquote>
                              {window.ordinResearch && (
                                <Button
                                  variant="plain"
                                  onClick={() => {
                                    window.ordinResearch
                                      ?.openSource(authorityOpenUrl(authority))
                                      .then(result => {
                                        if (!result.ok)
                                          setNotice(
                                            result.error ||
                                              'The authority source could not be opened.'
                                          );
                                      })
                                      .catch(() =>
                                        setNotice(
                                          'The authority source could not be opened.'
                                        )
                                      );
                                  }}
                                >
                                  Open authority at pinpoint
                                </Button>
                              )}
                            </article>
                          ))}
                        </section>
                      )}
                      {!!row.history?.length && (
                        <details>
                          <summary>
                            Review history ({row.history.length})
                          </summary>
                          {row.history.map((review, index) => (
                            <p key={index}>
                              {new Date(review.at).toLocaleString()} ·{' '}
                              {statuses[review.status]}{' '}
                              {review.reason && '· ' + review.reason}{' '}
                              {review.correction && '· ' + review.correction}
                            </p>
                          ))}
                        </details>
                      )}
                      <div className="ordin-finding-foot">
                        {canInclude ? (
                          <label className="ordin-defense-check ordin-finding-include">
                            <input
                              type="checkbox"
                              checked={selection.includes(row.id)}
                              onChange={() => toggle(row.id)}
                            />
                            Select this finding
                          </label>
                        ) : (
                          <p
                            className="ordin-finding-blocked"
                            data-reason={row.privateNote ? 'private' : 'source'}
                          >
                            {row.privateNote ? (
                              <RsIcon.Lock />
                            ) : (
                              <RsIcon.Alert />
                            )}
                            <span>
                              <strong>Cannot go into a document.</strong>{' '}
                              {row.privateNote
                                ? 'Private notes never leave this list.'
                                : sourceState === 'changed'
                                  ? 'The file no longer matches the version that was reviewed. Check it in Files first.'
                                  : 'The file cannot be opened. Find it again in Files first.'}
                            </span>
                          </p>
                        )}
                        <ReviewEditor
                          key={JSON.stringify([row.status, row.correction])}
                          row={row}
                          onSave={review => {
                            record(previous =>
                              previous.map(r =>
                                r.id === row.id
                                  ? {
                                      ...r,
                                      status: review.status,
                                      correction: review.correction,
                                      history: [...(r.history ?? []), review],
                                    }
                                  : r
                              )
                            );
                            setNotice('Review saved.');
                          }}
                        />
                      </div>
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
          <FilePager
            label="Findings"
            total={shown.length}
            page={findingPages.page}
            setPage={findingPages.setPage}
          />
          {selection.length > 0 && (
            <div className="odf-selected">
              <strong data-tnum>
                {selection.length}{' '}
                {selection.length === 1 ? 'finding' : 'findings'} selected
              </strong>
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                onClick={() => setView('share')}
              >
                Make a document
              </button>
              {selection.length === 2 && (
                <button
                  type="button"
                  className="o-btn"
                  onClick={() => setView('witnesses')}
                >
                  Compare as two accounts
                </button>
              )}
              <button
                type="button"
                className="o-btn"
                data-variant="ghost"
                onClick={() => {
                  setSelection([]);
                  setPreview(undefined);
                  setNotice('');
                }}
              >
                Clear
              </button>
            </div>
          )}
        </section>
        <div className="odf-view" hidden={view !== 'suggestions'}>
          {view === 'suggestions' && (
            <DefenseIssueSpotter
              project={project}
              state={state}
              navigate={navigate}
              update={update}
            />
          )}
        </div>
        <section
          aria-label="Findings by charge"
          className="odf-view"
          hidden={view !== 'charges'}
        >
          <ViewHead
            title="Findings by charge"
            description={
              <p>
                For each charge, what supports it and what undercuts it, built
                from your findings.
              </p>
            }
          />
          <CountAnalysisView
            rows={rows}
            files={available}
            open={openSource}
            active={view === 'charges'}
          />
        </section>
        <section
          aria-label="Discovery inventory"
          className="odf-view ordin-defense-inventory"
          hidden={view !== 'files'}
        >
          <ViewHead
            title="Findings by file"
            description={
              <p>
                Every file in this case and how many findings point to it. A
                file with none may be one you have not gone through yet.
              </p>
            }
            action={
              !!files.length && (
                <div className="ordin-defense-progress">
                  <p>
                    {linkedReviewed} of {files.length} files linked to a
                    reviewed finding
                  </p>
                  <span
                    className="ordin-rs-meter"
                    aria-hidden="true"
                    style={{
                      ['--value' as string]: String(
                        linkedReviewed / files.length
                      ),
                    }}
                  />
                </div>
              )
            }
          />
          {!files.length ? (
            <RsEmpty icon={<RsIcon.Doc />} title="No files in this case yet">
              <p>Add the case files first. They will be listed here.</p>
              {openLibrary}
            </RsEmpty>
          ) : (
            <>
              <div className="ordin-defense-filters ordin-defense-inventory-tools ordin-rs-toolbar">
                <label className="ordin-rs-search">
                  <span className="o-visually-hidden">Find a file</span>
                  <RsIcon.Search />
                  <input
                    type="search"
                    placeholder="Find a file"
                    value={inventorySearch}
                    onChange={e => {
                      setInventorySearch(e.currentTarget.value);
                      inventoryPages.setPage(0);
                    }}
                  />
                </label>
                <label className="ordin-rs-inline-field ordin-defense-since">
                  Changed since
                  <input
                    type="date"
                    value={since}
                    data-empty={since ? undefined : ''}
                    onChange={e => {
                      setSince(e.currentTarget.value);
                      inventoryPages.setPage(0);
                    }}
                  />
                </label>
                <span className="ordin-defense-tools-end">{openLibrary}</span>
              </div>
              {!inventory.length && (
                <p className="ordin-rs-quiet">No files match.</p>
              )}
              <ul className="ordin-defense-list">
                {inventoryPages.visible.map(file => {
                  const findings = rows.filter(r => r.fileId === file.id);
                  return (
                    <li key={file.id}>
                      <FileGlyph name={file.name} />
                      <button
                        type="button"
                        className="ordin-defense-file"
                        onClick={() => openSource(file)}
                      >
                        {file.name}
                      </button>
                      <span>
                        {fileReadiness(file).label} ·{' '}
                        {dateLabel(file.updatedAt)}
                      </span>
                      <span
                        className="ordin-defense-file-count"
                        data-empty={findings.length ? undefined : ''}
                      >
                        {findings.length
                          ? findings.length +
                            (findings.length === 1 ? ' finding' : ' findings')
                          : 'No findings'}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <FilePager
                label="Discovery inventory"
                total={inventory.length}
                page={inventoryPages.page}
                setPage={inventoryPages.setPage}
              />
            </>
          )}
        </section>
        <section
          aria-label="Witness statement comparisons"
          className="odf-view ordin-casebook"
          hidden={view !== 'witnesses'}
        >
          <ViewHead
            title="Witness comparisons"
            description={
              <>
                <p>
                  Two things the same witness said, side by side. You decide
                  whether they conflict. A conflict you confirm is added to the
                  witness questions in Hearing.
                </p>
                <p className="ordin-rs-fineprint">
                  Classifications are counsel’s assessments, not independent
                  factual verification by Ordin.
                  <InfoTip label="About witness comparisons">
                    Save an earlier and a later account once, keep where each
                    one comes from, and reuse a conflict you have assessed in
                    the witness examination outline. Ordin keeps the exact words
                    and their places in the files.
                  </InfoTip>
                </p>
              </>
            }
            action={
              <Button
                variant={selection.length === 2 ? 'primary' : 'secondary'}
                disabled={selection.length !== 2}
                title={
                  selection.length === 2
                    ? undefined
                    : 'Select two findings from the same witness first'
                }
                onClick={() => {
                  if (selected.length !== 2) return;
                  const [first, second] = selected;
                  const sameIds = new Set([first.id, second.id]);
                  if (
                    pairs.some(
                      pair =>
                        sameIds.has(pair.priorFindingId) &&
                        sameIds.has(pair.laterFindingId)
                    )
                  ) {
                    setNotice(
                      'These accounts already have a saved comparison.'
                    );
                    return;
                  }
                  if (
                    !first.witness.trim() ||
                    first.witness.trim() !== second.witness.trim()
                  ) {
                    setNotice(
                      'Select two findings that name the same witness and each have a file.'
                    );
                    return;
                  }
                  if (
                    [first, second].some(
                      row =>
                        !row.fileId ||
                        findingSourceState(row, originals) !== 'current'
                    )
                  ) {
                    setNotice(
                      'Both findings need a file that has not changed or gone missing.'
                    );
                    return;
                  }
                  setNotice('');
                  setPairing(true);
                }}
              >
                Pair selected accounts
              </Button>
            }
          />
          {pairing && selected.length === 2 && (
            <StatementPairForm
              first={selected[0]}
              second={selected[1]}
              files={originals}
              cancel={() => setPairing(false)}
              save={(priorFindingId, laterFindingId, assessment, reason) => {
                const now = Date.now();
                const pair: WitnessStatementPair = {
                  id: crypto.randomUUID(),
                  witness: selected[0].witness.trim(),
                  priorFindingId,
                  laterFindingId,
                  assessment,
                  reason,
                  createdAt: now,
                  updatedAt: now,
                  reviews: [{ assessment, reason, reviewedAt: now }],
                };
                recordPairs(previous => [pair, ...previous]);
                setPairing(false);
                setNotice(
                  assessment === 'contradiction'
                    ? 'Comparison saved. Preview the witness examination outline with the same two findings selected.'
                    : 'Lookalike lead dismissed with counsel’s reason saved.'
                );
              }}
            />
          )}
          {selection.length !== 2 && (
            <p className="ok-note">
              <RsIcon.Compare />
              <span>
                <strong>To compare two accounts</strong>
                In Findings, select two findings from the same witness. Then
                come back here and choose Pair selected accounts.
              </span>
              <button
                type="button"
                className="o-btn"
                onClick={() => setView('list')}
              >
                Go to Findings
              </button>
            </p>
          )}
          {!pairs.length ? (
            <RsEmpty
              icon={<RsIcon.Compare />}
              title="No witness comparisons yet"
            >
              <p>
                When a witness says one thing in a report and another on a
                recording, save both as findings and pair them here.
              </p>
            </RsEmpty>
          ) : (
            <ol className="ordin-casebook-list">
              {pairs.map(pair => {
                const prior = rows.find(row => row.id === pair.priorFindingId);
                const later = rows.find(row => row.id === pair.laterFindingId);
                const contradiction = pair.assessment === 'contradiction';
                return (
                  <li key={pair.id}>
                    <article
                      aria-label={pair.witness + ' account comparison'}
                      className="ordin-pair"
                      data-assessment={pair.assessment}
                    >
                      <header className="ordin-pair-head">
                        <div>
                          <h3>
                            <RsIcon.User />
                            {pair.witness}
                          </h3>
                          <p>
                            {contradiction
                              ? 'In the examination outline'
                              : 'Lead dismissed by counsel'}
                            {' · '}Reviewed {pair.reviews.length}{' '}
                            {pair.reviews.length === 1 ? 'time' : 'times'}
                          </p>
                        </div>
                        <StatusPill
                          tone={contradiction ? 'danger' : undefined}
                          icon={
                            contradiction ? <RsIcon.Alert /> : <RsIcon.Check />
                          }
                          className="ordin-pair-assessment"
                        >
                          {statementAssessments[pair.assessment]}
                        </StatusPill>
                      </header>
                      <div className="ordin-pair-sides">
                        {(
                          [
                            ['Prior account', prior, 'A'],
                            ['Later account', later, 'B'],
                          ] as const
                        ).map(([label, row, mark]) => {
                          if (!row)
                            return (
                              <p key={label} className="ordin-pair-side">
                                {label}: finding unavailable
                              </p>
                            );
                          const file = files.find(f => f.id === row.fileId);
                          const currentSource =
                            file &&
                            findingSourceState(row, originals) === 'current';
                          return (
                            <dl key={label} className="ordin-pair-side">
                              <dt className="ordin-pair-label">
                                <span
                                  className="ordin-pair-mark"
                                  aria-hidden="true"
                                >
                                  {mark}
                                </span>
                                {label}
                              </dt>
                              <dd className="ordin-pair-quote">
                                {row.observation}
                              </dd>
                              <dt>Question answered</dt>
                              <dd>{row.question || 'Not recorded'}</dd>
                              <dt>Where it comes from</dt>
                              <dd>
                                {file && currentSource ? (
                                  <SourceChip
                                    name={file.name}
                                    locator={row.locator}
                                    onOpen={() => openSource(file, row.locator)}
                                  />
                                ) : (
                                  <SourceBlocked>
                                    Source unavailable
                                  </SourceBlocked>
                                )}
                              </dd>
                            </dl>
                          );
                        })}
                      </div>
                      {pair.reason && (
                        <dl className="ordin-pair-reason">
                          <dt>Counsel reason or examination note</dt>
                          <dd>{pair.reason}</dd>
                        </dl>
                      )}
                      <div className="ordin-pair-foot">
                        {pair.reviews.length > 1 && (
                          <details className="ordin-rs-history">
                            <summary>Review history</summary>
                            <ol>
                              {pair.reviews.map((review, index) => (
                                <li key={review.reviewedAt + '-' + index}>
                                  <time data-tnum>
                                    {dateLabel(review.reviewedAt)}
                                  </time>{' '}
                                  · {statementAssessments[review.assessment]}
                                  {review.reason ? ' · ' + review.reason : ''}
                                </li>
                              ))}
                            </ol>
                          </details>
                        )}
                        <PairReviewEditor
                          key={JSON.stringify([
                            pair.assessment,
                            pair.reason,
                            pair.reviews.length,
                          ])}
                          pair={pair}
                          save={(assessment, reason) => {
                            const now = Date.now();
                            recordPairs(previous =>
                              previous.map(saved =>
                                saved.id === pair.id
                                  ? {
                                      ...saved,
                                      assessment,
                                      reason,
                                      updatedAt: now,
                                      reviews: [
                                        ...saved.reviews,
                                        { assessment, reason, reviewedAt: now },
                                      ],
                                    }
                                  : saved
                              )
                            );
                            setNotice('Comparison review saved.');
                          }}
                        />
                      </div>
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
        <section
          aria-label="Draft packet"
          className="odf-view ordin-packet"
          hidden={view !== 'share'}
        >
          <ViewHead
            title="Make a document"
            description={
              <p>
                Turn the findings you choose into a draft you can save: a
                hearing packet, a motion draft, a witness outline or a discovery
                request. You see the exact text before anything is saved.
              </p>
            }
          />
          <ol className="ordin-packet-steps">
            <li className="ordin-packet-step">
              <span className="ordin-packet-num" aria-hidden="true">
                1
              </span>
              <div className="ordin-packet-step-body">
                <h3>Choose the findings to include</h3>
                {includable.length ? (
                  <>
                    {(pickSearch ||
                      pickPages.visible.length < includable.length) && (
                      <input
                        type="search"
                        aria-label="Search available findings"
                        placeholder="Find by charge, witness or wording"
                        value={pickSearch}
                        onChange={e => {
                          setPickSearch(e.currentTarget.value);
                          pickPages.setPage(0);
                        }}
                      />
                    )}
                    {!matches.length && (
                      <p className="ordin-rs-quiet">No findings match.</p>
                    )}
                    <ul className="odf-pick">
                      {pickPages.visible.map(row => (
                        <li key={row.id}>
                          <label>
                            <input
                              type="checkbox"
                              checked={selection.includes(row.id)}
                              onChange={() => toggle(row.id)}
                            />
                            <span>
                              <strong>{findingTitle(row)}</strong>
                              <small>
                                {row.charge && row.charge + ' · '}
                                {statuses[row.status]}
                              </small>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    <FilePager
                      label="Available findings"
                      total={matches.length}
                      page={pickPages.page}
                      setPage={pickPages.setPage}
                    />
                  </>
                ) : (
                  <p className="ordin-rs-hint">
                    {rows.length
                      ? 'None of your findings can be included yet.'
                      : 'You have no findings yet. Add one in Findings first.'}
                  </p>
                )}
                {view === 'share' && rows.length > includable.length && (
                  <p className="ordin-rs-fineprint">
                    {rows.length - includable.length} not listed: private notes
                    are never included, and a finding whose file changed or is
                    missing has to be fixed first.
                  </p>
                )}
              </div>
            </li>
            <li className="ordin-packet-step">
              <span className="ordin-packet-num" aria-hidden="true">
                2
              </span>
              <div className="ordin-packet-step-body ordin-packet-config">
                <h3>Choose the kind of document</h3>
                <label>
                  Document
                  <select
                    value={kind}
                    onChange={e => {
                      setKind(e.currentTarget.value as Kind);
                      setNotice('');
                    }}
                  >
                    {Object.entries(packetNames).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Redact exact phrases from this export, one per line
                  <textarea
                    rows={3}
                    value={redactionText}
                    onChange={e => {
                      setRedactionText(e.currentTarget.value);
                      setPreview(undefined);
                    }}
                    placeholder="Example: confidential witness name"
                  />
                </label>
                <p className="ordin-rs-fineprint ordin-packet-boundary">
                  <RsIcon.Lock />
                  Those phrases are blacked out before you see the preview.
                  Private notes and findings you did not choose are never
                  included.
                </p>
              </div>
            </li>
            <li className="ordin-packet-step">
              <span className="ordin-packet-num" aria-hidden="true">
                3
              </span>
              <div className="ordin-packet-step-body">
                <h3>Check the exact text, then save it</h3>
                <div className="ordin-defense-actions">
                  <Button
                    variant="primary"
                    disabled={!selection.length || verifying || exporting}
                    onClick={() => {
                      if (!packet.text) {
                        setNotice(
                          packet.error || 'Check the findings you chose.'
                        );
                        setPreview(undefined);
                        return;
                      }
                      verifyPacket(async digests => {
                        const verifiedDigests = {
                          ...citationDigests,
                          ...digests,
                        };
                        const verified = defensePacket(
                          kind,
                          selected,
                          originals,
                          verifiedDigests,
                          pairs
                        );
                        if (!verified.text) {
                          setNotice(
                            verified.error || 'Check the selected findings.'
                          );
                          setPreview(undefined);
                          return;
                        }
                        const protectedText = applyPacketRedactions(
                          verified.text,
                          redactionTerms
                        );
                        setCitationDigests(verifiedDigests);
                        try {
                          await recordPacketAudit(
                            'packet-previewed',
                            protectedText.text,
                            protectedText.count
                          );
                          setPreview({
                            text: protectedText.text,
                            ids: JSON.stringify(selection),
                            kind,
                            pairs: JSON.stringify(pairs),
                            redactions: protectedText.count,
                          });
                          if (kind === 'motion') {
                            setMotionText(protectedText.text);
                            setMotionChecks([]);
                          }
                          setNotice('');
                        } catch {
                          setPreview(undefined);
                          setNotice(
                            'Could not append the local export audit record. Preview stopped.'
                          );
                        }
                      }).catch(packetVerificationFailed);
                    }}
                  >
                    {verifying && (
                      <span className="o-spinner" aria-hidden="true" />
                    )}
                    Preview {selected.length} selected
                  </Button>
                  {selection.length > 0 && (
                    <Button
                      variant="plain"
                      onClick={() => {
                        setSelection([]);
                        setPreview(undefined);
                        setNotice('');
                      }}
                    >
                      Clear selection
                    </Button>
                  )}
                </div>
                {current && preview && kind !== 'motion' && (
                  <div className="ordin-packet-preview">
                    <div className="ordin-packet-preview-bar">
                      <p role="note">
                        Exact recipient preview · {preview.redactions}{' '}
                        {preview.redactions === 1 ? 'redaction' : 'redactions'}{' '}
                        applied.
                      </p>
                      <Button
                        variant="primary"
                        disabled={verifying || exporting}
                        onClick={() => {
                          runExport(() =>
                            verifyPacket(async () => {
                              const result = await downloadPacket(
                                preview.text,
                                kind,
                                project.name
                              );
                              if (result === 'error')
                                setNotice(
                                  'The packet draft could not be saved.'
                                );
                              else if (result === 'canceled')
                                setNotice('Packet download canceled.');
                              else {
                                try {
                                  await recordPacketAudit(
                                    'packet-exported',
                                    preview.text,
                                    preview.redactions
                                  );
                                  setNotice('Packet draft saved.');
                                } catch {
                                  setNotice(
                                    'The packet draft saved, but Ordin could not append the local export audit record.'
                                  );
                                }
                              }
                            }).catch(packetVerificationFailed)
                          ).catch(() =>
                            setNotice('The packet draft could not be saved.')
                          );
                        }}
                      >
                        Download packet draft
                      </Button>
                    </div>
                    <pre aria-label="Packet preview">{preview.text}</pre>
                  </div>
                )}
                {kind === 'motion' &&
                  (motionText.trim() ||
                    motionDraftSync.conflict ||
                    project.motionDraft) && (
                    <div className="ordin-packet-motion">
                      <p className="ordin-packet-draft-note">
                        <StatusPill tone="warning" icon={<RsIcon.Clock />}>
                          Counsel-review draft
                        </StatusPill>
                        <span>
                          Not filing-ready. Keep the [E:…] and [A:…] keys while
                          you edit.
                        </span>
                        <InfoTip label="About citation keys">
                          Internal [E:…] and [A:…] citation keys let Ordin
                          recheck the evidence and authority. Remove them only
                          after counsel verifies and adapts the draft outside
                          this workspace.
                        </InfoTip>
                      </p>
                      {motionDraftSync.conflict && (
                        <div className="ordin-sync-conflict" role="alert">
                          <strong>Phone edit needs review</strong>
                          <p>
                            The phone changed this motion draft while you had
                            unsaved desktop edits. Nothing was overwritten;
                            choose how to continue before saving.
                          </p>
                          <details>
                            <summary>Show phone version</summary>
                            <pre>{motionDraftSync.conflict.remote}</pre>
                          </details>
                          <div className="ordin-sync-conflict-actions">
                            <Button
                              variant="primary"
                              onClick={() => {
                                motionDraftSync.useRemote();
                                setMotionChecks([]);
                                setNotice(
                                  'Phone edit loaded into the draft editor.'
                                );
                              }}
                            >
                              Use phone edit
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => {
                                motionDraftSync.keepBoth();
                                setMotionChecks([]);
                                setNotice(
                                  'Both versions are in the editor. Review the merged text, then save it.'
                                );
                              }}
                            >
                              Keep both in editor
                            </Button>
                            <Button
                              variant="plain"
                              onClick={() => {
                                motionDraftSync.keepLocal();
                                setNotice(
                                  'Desktop edits kept. Saving will replace the phone edit.'
                                );
                              }}
                            >
                              Keep desktop edits
                            </Button>
                          </div>
                        </div>
                      )}
                      <textarea
                        aria-label="Editable motion draft"
                        className="ordin-packet-paper"
                        rows={24}
                        value={motionText}
                        onChange={event => {
                          setMotionText(event.currentTarget.value);
                          setMotionChecks([]);
                        }}
                      />
                      <div className="ordin-defense-actions">
                        <Button
                          disabled={!!motionDraftSync.conflict}
                          onClick={saveMotionDraft}
                        >
                          Save motion draft
                        </Button>
                        <Button
                          variant="plain"
                          disabled={verifying}
                          onClick={() => void recheckMotion()}
                        >
                          Recheck citations and review items
                        </Button>
                        <Button
                          variant="primary"
                          disabled={verifying || exporting}
                          onClick={() => {
                            runExport(async () => {
                              const recipientText = applyPacketRedactions(
                                motionText,
                                redactionTerms
                              );
                              const checks = await recheckMotion(
                                recipientText.text
                              );
                              if (checks.some(check => check.level === 'error'))
                                return;
                              const result = await downloadPacket(
                                recipientText.text,
                                kind,
                                project.name
                              ).catch(() => 'error');
                              if (result === 'error')
                                setNotice(
                                  'The motion draft could not be saved.'
                                );
                              else if (result === 'canceled')
                                setNotice('Motion download canceled.');
                              else {
                                try {
                                  await recordPacketAudit(
                                    'packet-exported',
                                    recipientText.text,
                                    recipientText.count
                                  );
                                  setNotice('Motion draft saved.');
                                } catch {
                                  setNotice(
                                    'The motion draft saved, but Ordin could not append the local export audit record.'
                                  );
                                }
                              }
                            }).catch(() =>
                              setNotice(
                                'The motion citations could not be rechecked.'
                              )
                            );
                          }}
                        >
                          Download motion draft
                        </Button>
                      </div>
                      {!!motionChecks.length && (
                        <ul
                          aria-label="Motion citation recheck"
                          className="ordin-packet-checks"
                        >
                          {motionChecks.map((check, index) => (
                            <li key={index} data-level={check.level}>
                              {check.level === 'pass' ? (
                                <RsIcon.Check />
                              ) : check.level === 'warning' ? (
                                <RsIcon.Clock />
                              ) : (
                                <RsIcon.Alert />
                              )}
                              <span>
                                {check.level === 'pass'
                                  ? 'Passed'
                                  : check.level === 'warning'
                                    ? 'Review warning'
                                    : 'Blocking issue'}
                                : {check.text}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
              </div>
            </li>
          </ol>
        </section>
      </div>
      {!hearing && notice && (
        <p role="status" className="ordin-rs-toast">
          {notice}
        </p>
      )}
    </div>
  );
}

/** The heading of one part of My findings. */
function ViewHead({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="ordin-rs-head">
      <div className="ordin-rs-head-text">
        <h3>{title}</h3>
        {description}
      </div>
      {action && <div className="ordin-rs-head-actions">{action}</div>}
    </header>
  );
}
