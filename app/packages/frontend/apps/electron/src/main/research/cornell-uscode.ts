import { DOMParser } from '@xmldom/xmldom';

import type {
  ResearchPinpoint,
  ResearchSource,
} from '../../shared/ordin-research';
import { systemFetch } from '../network';
import { boundedHtml, type Section, statuteRecord } from './statute-record';
const origin = 'https://www.law.cornell.edu';

function cleanPath(title: string, section: string) {
  return (
    '/uscode/text/' +
    encodeURIComponent(title) +
    '/' +
    encodeURIComponent(section)
  );
}
export function cornellSourceUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      /^\/uscode\/text\/[1-9]\d?\/[1-9]\d{0,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?$/.test(
        url.pathname
      )
    ) {
      const fragment = /^[a-z0-9]{1,6}(?:_[a-z0-9]{1,6}){0,7}$/i.test(
        url.hash.slice(1)
      )
        ? url.hash
        : '';
      return url.origin + url.pathname + fragment;
    }
  } catch {
    // Only exact public U.S. Code section links may be opened.
  }
  return undefined;
}
function elementName(node: unknown) {
  return String((node as { nodeName?: unknown })?.nodeName ?? '').toLowerCase();
}
function elementAttribute(node: unknown, name: string) {
  return String(
    (
      node as { getAttribute?: (attribute: string) => string | null }
    )?.getAttribute?.(name) ?? ''
  );
}
function children(node: unknown) {
  const list = (node as { childNodes?: ArrayLike<unknown> })?.childNodes;
  return list ? Array.from({ length: list.length }, (_, i) => list[i]) : [];
}
function classes(node: unknown) {
  return new Set(elementAttribute(node, 'class').split(/\s+/).filter(Boolean));
}
function words(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}
function structural(node: unknown) {
  const names = classes(node);
  return (
    names.has('subsection') ||
    names.has('paragraph') ||
    names.has('subparagraph') ||
    names.has('clause') ||
    names.has('subclause') ||
    names.has('item') ||
    names.has('subitem') ||
    names.has('continuation')
  );
}
function inlineText(node: unknown, root = true): string {
  if (!node || typeof node !== 'object') return '';
  const type = (node as { nodeType?: number }).nodeType;
  if (type === 3)
    return String((node as { nodeValue?: unknown }).nodeValue ?? '');
  if (type !== 1 || (!root && structural(node))) return '';
  return children(node)
    .map(child => inlineText(child, false))
    .join('');
}
function findSection(node: unknown): unknown {
  if (
    (node as { nodeType?: number }).nodeType === 1 &&
    classes(node).has('section')
  )
    return node;
  for (const child of children(node)) {
    const found = findSection(child);
    if (found) return found;
  }
  return undefined;
}
function directNumber(node: unknown) {
  for (const child of children(node))
    if (
      (child as { nodeType?: number }).nodeType === 1 &&
      elementName(child) === 'span' &&
      classes(child).has('num')
    )
      return elementAttribute(child, 'value');
  return '';
}
function directAnchor(node: unknown) {
  for (const child of children(node))
    if (
      (child as { nodeType?: number }).nodeType === 1 &&
      elementName(child) === 'a' &&
      elementAttribute(child, 'name')
    )
      return elementAttribute(child, 'name');
  return '';
}
export async function cornellStatute(
  section: Section,
  signal: AbortSignal,
  transport: typeof fetch = systemFetch
): Promise<ResearchSource | undefined> {
  const path = cleanPath(section.title, section.section);
  const url = origin + path;
  try {
    const response = await transport(url, {
      signal,
      credentials: 'omit',
      redirect: 'error',
    });
    const html = await boundedHtml(response);
    if (!html) return;
    const statuteMarkup = html.match(
      /<text><div class="text">([\s\S]*?)<\/text>/i
    )?.[1];
    const headingMarkup = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    if (!statuteMarkup || !headingMarkup) return;
    let invalid = false;
    const document = new DOMParser({
      errorHandler: () => {
        invalid = true;
      },
    }).parseFromString(
      '<html><body>' + statuteMarkup + '</body></html>',
      'text/html'
    );
    if (invalid || !document) return;
    const heading = words(headingMarkup.replace(/<[^>]+>/g, ' '));
    const identity = heading.match(
      /^(\d+) U\.S\. Code §\s*([a-z\d-]+)(?=\s|$)/i
    );
    if (
      !identity ||
      identity[1] !== section.title ||
      identity[2].toLowerCase() !== section.section
    )
      return;
    const root = findSection(document.documentElement);
    if (!root) return;
    const pinpoints: ResearchPinpoint[] = [];
    const lines: string[] = [];
    // The rendered indentation is typographic, not structural. For example,
    // (d) and (d)(1) of 28 USC 1332 both have indent0. Walk the nesting
    // and keep continuations on their own parent rather than its last child.
    const process = (node: unknown, parents: string[]) => {
      if ((node as { nodeType?: number }).nodeType !== 1 || !structural(node))
        return;
      const marker = directNumber(node);
      const levels = marker ? [...parents, marker] : parents;
      const anchor = directAnchor(node);
      const path = levels.join('_');
      const text = words(inlineText(node));
      if (text) {
        lines.push(text);
        if (levels.length && (!anchor || path === anchor))
          pinpoints.push({
            kind: 'statute-subsection',
            label: levels.map(token => '(' + token + ')').join(''),
            part: 'statute',
            text,
            ...(anchor ? { fragment: anchor } : {}),
          });
      }
      for (const child of children(node)) process(child, levels);
    };
    for (const child of children(root)) {
      // Some sections, including 42 USC 1983, have no numbered subsections.
      // Preserve the text without creating a fictional pinpoint or copying
      // adjacent source credits and editorial notes.
      if (classes(child).has('content')) {
        const text = words(inlineText(child));
        if (text) lines.push(text);
      } else process(child, []);
    }
    const excerpt = lines.join('\n\n');
    if (!excerpt) return;
    return {
      title: heading.slice(0, 260),
      citation: section.title + ' U.S.C. § ' + section.section,
      url,
      court: 'U.S. federal statute',
      publisher: 'Cornell Legal Information Institute · public unofficial copy',
      ...statuteRecord(lines, pinpoints, section.subsection),
      excerptKind: 'statute',
      treatment:
        'Unofficial public copy. Source edition, amendments, the version in force on a particular date, and judicial treatment were not verified.',
    };
  } catch {
    signal.throwIfAborted();
    return;
  }
}
