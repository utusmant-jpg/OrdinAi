/**
 * A routing index, never a legal answer cache. Original passages, dates and
 * pinpoints live in the source message. Only boost matching fresh search hits.
 * Don't retain a second copy of prompts, excerpts, case facts or conclusions.
 */
export type ResearchExperience = {
  threadId: string;
  projectId?: string;
  answerId?: string;
  at: number;
  topics: string[];
  courts: string[];
  leads: string[];
  failedHosts: string[];
};
export const MAX_EXPERIENCES = 80;
export const PER_RUN = 6;
export function officialHost(host: unknown): host is string {
  return (
    typeof host === 'string' &&
    host.length <= 200 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+gov$/.test(host)
  );
}
export function publicPage(value: unknown) {
  if (typeof value !== 'string' || value.length > 384 || !URL.canParse(value))
    return;
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    !officialHost(url.hostname) ||
    !/^\/[a-z0-9_.~/-]+$/i.test(url.pathname)
  )
    return;
  url.hash = '';
  return url.href;
}

export function validExperience(value: unknown): value is ResearchExperience {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<ResearchExperience>;
  const label = (v: unknown) =>
    typeof v === 'string' && v.length > 0 && v.length <= 128;
  return (
    label(row.threadId) &&
    (row.projectId === undefined || label(row.projectId)) &&
    (row.answerId === undefined || label(row.answerId)) &&
    typeof row.at === 'number' &&
    Number.isSafeInteger(row.at) &&
    row.at > 0 &&
    Array.isArray(row.topics) &&
    row.topics.length <= 6 &&
    row.topics.every(label) &&
    Array.isArray(row.courts) &&
    row.courts.length <= 4 &&
    row.courts.every(label) &&
    Array.isArray(row.leads) &&
    row.leads.length <= PER_RUN &&
    row.leads.every(
      url => typeof url === 'string' && publicPage(url) === url
    ) &&
    Array.isArray(row.failedHosts) &&
    row.failedHosts.length <= PER_RUN &&
    row.failedHosts.every(officialHost) &&
    row.failedHosts.length + row.leads.length > 0
  );
}
