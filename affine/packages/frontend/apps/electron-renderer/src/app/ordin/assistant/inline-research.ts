import type { ResearchSource } from '@affine/electron/ordin-research';

import type { WorkspaceState } from '../workspace-state';
import { autoPinResearchAuthorities } from './authority-pins';

function hashText(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function authorityReferenceId(
  source: ResearchSource,
  _index: number,
  used = new Set<string>()
) {
  const words = (source.citation || source.title || 'authority')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44)
    .replace(/-+$/g, '');
  const base =
    (words || 'authority') +
    '-' +
    hashText(source.url + source.title).slice(0, 6);
  let id = base;
  let suffix = 2;
  while (used.has(id)) id = base + '-' + suffix++;
  used.add(id);
  return id;
}

export function assignAuthorityReferences(sources: ResearchSource[]) {
  const used = new Set<string>();
  return sources.map((source, index) => ({
    ...source,
    referenceId:
      source.referenceId && !used.has(source.referenceId)
        ? (used.add(source.referenceId), source.referenceId)
        : authorityReferenceId(source, index, used),
  }));
}

export function rewriteAuthorityReferences(
  text: string,
  sources: ResearchSource[]
) {
  return text.replace(/\bR([1-9]\d{0,2})\b/g, (token, number) => {
    const source = sources[Number(number) - 1];
    return source?.referenceId ? 'A:' + source.referenceId : token;
  });
}

function treatmentPhrase(source: ResearchSource) {
  if (source.treatmentStatus === 'negative')
    return 'negative treatment reported';
  if (source.treatmentStatus === 'caution') return 'treatment requires caution';
  if (source.treatmentStatus === 'good-law')
    return 'no negative treatment located';
  if (source.treatment)
    return source.treatment.replace(/\s+/g, ' ').slice(0, 160);
  return 'treatment not verified';
}

export function inlineAuthorityReport(
  providerLabel: string,
  sources: ResearchSource[]
) {
  if (!sources.length)
    return (
      providerLabel +
      ' research found no readable authorities for the approved query. This does not establish that no relevant authority exists.'
    );
  const rows = sources.slice(0, 10).map(source => {
    const ref = '[A:' + source.referenceId + ']';
    const meta = [source.citation, source.court, source.date]
      .filter(Boolean)
      .join(' · ');
    const weight =
      source.weight === 'controlling'
        ? 'controlling authority candidate'
        : source.weight === 'persuasive'
          ? 'persuasive authority candidate'
          : 'authority of unverified weight';
    const posture =
      source.posture === 'adverse'
        ? 'potentially adverse language'
        : source.posture === 'supporting'
          ? 'favorable-sounding language'
          : 'posture not classified';
    return (
      ref +
      ' ' +
      source.title +
      (meta ? ' (' + meta + ')' : '') +
      ' — ' +
      weight +
      '; ' +
      posture +
      '; ' +
      treatmentPhrase(source) +
      '.'
    );
  });
  const adverse = sources.filter(source => source.posture === 'adverse');
  return (
    providerLabel +
    ' research results: ' +
    sources.length +
    ' authorities retrieved.\n\n' +
    rows.join('\n') +
    (adverse.length
      ? '\n\nPotentially adverse authority requiring counsel review: ' +
        adverse.map(source => '[A:' + source.referenceId + ']').join(' ') +
        '.'
      : '')
  );
}

export function finalizeInlineResearchWorkspace(
  state: WorkspaceState,
  threadId: string,
  beforeMessageIds: Set<string>,
  options: { providerLabel: string; query: string; projectId?: string }
) {
  const thread = state.threads.find(item => item.id === threadId);
  if (!thread) return state;
  const target = [...thread.messages]
    .reverse()
    .find(
      message =>
        !beforeMessageIds.has(message.id) &&
        message.role === 'assistant' &&
        message.researchSources?.length
    );
  if (!target?.researchSources?.length) return state;
  const sources = assignAuthorityReferences(target.researchSources);
  let text = rewriteAuthorityReferences(target.text, sources);
  if (!text.includes('[A:')) {
    text = inlineAuthorityReport(options.providerLabel, sources);
  }
  const updatedThreads = state.threads.map(item =>
    item.id === threadId
      ? {
          ...item,
          messages: item.messages.map(message =>
            message.id === target.id
              ? { ...message, text, researchSources: sources }
              : message
          ),
        }
      : item
  );
  const next = { ...state, threads: updatedThreads };
  const projectId = options.projectId ?? thread.projectId;
  return projectId
    ? autoPinResearchAuthorities(next, projectId, sources).state
    : next;
}
