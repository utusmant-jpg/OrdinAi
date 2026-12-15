import { load } from 'cheerio';

import type {
  ResearchPinpoint,
  ResearchSource,
} from '../../shared/ordin-research';
import { boundedHtml, type Section, statuteRecord } from './statute-record';

const origin = 'https://uscode.house.gov';
const anchor = /^[a-z0-9]{1,6}(?:-[a-z0-9]{1,6}){0,7}$/i;
export function houseSourceUrl(raw: string) {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    !/^\/us\/usc\/t[1-9]\d?\/s[1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?\/$/.test(
      url.pathname
    )
  )
    return;
  return (
    origin + url.pathname + (anchor.test(url.hash.slice(1)) ? url.hash : '')
  );
}

const plain = (text: string) =>
  text
    .replace(/\u2060/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Read the official public Code page, not its navigation, notes, or search snippet. */
export async function houseStatute(
  section: Section,
  signal: AbortSignal,
  transport: typeof fetch
): Promise<ResearchSource | undefined> {
  const url = houseSourceUrl(
    origin + '/us/usc/t' + section.title + '/s' + section.section + '/'
  );
  if (!url) return;
  const response = await transport(url, {
    signal,
    credentials: 'omit',
    redirect: 'error',
  });
  const html = await boundedHtml(response);
  if (!html) return;
  const $ = load(html);
  const body = $('.statutory-body-container');
  const headline = plain($('.contextHeadline').text());
  const title = plain($('.section-head').text());
  const edition = plain($('.lawsInEffect').text());
  if (
    !headline
      .toLowerCase()
      .startsWith(section.title + ' u.s.c. ' + section.section + ':') ||
    !title.toLowerCase().startsWith('§' + section.section + '.') ||
    !/^Text contains those laws in effect through Public Law \d+-\d+ \([A-Za-z]+ \d+, \d{4}\)\.?$/.test(
      edition
    ) ||
    body.length !== 1 ||
    body.find('script,style,iframe,form,[hidden],[aria-hidden=true]').length
  )
    return;
  const paragraphs: string[] = [];
  const pins: ResearchPinpoint[] = [];
  for (const child of body.children().toArray()) {
    const node = $(child);
    const text = plain(node.text());
    if (!text) continue;
    if (!node.is('p') || !node.attr('class')?.startsWith('statutory-body'))
      return;
    paragraphs.push(text);
    const id = node.attr('id');
    if (!id || !anchor.test(id)) continue;
    const label = id
      .split('-')
      .map(part => '(' + part + ')')
      .join('');
    const visible = text
      .match(/^(?:\([a-z0-9]+\)\s*)+/i)?.[0]
      .replace(/\s/g, '');
    if (visible && label.endsWith(visible))
      pins.push({
        kind: 'statute-subsection',
        label,
        part: 'statute',
        text,
        fragment: id,
      });
  }
  // Fall back rather than dropping unsupported body elements or stray text.
  if (
    !paragraphs.length ||
    plain(body.text()).replace(/\s/g, '') !==
      paragraphs.join('').replace(/\s/g, '')
  )
    return;
  return {
    title: title.slice(0, 260),
    citation: section.title + ' U.S.C. § ' + section.section,
    url,
    court: 'U.S. federal statute',
    publisher:
      'Office of the Law Revision Counsel · U.S. House of Representatives',
    edition: edition.replace(/\.$/, ''),
    ...statuteRecord(paragraphs, pins, section.subsection),
    excerptKind: 'statute',
    treatment:
      'Publication currency as stated by the House. Later amendments, effective dates and judicial treatment were not independently checked.',
  };
}
