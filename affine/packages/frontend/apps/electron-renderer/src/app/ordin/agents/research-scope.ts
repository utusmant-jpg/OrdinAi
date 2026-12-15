import {
  researchSites,
  withoutSiteOperators as removeSites,
} from '@affine/electron/ordin-research';

import { detectJurisdictionMentions } from '../assistant/research-plan';

export { allowsSite, researchSites } from '@affine/electron/ordin-research';
export { detectJurisdictionMentions as requestedJurisdictions };

const reporter =
  /\b(?:[1-9]\d{0,3}\s+(?:U\.?\s?S\.?|S\.\s?Ct\.|F\.\s?(?:[23]d|4th|Supp\.?(?:\s?[23]d)?)|(?:Ohio St\.|N\.E\.|S\.W\.|S\.E\.|N\.W\.|A\.|P\.|So\.)\s?(?:[23]d)?)\s+\d{1,5}|(?:19|20)\d\d-(?:Ohio|AK|CO|IL|IL App|ME|MT|ND|NE|NM|NMSC|NMCA|OK|PA|SD|UT|UT App|VT|WI|WY)-\d{1,6})\b/gi;
export function requestedAuthorities(text: string): string[] {
  const unique = new Map<string, string>();
  for (const [match] of text.matchAll(reporter)) {
    const cite = match
      .replace(/\s+/g, ' ')
      .replace(/\bu\.?\s?s\.?(?=\s+\d)/gi, 'U.S.')
      .replace(/-ohio-/i, '-Ohio-');
    const key = cite.toLowerCase().replace(/[. ]/g, '');
    if (!unique.has(key)) unique.set(key, cite);
  }
  return [...unique.values()];
}

export function requestedDates(text: string): string[] {
  return [
    ...new Set(
      text.match(
        /\b(?:as of|since|until|on or before|after|before|from|through|between|during|decided in|published in)\s+(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:\d{1,2},?\s+)?)?(?:19|20)\d\d(?:-\d\d-\d\d)?(?:\s*(?:to|through|and|[–-])\s*(?:19|20)\d\d(?:-\d\d-\d\d)?)?\b/gi
      ) ?? []
    ),
  ];
}

const domain =
  /\b(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:gov|edu|org|net|com|us|law|mil|ca|uk)\b/gi;
const namedSites = [
  [/\bJustia\b/i, 'justia.com'],
  [/\bOyez\b/i, 'oyez.org'],
  [/\b(?:Cornell(?: LII| Law)?|LII)\b/i, 'law.cornell.edu'],
  [/\bGovInfo\b/i, 'govinfo.gov'],
  [/\b(?:DOJ|Department of Justice)\b/i, 'justice.gov'],
  [/\bFindLaw\b/i, 'findlaw.com'],
] as const;
const negative =
  /\b(?:except|excluding|exclude|avoid|skip|without|never(?: use)?|no|not|don['’]t use|do not use)\s+(?:the\s+)?$/i;
const restricted =
  /\b(?:official|government|court|gov)(?: (?:websites?|sites?|sources?|pages?|domains?))? only\b|\b(?:only (?:use |search |from )?|(?:use|search) only )(?:official |government )?(?:government|court|official|\.?gov)(?: (?:websites?|sites?|sources?|pages?|domains?))?\b/i;

// A restriction survives both automatic extraction and a manually edited
// public query. Copy domain names only, never paths or query strings.
export function requestedSites(text: string) {
  const sites = new Set(researchSites(text));
  for (const match of text.matchAll(domain)) {
    const prefix = text.slice(0, match.index);
    if (/(?:site:\s*|@)$/.test(prefix)) continue;
    if (prefix.endsWith('/') && !/https?:\/\/$/i.test(prefix)) continue;
    const domainCue =
      /\b(?:only|use|using|search|consult|visit|check|site|find (?:on|at)|sources?|from|on|restrict to|limited to|include|at|websites?)\s*(?:only\s+)?(?:https?:\/\/)?$/i;
    if (
      !negative.test(prefix) &&
      !domainCue.test(prefix) &&
      !/^\s+only\b/i.test(text.slice(match.index + match[0].length)) &&
      !(sites.size && /(?:,|and|or)\s+$/i.test(prefix))
    )
      continue;
    const host = match[0].toLowerCase().replace(/^www\./, '');
    sites.add((negative.test(prefix) ? '-' : '') + host);
  }
  for (const [name, host] of namedSites) {
    const found = name.exec(text);
    if (!found || /^\.[a-z]/i.test(text.slice(found.index + found[0].length)))
      continue;
    const prefix = text.slice(0, found.index);
    const suffix = text.slice(found.index + found[0].length);
    if (negative.test(prefix)) sites.add('-' + host);
    else if (
      /\b(?:use|using|on|from|in|search|only|consult|restrict to|limited to|check)\s+(?:only\s+)?(?:the\s+)?$/i.test(
        prefix
      ) ||
      /^\s+only\b/i.test(suffix)
    )
      sites.add(host);
  }
  if (restricted.test(text) && ![...sites].some(s => !s.startsWith('-')))
    sites.add('gov');
  return [...sites];
}
function operators(sites: readonly string[]) {
  const positive = sites.filter(s => !s.startsWith('-')).map(s => 'site:' + s);
  return [
    positive.length > 1 ? '(' + positive.join(' OR ') + ')' : positive[0],
    ...sites.filter(s => s.startsWith('-')).map(s => '-site:' + s.slice(1)),
  ]
    .filter(Boolean)
    .join(' ');
}
export function applyResearchSites(query: string, original: string) {
  const sites = requestedSites(original);
  if (!sites.length) return query;
  return [removeSites(query), operators(sites)].filter(Boolean).join(' ');
}

// Preserve the requested sources in every search wave, including follow-ups
// based on a cited authority. Leave exact reporter lookups unmodified so they
// can resolve directly on the official site when permitted.
export function constrainQuery(
  query: string,
  sites: readonly string[],
  scope = ''
) {
  const dates = requestedDates(scope).filter(date => !query.includes(date));
  if (requestedAuthorities(query).includes(query.trim())) dates.length = 0;
  if (!sites.length && !dates.length) return query;
  const constraints = [...dates, operators(sites)].filter(Boolean).join(' ');
  const body = sites.length ? removeSites(query) : query;
  if (constraints.length >= 300) return '';
  return [body.slice(0, 299 - constraints.length).trim(), constraints]
    .filter(Boolean)
    .join(' ');
}
