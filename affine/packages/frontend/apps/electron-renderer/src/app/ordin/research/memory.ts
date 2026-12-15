import {
  type ResearchSource,
  supremeCourtDocket,
} from '@affine/electron/ordin-research';

import {
  detectJurisdictionMentions,
  detectResearchIssues,
  extractStatuteCitations,
} from '../assistant/research-plan';
import type { Thread, WorkspaceState } from '../workspace-state';
import {
  MAX_EXPERIENCES,
  officialHost,
  PER_RUN,
  publicPage,
  type ResearchExperience,
  validExperience,
} from './memory-schema';
export {
  MAX_EXPERIENCES,
  type ResearchExperience,
  validExperience,
} from './memory-schema';
export type ResearchHints = { preferredHosts: string[]; leads: string[] };

const DAY = 86_400_000;
const MAX_AGE = 30 * DAY;
type Scope = Pick<Thread, 'id' | 'projectId'>;
type ResearchState = Pick<
  WorkspaceState,
  'researchMemory' | 'researchMemoryOff' | 'researchOff' | 'threads'
>;

// Keep fixed legal categories and public identifiers, never arbitrary keywords.
function topicsFor(question: string) {
  const docket = supremeCourtDocket(question);
  if (docket) return ['Supreme Court docket ' + docket.number];
  const statutes = extractStatuteCitations(question);
  if (statutes.length)
    return statutes.map(row => row.title + ' U.S.C. § ' + row.section);
  const reported = question.match(
    /\b([1-9]\d{0,2})\s+U\.?\s*S\.?\s+(\d{1,4})\b/i
  );
  if (reported) return [reported[1] + ' U.S. ' + reported[2]];
  const neutral = question.match(/\b((?:19|20)\d\d)-Ohio-(\d{1,5})\b/i);
  if (neutral) return [neutral[1] + '-Ohio-' + neutral[2]];
  const topics = detectResearchIssues(question)
    .filter(issue => issue.id !== 'general-issue')
    .map(issue => issue.label);
  if (/\b(?:discrimination|title vii|employment|retaliation)\b/i.test(question))
    topics.push('Employment');
  if (
    /\b(?:immigration|asylum|deportation|removal proceedings)\b/i.test(question)
  )
    topics.push('Immigration');
  if (/\b(?:bankruptcy|chapter (?:7|11|13))\b/i.test(question))
    topics.push('Bankruptcy');
  if (/\b(?:lease|landlord|tenant|eviction)\b/i.test(question))
    topics.push('Tenancy');
  if (/\bqualified immunity\b/i.test(question))
    topics.push('Qualified immunity');
  if (/\b(?:free speech|freedom of speech|first amendment)\b/i.test(question))
    topics.push('First Amendment');
  if (/\bstatute of limitations\b/i.test(question)) topics.push('Limitations');
  return topics.slice(0, 6);
}

export function rememberResearch(
  state: WorkspaceState,
  thread: Scope,
  question: string,
  sources: readonly ResearchSource[],
  failures: readonly string[] = [],
  answerId?: string
): WorkspaceState {
  if (
    state.learningOff ||
    state.researchMemoryOff ||
    state.researchOff ||
    !state.threads.some(
      t => t.id === thread.id && t.projectId === thread.projectId
    )
  )
    return state;
  const unique = (items: string[]) => [...new Set(items)].slice(0, PER_RUN);
  const docket = supremeCourtDocket(question);
  const leads = unique(
    sources.flatMap(source => {
      if (
        source.nameOnly ||
        !source.excerpt?.trim() ||
        source.excerptKind === 'search-snippet' ||
        (!source.excerptKind && source.url !== docket?.url)
      )
        return [];
      const url = publicPage(source.url);
      return url ? [url] : [];
    })
  );
  const failedHosts = unique(failures.filter(officialHost));
  if (!leads.length && !failedHosts.length) return state;
  const at = Date.now();
  const row: ResearchExperience = {
    threadId: thread.id,
    projectId: thread.projectId,
    answerId,
    at,
    topics: topicsFor(question),
    courts: detectJurisdictionMentions(question),
    leads,
    failedHosts,
  };
  if (!validExperience(row)) return state;
  const previous = (state.researchMemory ?? []).filter(
    item =>
      item.at <= at &&
      at - item.at < MAX_AGE &&
      !(answerId && item.answerId === answerId && item.threadId === thread.id)
  );
  return {
    ...state,
    researchMemory: [row, ...previous].slice(0, MAX_EXPERIENCES),
  };
}

export function researchHints(
  state: ResearchState,
  thread: Scope,
  question: string
): ResearchHints {
  const empty = { preferredHosts: [], leads: [] };
  if (
    state.researchOff ||
    state.researchMemoryOff ||
    !state.researchMemory?.length
  )
    return empty;
  const now = Date.now();
  const topics = topicsFor(question);
  const courts = detectJurisdictionMentions(question);
  const followUp =
    !topics.length &&
    /\b(?:more|deeper|what if|instead|same|that|those|again|contrary|opposite|later treatment|appeal)\b/i.test(
      question
    );
  const threads = new Map(state.threads.map(t => [t.id, t]));
  const scores = new Map<string, number>();
  const leads = new Set<string>();
  for (const row of state.researchMemory) {
    const age = now - row.at;
    const sameChat = row.threadId === thread.id;
    if (
      age < 0 ||
      age >= MAX_AGE ||
      row.projectId !== thread.projectId ||
      (!thread.projectId && !sameChat) ||
      (courts.length &&
        row.courts.length &&
        !courts.some(c => row.courts.includes(c))) ||
      (!(sameChat && followUp) &&
        !topics.some(topic => row.topics.includes(topic)))
    )
      continue;
    const origin = threads.get(row.threadId);
    if (
      !origin ||
      origin.projectId !== thread.projectId ||
      (row.answerId &&
        !origin.messages.some(
          m => m.id === row.answerId && m.role === 'assistant'
        ))
    )
      continue;
    // Each host gets one vote per run. Failures age out quickly so a temporary
    // outage cannot permanently suppress a relevant court. No host is blocked.
    const hosts = new Set(row.leads.map(url => new URL(url).hostname));
    for (const host of hosts)
      scores.set(host, (scores.get(host) ?? 0) + (age < 7 * DAY ? 1 : 0.5));
    if (age < DAY)
      for (const host of row.failedHosts)
        if (!hosts.has(host)) scores.set(host, (scores.get(host) ?? 0) - 1);
    for (const url of row.leads) leads.add(url);
    if (followUp) break;
  }
  const preferredHosts = [...scores.entries()]
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([host]) => host);
  return {
    preferredHosts,
    leads: [...leads]
      .filter(url => preferredHosts.includes(new URL(url).hostname))
      .slice(0, PER_RUN),
  };
}
