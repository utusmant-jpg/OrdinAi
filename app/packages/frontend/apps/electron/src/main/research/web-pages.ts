import { type CheerioAPI, type Element, load } from 'cheerio';

import type {
  PublicSearchScope,
  WebPage,
  WebSearchEngine,
  WebSearchResult,
} from '../../shared/ordin-research';
import {
  docketSource,
  PublicAccessRestricted,
  publicWebUrl,
  resultTarget,
  searchService,
  WebResearchError,
} from './web-policy';

const controls =
  /(?![\t\r\n])[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu;
const clean = (text: string, limit: number) =>
  text.replace(controls, '').replace(/\s+/g, ' ').trim().slice(0, limit);
const inaccessible =
  'This source requires access, verification or an interactive browser. No public text was retrieved.';

// Parsing is inert. Neither the search engine nor a page it recommends can
// execute script, navigate, request permissions or load third-party content.
function documentFor(html: string) {
  if ((html.match(/<[a-z][\w-]*\b/gi)?.length ?? 0) > 40000)
    throw new WebResearchError('The page is too complex to inspect safely.');
  const $ = load(html);
  const title = clean($('title').first().text(), 300);
  if (
    $(
      'form[action*="captcha"],input[type=password],.anomaly-modal,#captcha,#challenge-form,#recaptcha,.g-recaptcha,#cf-challenge-running'
    ).length ||
    /^(?:(?:403|429|503)\b|access denied|just a moment|security check|sign in(?: to|$)|login required|before you continue|robot check|enable javascript)/i.test(
      title
    )
  )
    throw new PublicAccessRestricted(inaccessible);
  $(
    'iframe,frame,object,embed,svg,canvas,template,style,noscript,[hidden],[inert],[aria-hidden=true],[type=hidden],.visually-hidden,.sr-only,.hidden'
  ).remove();
  $('[style]').each((_, element) => {
    if (
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0+)?(?:!important)?(?:;|$)|font-size\s*:\s*0(?:px|em)?(?:;|$))/i.test(
        $(element).attr('style') ?? ''
      )
    )
      $(element).remove();
  });
  $('script:not([type="application/ld+json"])').remove();
  const start = clean(
    $('body').clone().find('script').remove().end().text(),
    3500
  );
  if (
    /bots use duckduckgo|our systems have detected unusual traffic|verify (?:that )?you are (?:a )?human|please (?:sign in|log in|enable javascript) to (?:view|access|continue)|temporarily blocked|enable javascript and cookies to continue|before you continue to google|too many requests/i.test(
      start
    )
  )
    throw new PublicAccessRestricted(inaccessible);
  return $;
}

const resultBox =
  '.result,li.b_algo,.g,.MjjYud,.Gx5Zad,.tF2Cxc,.search-result,.search-result-item,.result-title,article';
const snippets =
  '.result__snippet,.b_caption p,.b_lineclamp2,.VwiC3b,.IsZvec,.BNeawe.s3v9rd,[data-sncf],.snippet,.result-snippet,.result-description,.result-meta';

export function parsePublicResults(
  html: string,
  base: URL,
  engine: WebSearchEngine,
  scope: PublicSearchScope,
  loopback?: string
) {
  const $ = documentFor(html);
  $(
    'script,form,header,nav,footer,.result--ad,.result--ad--small,.b_ad,[data-text-ad],#tads,#tadsb,#bottomads,.ads,[aria-label="Ads"]'
  ).remove();
  const unique = new Set<string>();
  const results: WebSearchResult[] = [];
  const links = $(
    'a.result__a,li.b_algo h2 a[href],a[href]:has(h3),h3 a[href],a[href]:has(.BNeawe.vvjwJb),.result-title a[href],.search-result h2 a[href],h2 a[href*="/docket/"],h4 a[href*="/docket/"]'
  );
  links.each((_, element): false | void => {
    if (results.length >= 12) return false;
    const a = $(element);
    const href = a.attr('href');
    if (
      !href ||
      href.startsWith('#') ||
      a.closest('[data-ad-client],.sponsored,[rel~="sponsored"]').length
    )
      return;
    const target = resultTarget(href, base.href);
    const url = target ? publicWebUrl(target, loopback) : undefined;
    if (!url || unique.has(url.href)) return;
    const service = searchService(url);
    if (
      (service && service !== 'courtlistener') ||
      /(?:^|\.)(?:google\.[a-z.]+|googleusercontent\.com|gstatic\.com|duckduckgo\.com|bing\.com|googleadservices\.com)$/i.test(
        url.hostname
      )
    )
      return;
    if (scope === 'docket' && !loopback && !docketSource(url)) return;
    const headline = a.find('h3,.BNeawe.vvjwJb').first();
    const title = clean(headline.length ? headline.text() : a.text(), 300);
    if (!title) return;
    const box = a.closest(resultBox);
    const snippet = clean(
      (box.length ? box : a.parent().parent()).find(snippets).first().text(),
      600
    );
    unique.add(url.href);
    results.push({
      url: url.href,
      title,
      snippet,
      site: url.hostname.replace(/^www\./, ''),
      engine,
    });
  });
  if (results.length) return results;
  const body = clean($('body').text(), 5000);
  // Missing selectors are a parser/access gap, never an empty docket.
  if (
    !links.length &&
    ($('.no-results,.result--no-result,#b_results .b_no').length ||
      /(?:\b(?:your search|the search).{0,400}?did not match any documents|\bno results (?:were )?found(?: for|\.|$)|\bwe (?:could not|couldn.t) find (?:any )?results|\bno (?:dockets|records|cases) (?:were )?found\b)/i.test(
        body
      ))
  )
    return [];
  throw new WebResearchError(
    scope === 'docket'
      ? 'No usable public docket links could be verified on this search page.'
      : 'The search page did not expose a readable result list.'
  );
}

function publishedDate($: CheerioAPI) {
  for (const node of $('script[type="application/ld+json"]').toArray()) {
    const json = $(node).text();
    if (!json || json.length > 100000) continue;
    try {
      const data = JSON.parse(json);
      const entries = Array.isArray(data)
        ? data
        : [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])];
      const date = entries.find(
        entry => typeof entry?.datePublished === 'string'
      )?.datePublished;
      if (date) return clean(date, 40);
    } catch {
      /* Malformed metadata is not evidence. */
    }
  }
  return '';
}

function pageText($: CheerioAPI, root: Element) {
  const main = $(root);
  // Keep docket rows, cells and headings separate when flattening the DOM.
  main.find('br').replaceWith('\n');
  main.find('td,th').append('\t');
  main
    .find('h1,h2,h3,h4,h5,h6,li,p,section,div,tr,dl,dt,dd,blockquote,pre')
    .append('\n');
  return main
    .text()
    .replace(controls, '')
    .split(/\r?\n/)
    .map(line =>
      line
        .replace(/[ \f\v]+/g, ' ')
        .replace(/ *\t */g, '\t')
        .trim()
    )
    .filter(Boolean)
    .join('\n');
}

export function parsePublicPage(html: string, url: URL): WebPage {
  const $ = documentFor(html);
  const meta = (...names: string[]) => {
    for (const name of names) {
      const value = $(
        'meta[property="' +
          name +
          '"],meta[name="' +
          name +
          '"],meta[itemprop="' +
          name +
          '"]'
      )
        .first()
        .attr('content');
      if (value?.trim()) return value;
    }
    return '';
  };
  const date = clean(
    meta(
      'article:published_time',
      'datePublished',
      'citation_publication_date',
      'citation_date',
      'dc.date',
      'DC.date.issued',
      'date'
    ) ||
      publishedDate($) ||
      $('time[datetime]').first().attr('datetime') ||
      '',
    40
  );
  const author = clean(
    meta('author', 'citation_author', 'article:author'),
    160
  );
  const title = clean(
    meta('og:title', 'citation_title') ||
      $('title').first().text() ||
      $('h1').first().text() ||
      url.hostname,
    300
  );
  $(
    'script,nav,body>header,footer,aside,form,[role=navigation],[role=banner],[role=contentinfo],.ad,.ads,.advert,.cookie,.newsletter,.related,.share,.social'
  ).remove();
  const main = $('main,[role=main]').first()[0];
  const article = $('article').first()[0];
  const body = $('body').first()[0];
  // A docket can contain a separate article node per entry.
  const root =
    main ?? ($('article').length === 1 ? article : undefined) ?? body;
  const all = root ? pageText($, root) : '';
  if (
    /^(?:search(?: results)?|page not found|404|document unavailable|error|file not found)(?:$|\s*[»|:–—-])/i.test(
      title
    ) ||
    (/\/(?:search|search-results)(?:\.(?:html?|aspx?))?\/?$/i.test(
      url.pathname
    ) &&
      /search filters|filter results|sort by|search results|enter search terms|acrobat.{0,3}reader/i.test(
        all.slice(0, 1000)
      )) ||
    /^(?:page not found|404 not found|sorry, (?:this|the) page|the requested (?:file|page|url) (?:could not be|was not) found)\b/i.test(
      all
    )
  )
    throw new WebResearchError(
      'This page contains search instructions or an error, not a readable source.'
    );
  const limit = 300000;
  const cut = all.length > limit ? all.lastIndexOf('\n', limit) : all.length;
  const text = cut > 0 ? all.slice(0, cut) : '';
  if (text.length < (docketSource(url) ? 60 : 180))
    throw new WebResearchError(
      'Not enough public text was available. Open the source to check access or interactive content.'
    );
  return {
    url: url.href,
    title,
    site: url.hostname.replace(/^www\./, ''),
    text,
    ...(cut < all.length ? { incomplete: true } : {}),
    ...(date ? { date } : {}),
    ...(author ? { author } : {}),
  };
}
