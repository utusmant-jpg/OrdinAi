import type { ModelResult } from './ordin-models';

export {
  criminalAppealsCourt,
  publicResearchCourts,
  publicResearchHighCourts,
  stateAppellateCourts,
} from './ordin-research-courts';

export const optionalSourceSkipped =
  'Optional source skipped. Sign in from Research settings to use it.';

export type ResearchProvider = 'westlaw' | 'courtlistener' | 'lexis';

export type ResearchProviderDefinition = {
  id: ResearchProvider;
  label: string;
  home: string;
  access: 'public' | 'subscription';
  automation: 'manual' | 'browser';
  signInHosts: string[];
  contentHosts: RegExp;
};

// Keep every authorized portal's access, automation and host boundary in one
// validated registry. Adding a provider starts here rather than scattering
// provider-specific exceptions through the shell and IPC layer.
export const researchProviderRegistry: Record<
  ResearchProvider,
  ResearchProviderDefinition
> = {
  westlaw: {
    id: 'westlaw',
    label: 'Next portal',
    home: 'https://1.next.westlaw.com/Search/Home.html',
    access: 'subscription',
    automation: 'browser',
    signInHosts: [
      'auth.thomsonreuters.com',
      'signon.thomsonreuters.com',
      'signon.westlaw.com',
    ],
    contentHosts: /(^|\.)westlaw\.com$/i,
  },
  courtlistener: {
    id: 'courtlistener',
    label: 'Public opinions',
    home: 'https://www.courtlistener.com/',
    access: 'public',
    automation: 'browser',
    signInHosts: [],
    contentHosts: /^(?:www\.)?courtlistener\.com$/i,
  },
  lexis: {
    id: 'lexis',
    label: 'Plus portal',
    home: 'https://plus.lexis.com/',
    access: 'subscription',
    automation: 'browser',
    signInHosts: ['signin.lexisnexis.com', 'signin.lexis.com'],
    contentHosts: /(^|\.)(?:lexis|lexisnexis)\.com$/i,
  },
};

// Only for app-authored messages. Never rewrite a quotation or a source URL.
export function neutralizeSystemMessage(message: string) {
  return message
    .replace(/\bWestlaw\b/gi, 'Next portal')
    .replace(/\bLexis(?:Nexis)?\+?/gi, 'Plus portal')
    .replace(/\bCourtListener\b/gi, 'Public opinions')
    .replace(/\b(?:KeyCite|Shepard[’']?s)\b/gi, 'citator');
}

export function researchProviderDefinition(provider: ResearchProvider) {
  return researchProviderRegistry[provider];
}

export function researchLoopbackOrigin(raw: string | undefined) {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (
      url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.pathname.replace(/^\/$/, '') &&
      !url.search &&
      !url.hash
    )
      return url.origin;
  } catch {
    // Test hooks must never broaden the production HTTPS provider boundary.
  }
  return undefined;
}

export function westlawUsesBooleanSearch(query: string) {
  return (
    /(?:^|\s)adv\s*:/i.test(query) ||
    /\b(?:to|sy|di|sy\s*,\s*di)\s*\(/i.test(query) ||
    /[&%!#*]|\/[spn]\b|\+\d|\+s\b|\+p\b|\/\d+\b|"/.test(query)
  );
}

export type ResearchBot = {
  id: string;
  name: string;
  provider?: ResearchProvider;
  jurisdiction?: string;
  instructions?: string;
  courtId?: string;
  federalStatute?: true;
};
export type LegalPinpointPart =
  | 'majority'
  | 'lead'
  | 'plurality'
  | 'per_curiam'
  | 'concurrence'
  | 'dissent'
  | 'statute'
  | 'unverified';
export type ResearchPinpoint = {
  kind: 'reporter-page' | 'paragraph' | 'statute-subsection';
  label: string;
  part: LegalPinpointPart;
  text: string;
  fragment?: string;
};
export type ResearchAuthorityWeight =
  | 'controlling'
  | 'persuasive'
  | 'unverified';
export type ResearchAuthorityPosture =
  | 'supporting'
  | 'adverse'
  | 'neutral'
  | 'unverified';
export type ResearchTreatmentStatus =
  | 'good-law'
  | 'caution'
  | 'negative'
  | 'unverified';
export type ResearchBindingRank =
  | 'enacted-law'
  | 'supreme-court'
  | 'selected-court'
  | 'home-jurisdiction'
  | 'persuasive-court'
  | 'unverified-court';
export type ResearchCitedAuthority = {
  citation: string;
  kind: 'case' | 'statute';
};
export type ResearchTraceStep = {
  step:
    | 'decompose'
    | 'jurisdiction'
    | 'statutes'
    | 'initial-search'
    | 'refined-search'
    | 'statute-lookup'
    | 'treatment-check'
    | 'citation-snowball'
    | 'coverage'
    | 'synthesis';
  label: string;
  detail?: string;
  status: 'done' | 'empty' | 'skipped' | 'failed';
  results?: number;
};
export type ResearchKeyCite = {
  flag?: string;
  negativeTreatment?: string;
  negativeTreatmentDetail?: string;
  history?: string;
  citingReferences?: string;
  depthOfTreatment?: string[];
  citingReferenceHighlights?: string[];
  headnotes?: string[];
  keyNumbers?: string[];
  /** Each entry on the Negative Treatment tab, as Westlaw shows it. */
  negativeEntries?: string[];
  /** Each entry on the History tab (appeals, reversals, vacaturs). */
  historyEntries?: string[];
};
export type ResearchSource = {
  // Stable local chat/worksheet reference used by inline research replies.
  referenceId?: string;
  title: string;
  url: string;
  excerpt?: string;
  /** Physical PDF page count, never reporter pagination. */
  pdfPages?: number;
  /** Only part of the source text was supplied. */
  incomplete?: boolean;
  excerptKind?: 'opinion' | 'search-snippet' | 'statute';
  citation?: string;
  court?: string;
  date?: string;
  publisher?: string;
  edition?: string;
  treatment?: string;
  holding?: string;
  pinpoints?: ResearchPinpoint[];
  weight?: ResearchAuthorityWeight;
  posture?: ResearchAuthorityPosture;
  keyCite?: ResearchKeyCite;
  /** The KeyCite flag shown in the result list, before the case was opened. */
  listFlag?: string;
  treatmentStatus?: ResearchTreatmentStatus;
  treatmentDepth?: 1 | 2 | 3 | 4;
  bindingRank?: ResearchBindingRank;
  topics?: string[];
  citedAuthorities?: ResearchCitedAuthority[];
  /**
   * The party name this result shares with a case named in the question,
   * when it shares nothing else with the question: likely a different case.
   */
  nameOnly?: string;
};
export type ResearchReport = {
  sources: ResearchSource[];
  notice?: string;
  federalStatute?: true;
  courtListenerBlocked?: true;
};
export type ResearchPortalSessionStatus =
  | 'not-open'
  | 'loading'
  | 'sign-in'
  /** Signed in, but the provider asks for a client ID counsel must choose. */
  | 'client-id'
  | 'provider-page'
  | 'other-page'
  | 'load-failed';

export type WestlawSessionStatus =
  | 'not-open'
  | 'loading'
  | 'sign-in'
  | 'westlaw-page'
  | 'other-page'
  | 'load-failed';

export const westlawHandoffNotice =
  'Open Westlaw in Ordin and finish signing in before running a reviewed search.';

/** One result from a general web search. */
export type PublicSearchScope = 'web' | 'docket';
export type WebSearchEngine =
  | 'google'
  | 'duckduckgo'
  | 'bing'
  | 'courtlistener';
export type WebSearchResult = {
  engine?: WebSearchEngine;
  url: string;
  title: string;
  snippet: string;
  site: string;
};
/** The readable text of one web page. */
export type WebPage = {
  url: string;
  title: string;
  site: string;
  text: string;
  date?: string;
  author?: string;
  /** Physical PDF page numbers, never reporter pagination. */
  pdfPages?: number;
  /** Machine-read scans must be checked against the original. */
  ocrPages?: number[];
  /** A size limit or unreadable page prevented a complete read. */
  incomplete?: boolean;
};
export type ResearchBridge = {
  search(
    bot: ResearchBot,
    query: string,
    requestId: string,
    allowArchiveFallback?: boolean,
    /** How many top results to open and read in full (default 2, max 10). */
    deepRead?: number
  ): Promise<ModelResult<ResearchReport>>;
  /**
   * Open one authority's own page and read its citator status there
   * (KeyCite flag, negative treatment and history entries, Shepard's signal).
   */
  verify?(
    provider: ResearchProvider,
    url: string,
    requestId: string,
    issue?: string
  ): Promise<ModelResult<ResearchSource>>;
  cancel(requestId: string): Promise<ModelResult<boolean>>;
  open(bot: ResearchBot): Promise<ModelResult<boolean>>;
  openSource(url: string): Promise<ModelResult<boolean>>;
  clearSession(provider: ResearchProvider): Promise<ModelResult<boolean>>;
  providerSessionStatus(
    provider: ResearchProvider
  ): Promise<ModelResult<ResearchPortalSessionStatus>>;
  recoverProviderSession(
    provider: ResearchProvider
  ): Promise<ModelResult<boolean>>;
  /**
   * Counsel finished signing in: move past any "Continue" page, check the
   * session, and return to Ordin when it is ready.
   */
  finishProviderSignIn?(
    provider: ResearchProvider
  ): Promise<ModelResult<ResearchPortalSessionStatus>>;
  /** Search the open web (background and leads, never authority). */
  webSearch?(
    query: string,
    requestId: string,
    scope?: PublicSearchScope
  ): Promise<ModelResult<WebSearchResult[]>>;
  /** Read one page a web search returned. */
  webRead?(url: string, requestId: string): Promise<ModelResult<WebPage>>;
  /** Open a page a web search returned in the default browser. */
  openWeb?(url: string): Promise<ModelResult<boolean>>;
  westlawSessionStatus(): Promise<ModelResult<WestlawSessionStatus>>;
  openWestlawInBrowser(): Promise<ModelResult<boolean>>;
  hasLegacyWestlawLogin(): Promise<ModelResult<boolean>>;
  forgetLegacyWestlawLogin(): Promise<ModelResult<boolean>>;
};
export function providerFor(bot: ResearchBot): ResearchProvider {
  return bot.provider ?? (bot.id === 'westlaw' ? 'westlaw' : 'courtlistener');
}

// Parse only explicit search operators here. Natural-language restrictions are
// resolved in the renderer before any search is sent to a provider.
export function researchSites(text: string): string[] {
  const sites = new Set<string>();
  for (const [, sign, domain] of text.matchAll(
    /(?:^|[\s(])(-?)site:\s*([a-z\d.-]+)/gi
  )) {
    sites.add(
      sign +
        domain
          .toLowerCase()
          .replace(/^www\./, '')
          .replace(/\.$/, '')
    );
  }
  return [...sites];
}

export function withoutSiteOperators(text: string) {
  return text
    .replace(/(?:^|[\s(])-?site:\s*[a-z\d.-]+(?:\s+OR\b)?\)?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function allowsSite(raw: string, sites: readonly string[]): boolean {
  if (!sites.length) return true;
  if (!URL.canParse(raw)) return false;
  const host = new URL(raw).hostname.replace(/\.$/, '');
  const matches = (domain: string) =>
    host === domain || host.endsWith('.' + domain);
  const included = sites.filter(site => !site.startsWith('-'));
  return (
    (!included.length || included.some(matches)) &&
    !sites.some(site => site.startsWith('-') && matches(site.slice(1)))
  );
}

// A single, explicit U.S. Supreme Court docket lookup. The address is
// constructed exclusively from a numeric case number, never from user URLs.
export function supremeCourtDocket(prompt: string) {
  const matched =
    /^(?:(?:please )?(?:find|check|look up|show(?: me)?|open|pull|track|list|summarize) )?(?:the )?(?:(?:last |latest |first |earliest |newest |all |most recent )?(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|[1-9]\d?) )?(?:most recent )?(?:docket )?(?:entr(?:y|ies)|filings?|updates?|status) (?:on|in|of|for) (?:the )?)?(?:(?:u\.?s\.? |united states )?supreme court|scotus) (?:docket|filings?|case)(?: for| in)?(?: case)?(?: no\.?| number)?\s*#?(\d{2}-[1-9]\d{0,5})[?.]?$/i.exec(
      prompt.trim()
    );
  if (!matched) return;
  const number = matched[1];
  return {
    number,
    url:
      'https://www.supremecourt.gov/docket/docketfiles/html/public/' +
      number +
      '.html',
  };
}

export function exactUSCodeSection(query: string) {
  const prefix = /\b([1-9]\d?)\s+U\.?\s*S\.?\s*C\.?(?=\s|§)/gi;
  const citations = [...query.matchAll(prefix)];
  if (citations.length !== 1) return;
  const [citation] = citations;
  const title = citation[1];
  if (Number(title) > 54) return;
  const rest = query.slice(citation.index + citation[0].length);
  const matched = rest.match(
    /^\s*§?\s*([1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?)(?![\da-z-])/i
  );
  if (!matched) return;
  const tail = rest
    .slice(matched[0].length)
    .replace(/^(?:\s*\([\da-z]+\))+/i, '');
  const anotherSection =
    /^\s*(?:[,;–—\-/&]\s*)?(?:(?:and(?:\/or)?|or|to|through|plus|with|versus|vs\.?)\s+)?(?:(sections?|secs?\.?)\s+)?([1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?)(?![\da-z-])/i.exec(
      tail
    );
  const prefixText = query.slice(0, citation.index);
  if (
    prefixText.includes('§') ||
    tail.includes('§') ||
    (anotherSection &&
      (anotherSection[1] ||
        /\b(?:compare|contrast)\b/i.test(prefixText) ||
        /^\s*[&/]/.test(tail) ||
        /^\s*(?:$|[()?,.;:!–—\-/&]|(?:and|or)\s+\d)/i.test(
          tail.slice(anotherSection[0].length)
        )))
  )
    return;
  return { title, section: matched[1].toLowerCase() };
}
declare global {
  interface Window {
    ordinResearch?: ResearchBridge;
  }
}

const privateQuery =
  /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069]|(?:file|data|https?|ftp):|(?:^|\s)(?:[a-z]:[\\/]|\\\\|\/(?:users|home|tmp|mnt|workspace|private|var)\/)|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{3}-\d{2}-\d{4}\b|\b(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b(?:ssn|password|token|private key|api[ _-]?key|dob|date of birth)\s*[:=]|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|bearer\s+[\w._-]{10,})|\b(?:attorney.client privileged|confidential work product|do not disclose)\b/iu;

/** Check before shortening or tokenizing the question, and again in IPC. */
export function unsafePublicQuery(raw: string): boolean {
  if (typeof raw !== 'string') return true;
  let check = raw.normalize('NFKC');
  for (let depth = 0; depth < 3; depth++) {
    if (privateQuery.test(check)) return true;
    if (!/%[a-f\d]{2}/i.test(check)) return false;
    try {
      check = decodeURIComponent(
        check.replace(/\+/g, ' ').replace(/%(?![a-f\d]{2})/gi, '%25')
      );
    } catch {
      return true;
    }
  }
  return privateQuery.test(check) || /%[a-f\d]{2}/i.test(check);
}
