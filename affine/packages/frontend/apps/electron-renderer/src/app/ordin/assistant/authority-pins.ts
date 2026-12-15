import type { ResearchSource } from '@affine/electron/ordin-research';

import {
  type DefenseAuthority,
  type DefenseFinding,
  legalPinpointMatches,
  legalPinpointName,
} from '../sections/defense-record';
import type { Project, WorkspaceState } from '../workspace-state';

export const legalResearchCharge = 'Legal research';
export const legalResearchObservation =
  'Authority pinned from chat research. Counsel review of weight, posture, treatment, and pinpoint is required before use in a filing.';

const clean = (value: string | undefined) =>
  (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export function authorityPinKey(
  source: Pick<ResearchSource, 'url' | 'citation' | 'title'>
) {
  const citation = clean(source.citation).replace(/[\s.]+/g, '');
  if (citation) return 'citation:' + citation;
  const url = clean(source.url);
  if (url) return 'url:' + url;
  return 'title:' + clean(source.title);
}

export function authorityFromResearch(
  source: ResearchSource,
  posture: 'supporting' | 'adverse' = source.posture === 'adverse'
    ? 'adverse'
    : 'supporting'
): DefenseAuthority | undefined {
  if (!source.excerpt?.trim() || source.excerptKind === 'search-snippet')
    return undefined;
  if (!source.citation?.trim()) return undefined;
  const passage = source.excerpt.slice(0, 6000);
  const matches = legalPinpointMatches(source, passage);
  const located = matches.length === 1 ? matches[0] : undefined;
  return {
    id: source.referenceId ?? crypto.randomUUID(),
    title: source.title,
    citation: source.citation,
    court: source.court ?? '',
    date: source.date ?? '',
    publisher: source.publisher ?? '',
    url: source.url,
    passage,
    excerpt: source.excerpt,
    posture,
    weight: 'unverified',
    treatment:
      source.treatment ??
      'Subsequent treatment and current validity were not verified by a citator.',
    edition: source.edition ?? '',
    pinpoint: located ? legalPinpointName(located) : '',
    pinpointLabel: located?.label,
    pinpointFragment: located?.fragment,
    pinpointKind: located?.kind,
    sourcePart: located?.part ?? 'unverified',
    treatmentStatus: source.treatmentStatus,
    treatmentDepth: source.treatmentDepth,
    bindingRank: source.bindingRank,
    topics: source.topics,
    holding: source.holding,
  };
}

function authorityMatches(authority: DefenseAuthority, key: string) {
  return authorityPinKey(authority) === key;
}

export function standaloneAuthorityFinding(row: DefenseFinding) {
  return (
    row.charge === legalResearchCharge &&
    !row.privateNote &&
    !row.fileId &&
    !row.locator.trim() &&
    !!row.authorities?.length
  );
}

export function authorityPinLocation(
  project: Project | undefined,
  key: string
) {
  let worksheet:
    | { finding: DefenseFinding; authority: DefenseAuthority }
    | undefined;
  for (const finding of project?.findings ?? []) {
    const authority = (finding.authorities ?? []).find(item =>
      authorityMatches(item, key)
    );
    if (!authority) continue;
    if (standaloneAuthorityFinding(finding)) return { finding, authority };
    worksheet ??= { finding, authority };
  }
  return worksheet;
}

export function upsertAuthorityPin(
  previous: WorkspaceState,
  projectId: string,
  source: ResearchSource
): {
  state: WorkspaceState;
  status: 'invalid' | 'missing' | 'existing' | 'added';
} {
  const authority = authorityFromResearch(source);
  if (!authority) return { state: previous, status: 'invalid' };
  const project = previous.projects.find(row => row.id === projectId);
  if (!project) return { state: previous, status: 'missing' };
  const key = authorityPinKey(source);
  if (authorityPinLocation(project, key))
    return { state: previous, status: 'existing' };
  const finding: DefenseFinding = {
    id: crypto.randomUUID(),
    charge: legalResearchCharge,
    element: source.title.slice(0, 240),
    observation: legalResearchObservation,
    correction: '',
    witness: '',
    nextStep: '',
    direction: authority.posture === 'adverse' ? 'undermines' : 'supports',
    status: 'proposed',
    privateNote: false,
    locator: '',
    authorities: [authority],
  };
  return {
    state: {
      ...previous,
      projects: previous.projects.map(row =>
        row.id === projectId
          ? {
              ...row,
              updatedAt: Date.now(),
              findings: [...(row.findings ?? []), finding],
            }
          : row
      ),
    },
    status: 'added',
  };
}

export function autoPinResearchAuthorities(
  previous: WorkspaceState,
  projectId: string | undefined,
  sources: ResearchSource[],
  limit = 3
) {
  if (!projectId) return { state: previous, added: 0, existing: 0 };
  let state = previous;
  let added = 0;
  let existing = 0;
  let candidates = 0;
  for (const source of sources) {
    if (candidates >= limit) break;
    if (!source.excerpt?.trim() || source.excerptKind === 'search-snippet')
      continue;
    if (!source.citation?.trim()) continue;
    candidates++;
    const result = upsertAuthorityPin(state, projectId, source);
    state = result.state;
    if (result.status === 'added') added++;
    if (result.status === 'existing') existing++;
  }
  return { state, added, existing };
}

export function markAuthorityPinReviewed(
  previous: WorkspaceState,
  projectId: string,
  key: string,
  reviewed = true
): WorkspaceState {
  return {
    ...previous,
    projects: previous.projects.map(project =>
      project.id !== projectId
        ? project
        : {
            ...project,
            updatedAt: Date.now(),
            findings: (project.findings ?? []).map(finding =>
              standaloneAuthorityFinding(finding) &&
              (finding.authorities ?? []).some(item =>
                authorityMatches(item, key)
              )
                ? {
                    ...finding,
                    status: (reviewed
                      ? 'confirmed'
                      : 'proposed') as DefenseFinding['status'],
                  }
                : finding
            ),
          }
    ),
  };
}

export function removeAuthorityPin(
  previous: WorkspaceState,
  projectId: string,
  key: string
): WorkspaceState {
  return {
    ...previous,
    projects: previous.projects.map(project => {
      if (project.id !== projectId) return project;
      const findings = (project.findings ?? []).flatMap(finding => {
        const original = finding.authorities ?? [];
        if (
          !standaloneAuthorityFinding(finding) ||
          !original.some(item => authorityMatches(item, key))
        )
          return [finding];
        const authorities = original.filter(
          item => !authorityMatches(item, key)
        );
        const counselWork =
          !!finding.correction.trim() ||
          !!finding.witness.trim() ||
          !!finding.nextStep.trim() ||
          finding.observation !== legalResearchObservation ||
          finding.element !== original[0]?.title.slice(0, 240);
        if (!authorities.length && !counselWork) return [];
        return [{ ...finding, authorities }];
      });
      return { ...project, updatedAt: Date.now(), findings };
    }),
  };
}
