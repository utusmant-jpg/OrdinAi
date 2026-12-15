import type { BrowserWindow as Window } from 'electron';
import { shell } from 'electron';

import {
  allowsSite,
  type PublicSearchScope,
  researchSites,
  supremeCourtDocket,
  type WebPage,
  withoutSiteOperators,
} from '../../shared/ordin-research';
import { readPublicPdf } from '../discovery/run-pdf-worker';
import { parsePublicPage, parsePublicResults } from './web-pages';
import {
  officialRecord,
  PublicAccessRestricted,
  publicSearchTerms,
  publicWebUrl,
  searchTargets,
  webLoopbackOrigin,
  WebResearchError,
} from './web-policy';
import { publicAnswers, type PublicGet, publicPage } from './web-transport';

export {
  publicWebUrl,
  resultTarget,
  webLoopbackOrigin,
  WebResearchError,
} from './web-policy';

const PARALLEL = 3;
const MAX_SOURCES = 4096;
function reportsLink(terms: string) {
  const match = /^([1-9]\d{0,2})\s+U\.?\s*S\.?\s+([1-9]\d{0,3})$/i.exec(terms);
  if (!match) return;
  const [, volume, page] = match;
  const pkg = 'USREPORTS-' + volume;
  return {
    url:
      'https://www.govinfo.gov/content/pkg/' +
      pkg +
      '/pdf/' +
      pkg +
      '-' +
      page +
      '.pdf',
    title: volume + ' U.S. ' + page + ' (lookup link)',
    site: 'www.govinfo.gov',
    snippet: '',
  };
}

async function pdfPage(
  bytes: Uint8Array,
  url: URL,
  signal: AbortSignal
): Promise<WebPage> {
  // Docket filings and arbitrary PDFs cannot be trusted to have a visible text
  // layer. Only read native text on known public opinion routes.
  const native =
    (url.hostname === 'www.law.cornell.edu' &&
      url.pathname.startsWith('/supct/pdf/')) ||
    (/\.(?:gov|state\.[a-z]{2}\.us)$/i.test(url.hostname) &&
      /\/(?:opinions?|rod\/docs\/pdf|content\/pkg\/USREPORTS-\d+|decisions?|slipopinions?)(?:\/|$)/i.test(
        url.pathname
      ));
  const read = await readPublicPdf(bytes, native, signal).catch(() => {
    throw new WebResearchError(
      'The PDF could not be read reliably. Check the original for scans, damage or access restrictions.'
    );
  });
  const heading = read.text
    .replace(/^\[PDF page \d+\]\s*/, '')
    .split('\n')
    .slice(0, 3)
    .join(' ')
    .slice(0, 240);
  return {
    url: url.href,
    site: url.hostname.replace(/^www\./, ''),
    title: heading || 'Public PDF',
    ...read,
  };
}

const stopped = () => new WebResearchError('Research stopped.');

/** Public research is deliberately separate from signed-in legal databases.
 * Only approved search terms and selected public page addresses leave Ordin.
 * No page script, browser cookies, credentials or case attachments are used. */
export function createWebResearch(
  _parent: () => Window | undefined,
  get?: PublicGet
) {
  const jobs = new Map<string, AbortController>();
  const known = new Set<string>();
  const limited = new Map<string, number>();
  function paused(url: URL) {
    return (limited.get(url.hostname) ?? 0) > Date.now();
  }
  function pause(url: URL) {
    for (const [host, until] of limited)
      if (until <= Date.now()) limited.delete(host);
    limited.set(url.hostname, Date.now() + 60000);
  }
  const waiting: (() => void)[] = [];
  let active = 0,
    closed = false;

  function remember(url: string) {
    known.delete(url);
    known.add(url);
    if (known.size > MAX_SOURCES) {
      const oldest = known.values().next();
      if (!oldest.done) known.delete(oldest.value);
    }
  }
  function selected(raw: string, opening = false) {
    const url = typeof raw === 'string' ? publicWebUrl(raw) : undefined;
    if (
      closed ||
      !url ||
      (!known.has(url.href) && !(opening && officialRecord(url)))
    )
      throw new WebResearchError('Choose a page returned by this web search.');
    return url;
  }
  async function job<T>(
    id: string,
    work: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (closed) throw stopped();
    if (typeof id !== 'string' || !id.trim() || id.length > 128 || jobs.has(id))
      throw new WebResearchError('Choose a distinct web request.');
    if (jobs.size >= 48)
      throw new WebResearchError(
        'Too many public research requests are waiting. Retry when the current search finishes.'
      );
    const controller = new AbortController();
    const signal = controller.signal;
    jobs.set(id, controller);
    let acquired = false;
    try {
      if (active >= PARALLEL)
        await new Promise<void>((resolve, reject) => {
          const wake = () => {
            signal.removeEventListener('abort', cancel);
            resolve();
          };
          const cancel = () => {
            const index = waiting.indexOf(wake);
            if (index !== -1) waiting.splice(index, 1);
            reject(stopped());
          };
          waiting.push(wake);
          signal.addEventListener('abort', cancel, { once: true });
        });
      else active++;
      acquired = true;
      if (signal.aborted) throw stopped();
      const result = await work(signal);
      if (signal.aborted) throw stopped();
      return result;
    } finally {
      jobs.delete(id);
      if (acquired) {
        const wake = waiting.shift();
        if (wake) wake();
        else active--;
      }
    }
  }

  return {
    async search(
      query: string,
      requestId: string,
      scope: PublicSearchScope = 'web'
    ) {
      if (scope !== 'web' && scope !== 'docket')
        throw new WebResearchError('Choose a public web or docket search.');
      const terms = publicSearchTerms(query);
      const sites = researchSites(terms);
      const locator = withoutSiteOperators(terms);
      return job(requestId, async signal => {
        const loopback = webLoopbackOrigin();
        const court =
          scope === 'docket' && !loopback
            ? supremeCourtDocket(locator)
            : undefined;
        if (court && allowsSite(court.url, sites)) {
          remember(court.url);
          return [
            {
              url: court.url,
              title: 'Supreme Court docket ' + court.number,
              site: 'www.supremecourt.gov',
              snippet: '',
            },
          ];
        }
        const report = !loopback && scope === 'web' && reportsLink(locator);
        if (report && allowsSite(report.url, sites)) {
          remember(report.url);
          return [report];
        }
        let unavailable = false;
        for (const target of searchTargets(terms, scope, loopback)) {
          if (signal.aborted) throw stopped();
          if (paused(target.url)) {
            unavailable = true;
            continue;
          }
          try {
            const attempt = AbortSignal.any([
              signal,
              AbortSignal.timeout(9000),
            ]);
            const { html, url } = await publicPage(target.url, attempt, get);
            if (html === undefined)
              throw new WebResearchError('Expected search results.');
            const results = parsePublicResults(
              html,
              url,
              target.engine,
              scope,
              loopback
            ).filter(hit => allowsSite(hit.url, sites));
            if (signal.aborted) throw stopped();
            if (results.length) {
              for (const result of results) remember(result.url);
              return results;
            }
          } catch (error) {
            if (signal.aborted) throw stopped();
            if (error instanceof PublicAccessRestricted) pause(target.url);
            unavailable = true;
          }
        }
        if (unavailable)
          throw new WebResearchError(
            scope === 'docket'
              ? 'Public docket access was incomplete. Check the court portal directly. This does not establish that a filing is absent.'
              : 'Public search access was blocked, unavailable or unreadable. No reliable result count is available.'
          );
        return [];
      });
    },
    async read(raw: string, requestId: string): Promise<WebPage> {
      const original = selected(raw);
      return job(requestId, async signal => {
        if (paused(original))
          throw new WebResearchError(
            'This source recently limited access. Try again later.'
          );
        try {
          const attempt = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
          const { html, url, pdf } = await publicPage(original, attempt, get);
          const page =
            html !== undefined
              ? parsePublicPage(html, url)
              : await pdfPage(pdf, url, attempt);
          attempt.throwIfAborted();
          if (signal.aborted) throw stopped();
          remember(url.href);
          return page;
        } catch (error) {
          if (signal.aborted) throw stopped();
          if (error instanceof PublicAccessRestricted) pause(original);
          if (error instanceof WebResearchError) throw error;
          throw new WebResearchError(
            'The public source could not be read. Open the source to check access.'
          );
        }
      });
    },
    async open(raw: string) {
      const url = selected(raw, true);
      if (!webLoopbackOrigin())
        await publicAnswers(url.hostname).catch(() => {
          throw new WebResearchError(
            'The source address could not be verified as public.'
          );
        });
      if (closed) throw stopped();
      await shell.openExternal(url.href);
      return true;
    },
    cancel(id: string) {
      const task = jobs.get(id);
      task?.abort();
      return !!task;
    },
    close() {
      closed = true;
      for (const controller of jobs.values()) controller.abort();
      known.clear();
      limited.clear();
    },
  };
}
