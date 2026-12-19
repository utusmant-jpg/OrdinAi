import { createHash } from 'node:crypto';

import {
  applyPacketRedactions,
  type DefenseFinding,
  defensePacket,
  motionDraftReview,
  packetFileName,
  packetNames,
  parseRedactionTerms,
  validFinding,
  validStatementPair,
  type WitnessStatementPair,
} from '../../shared/ordin-drafting';
import { OriginalError } from '../discovery/original';
import type { DiscoveryStore } from '../discovery/store';
import { badRequest, CompanionHttpError } from './http';
import { unicodeLength } from './unicode';

type Row = Record<string, unknown>;
export type DraftPacketKind = keyof typeof packetNames;

function records(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter(
        row => row !== null && typeof row === 'object' && !Array.isArray(row)
      )
    : [];
}
function text(value: unknown, label: string, max: number, required = true) {
  if (
    typeof value !== 'string' ||
    (required && !value.trim()) ||
    unicodeLength(value) > max
  )
    throw badRequest(`${label} must be a string of at most ${max} characters.`);
  return value;
}
export function draftPacketKind(value: unknown): DraftPacketKind {
  if (!Object.keys(packetNames).includes(String(value)))
    throw badRequest('kind must be discovery, witness, hearing, or motion.');
  return String(value) as DraftPacketKind;
}
export function draftPacketFindingIds(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 200)
    throw badRequest('findingIds must contain 1 through 200 finding ids.');
  const ids = value.map((id, index) =>
    text(id, `findingIds[${index}]`, 128).trim()
  );
  if (new Set(ids).size !== ids.length)
    throw badRequest('findingIds must not contain duplicates.');
  return ids;
}
export function draftRedactionText(value: unknown) {
  if (value === undefined || value === null) return '';
  return text(value, 'redactions', 100000, false);
}
export function draftMotionText(value: unknown) {
  if (value === undefined || value === null) return undefined;
  return text(value, 'text', 500000, false);
}
function normalizedFinding(row: Row) {
  const candidate = {
    correction: '',
    witness: '',
    nextStep: '',
    locator: '',
    privateNote: false,
    ...row,
  };
  return validFinding(candidate) ? candidate : undefined;
}
export function draftingProject(project: Row) {
  const superseded = new Set(
    records(project.productions).flatMap(batch =>
      records(batch.items)
        .map(item => item.replacesFileId)
        .filter(id => typeof id === 'string')
    )
  );
  const findings = records(project.findings)
    .map(normalizedFinding)
    .filter((row): row is NonNullable<typeof row> => !!row)
    .map(row =>
      [row.fileId, row.secondFileId, row.countSource?.fileId].some(
        id => !!id && superseded.has(id)
      )
        ? { ...row, sourceState: 'changed' as const }
        : row
    );
  const statementPairs = records(project.statementPairs).filter(
    validStatementPair
  );
  return { findings, statementPairs };
}
export function draftingOriginals(state: Row, projectId: string) {
  return records(state.files).filter(
    file =>
      file.projectId === projectId &&
      typeof file.id === 'string' &&
      typeof file.name === 'string' &&
      !!file.sourceStatus
  ) as { id: string; name: string }[];
}
export function selectDraftFindings(project: Row, findingIds: string[]) {
  const { findings } = draftingProject(project);
  const selected = findings.filter(row => findingIds.includes(row.id));
  if (selected.length !== findingIds.length)
    throw badRequest('Every findingId must identify a finding in this matter.');
  return selected;
}
function citedOriginals(
  rows: DefenseFinding[],
  originals: { id: string; name: string }[]
) {
  return originals.filter(file =>
    rows.some(
      row =>
        row.fileId === file.id ||
        row.secondFileId === file.id ||
        row.countSource?.fileId === file.id
    )
  );
}
function originalFailure(file: { name: string }, error: unknown): never {
  const state = error instanceof OriginalError ? error.state : 'unavailable';
  throw new CompanionHttpError(
    state === 'changed' ? 409 : 410,
    state === 'changed' ? 'original_changed' : 'original_unavailable',
    file.name +
      (state === 'changed'
        ? ' changed since import. Resolve the original before drafting this packet.'
        : ' could not be verified. Resolve the original before drafting this packet.'),
    state === 'unavailable'
  );
}

export function validateDraftPacketSelection(
  kind: DraftPacketKind,
  rows: DefenseFinding[],
  originals: { id: string; name: string }[],
  pairs: WitnessStatementPair[]
) {
  const generated = defensePacket(kind, rows, originals, {}, pairs);
  if (!generated.text)
    throw new CompanionHttpError(
      422,
      'unprocessable_entity',
      generated.error || 'Check the selected findings.'
    );
}

export async function verifyDraftingDigests(
  discovery: DiscoveryStore,
  projectId: string,
  rows: DefenseFinding[],
  originals: { id: string; name: string }[]
) {
  const digests: Record<string, string> = {};
  for (const file of citedOriginals(rows, originals)) {
    let digest = '';
    try {
      digest = await discovery.originalDigest(projectId, file.id);
    } catch (error) {
      originalFailure(file, error);
    }
    if (!/^[\da-f]{64}$/.test(digest)) originalFailure(file, undefined);
    digests[file.id] = digest;
  }
  return digests;
}
export function motionEvidenceIds(text: string) {
  return [
    ...new Set([...text.matchAll(/\[E:([-\w]+)\]/g)].map(match => match[1])),
  ];
}
export async function verifyMotionDigests(
  discovery: DiscoveryStore,
  projectId: string,
  draft: string,
  rows: DefenseFinding[],
  originals: { id: string; name: string }[]
) {
  const ids = motionEvidenceIds(draft);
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
      const digest = await discovery.originalDigest(projectId, file.id);
      if (/^[\da-f]{64}$/.test(digest)) digests[file.id] = digest;
    } catch {
      // motionDraftReview reports the missing digest as an unverified original.
    }
  }
  return digests;
}
export function buildDraftPacket(input: {
  kind: DraftPacketKind;
  projectName: unknown;
  rows: DefenseFinding[];
  originals: { id: string; name: string }[];
  digests: Record<string, string>;
  pairs: WitnessStatementPair[];
  redactions: string;
}) {
  const generated = defensePacket(
    input.kind,
    input.rows,
    input.originals,
    input.digests,
    input.pairs
  );
  if (!generated.text)
    throw new CompanionHttpError(
      422,
      'unprocessable_entity',
      generated.error || 'Check the selected findings.'
    );
  const redacted = applyPacketRedactions(
    generated.text,
    parseRedactionTerms(input.redactions)
  );
  const contentDigest = createHash('sha256')
    .update(redacted.text, 'utf8')
    .digest('hex');
  return {
    kind: input.kind,
    fileName: packetFileName(
      input.kind,
      String(input.projectName ?? 'Project')
    ),
    text: redacted.text,
    bytes: Buffer.byteLength(redacted.text, 'utf8'),
    redactions: redacted.count,
    contentDigest,
  };
}

export function buildMotionPacket(input: {
  projectName: unknown;
  draft: string;
  redactions: string;
}) {
  const redacted = applyPacketRedactions(
    input.draft,
    parseRedactionTerms(input.redactions)
  );
  const contentDigest = createHash('sha256')
    .update(redacted.text, 'utf8')
    .digest('hex');
  return {
    kind: 'motion' as const,
    fileName: packetFileName('motion', String(input.projectName ?? 'Project')),
    text: redacted.text,
    bytes: Buffer.byteLength(redacted.text, 'utf8'),
    redactions: redacted.count,
    contentDigest,
  };
}

export function motionDraftChecks(
  draft: string,
  rows: DefenseFinding[],
  originals: { id: string; name: string }[],
  digests: Record<string, string>
) {
  return motionDraftReview(draft, rows, originals, digests);
}
export function packetAuditSubject(
  kind: DraftPacketKind,
  findingCount: number,
  redactions: number
) {
  return (
    packetNames[kind] +
    ' · ' +
    findingCount +
    (findingCount === 1 ? ' finding · ' : ' findings · ') +
    redactions +
    (redactions === 1 ? ' redaction' : ' redactions')
  );
}
