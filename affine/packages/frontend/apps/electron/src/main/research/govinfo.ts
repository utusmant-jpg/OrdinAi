import { DOMParser } from '@xmldom/xmldom';

import type {
  ResearchPinpoint,
  ResearchSource,
} from '../../shared/ordin-research';
import { systemFetch } from '../network';
import { statuteMarkerDepth } from './statute-levels';
import { boundedHtml, type Section, statuteRecord } from './statute-record';
const origin = 'https://www.govinfo.gov';
const sectionPath = '[1-9]\\d{0,5}[a-z]{0,3}(?:-\\d{1,5}[a-z]{0,3})?';
const openLink = new RegExp(
  '^/link/uscode/[1-9]\\d?/' + sectionPath + '$',
  'i'
);
const contentLink = new RegExp(
  '^/content/pkg/(USCODE-(\\d{4})-title([1-9]\\d?))/html/\\1(?:-[a-z\\d]+)*?-sec(' +
    sectionPath +
    ')\\.htm$',
  'i'
);

function publishedLocation(raw: string) {
  try {
    const url = new URL(raw);
    if (url.origin === origin && !url.username && !url.password) return url;
  } catch {
    // No other origins may be fetched or opened.
  }
  return undefined;
}

export function govInfoSourceUrl(raw: string) {
  const url = publishedLocation(raw);
  if (url && (openLink.test(url.pathname) || contentLink.test(url.pathname)))
    return url.origin + url.pathname;
  return undefined;
}

function statutePinpoints(paragraphs: string[]): ResearchPinpoint[] {
  const levels: string[] = [];
  const pinpoints: ResearchPinpoint[] = [];
  for (const paragraph of paragraphs) {
    let rest = paragraph.trim();
    let marked = false;
    while (true) {
      // GovInfo often prints several identifiers together, e.g. (d)(1).
      const marker = rest.match(
        /^\(([a-z]|\d{1,3}|[ivxlcdm]{1,6}|([a-z])\2)\)(?=\s|\(|$)/i
      );
      if (!marker) break;
      marked = true;
      const token = marker[1];
      const depth = statuteMarkerDepth(token, levels);
      levels[depth] = marker[0];
      levels.length = depth + 1;
      rest = rest.slice(marker[0].length).trim();
    }
    const label = levels.filter(Boolean).join('');
    // An unnumbered penalty or continuation after a nested list can
    // belong to the parent. Preserve its text without guessing a pinpoint.
    if (marked && label)
      pinpoints.push({
        kind: 'statute-subsection',
        label,
        part: 'statute',
        text: paragraph,
      });
  }
  return pinpoints;
}

export async function govInfoStatute(
  section: Section,
  signal: AbortSignal,
  transport: typeof fetch = systemFetch
): Promise<ResearchSource> {
  const url = origin + '/link/uscode/' + section.title + '/' + section.section;
  const citation = section.title + ' U.S.C. § ' + section.section;
  const unverified: ResearchSource = {
    title: citation + ' (lookup link)',
    citation,
    url,
    court: 'U.S. federal statute',
    publisher: 'U.S. Government Publishing Office · GovInfo',
    treatment:
      'GovInfo text was not verified. Check the section and the version in force on the relevant date.',
  };
  try {
    const link = await transport(url + '?link-type=html', {
      signal,
      credentials: 'omit',
      redirect: 'manual',
    });
    const destination = publishedLocation(link.headers.get('location') ?? '');
    await link.body?.cancel();
    const identity = destination?.pathname.match(contentLink);
    if (
      !destination ||
      ![301, 302, 303, 307, 308].includes(link.status) ||
      !identity ||
      identity[3] !== section.title ||
      identity[4].toLowerCase() !== section.section
    )
      return unverified;
    const edition = identity[2];
    const published = destination.origin + destination.pathname;
    const response = await transport(published, {
      signal,
      credentials: 'omit',
      redirect: 'error',
    });
    const html = await boundedHtml(response);
    if (!html) return unverified;
    const documentId = html.match(/<!--\s*documentid:([^\s]+)\s/i)?.[1];
    const editionLabel = html.match(
      /United States Code, (\d{4}) Edition<\//i
    )?.[1];
    const heading = html.match(
      /<!--\s*field-start:head\s*-->([\s\S]*?)<!--\s*field-end:head\s*-->/
    )?.[1];
    const statute = html.match(
      /<!--\s*field-start:statute\s*-->([\s\S]*?)<!--\s*field-end:statute\s*-->/
    )?.[1];
    if (
      documentId?.toLowerCase() !== section.title + '_' + section.section ||
      editionLabel !== edition ||
      !heading ||
      !statute
    )
      return unverified;
    const text = (value: string | null) => value?.replace(/\s+/g, ' ').trim();
    let invalidMarkup = false;
    const parsed = new DOMParser({
      errorHandler: () => {
        invalidMarkup = true;
      },
    }).parseFromString(
      '<html><body>' + heading + statute + '</body></html>',
      'text/html'
    );
    const title = text(
      parsed.getElementsByTagName('h3').item(0)?.textContent ?? null
    );
    const body = parsed.getElementsByTagName('body').item(0);
    const headingSection = title?.match(/^§\s*([^.:\s]+)/)?.[1];
    if (
      invalidMarkup ||
      !title ||
      !body ||
      headingSection?.toLowerCase() !== section.section
    )
      return unverified;
    const paragraphs = Array.from(body.childNodes)
      .filter(node => /^(p|table|div|ul|ol|blockquote)$/i.test(node.nodeName))
      .map(node => text(node.textContent))
      .filter((paragraph): paragraph is string => Boolean(paragraph));
    const excerpt = paragraphs.join('\n\n');
    if (!excerpt) return unverified;
    return {
      ...unverified,
      title: title.slice(0, 260),
      url: published,
      edition: edition + ' U.S. Code edition',
      ...statuteRecord(
        paragraphs,
        statutePinpoints(paragraphs),
        section.subsection
      ),
      excerptKind: 'statute',
      treatment:
        'Source edition only. Amendments, the version in force on a particular date, and judicial treatment were not checked.',
    };
  } catch {
    signal.throwIfAborted();
    return unverified;
  }
}
