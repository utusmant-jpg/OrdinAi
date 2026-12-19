import { DOMParser } from '@xmldom/xmldom';

import type {
  LegalPinpointPart,
  ResearchPinpoint,
  ResearchSource,
} from '../../shared/ordin-research';
import { systemFetch } from '../network';

const base = 'https://static.case.law/us/';
const maxBytes = 24 * 1024 * 1024;
const supremeCourt = { id: 9009, name: 'Supreme Court of the United States' };
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object';

async function readArchiveText(
  url: string,
  signal: AbortSignal,
  transport: typeof fetch
): Promise<string | undefined> {
  const response = await transport(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
  });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let count = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    count += value.length;
    if (count > maxBytes) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readArchive(
  url: string,
  signal: AbortSignal,
  transport: typeof fetch
): Promise<unknown> {
  const text = await readArchiveText(url, signal, transport);
  if (!text) return;
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

function officiallyCited(
  item: unknown,
  citation: string
): item is Record<string, unknown> {
  return (
    record(item) &&
    Array.isArray(item.citations) &&
    item.citations.some(
      x => record(x) && x.type === 'official' && x.cite === citation
    )
  );
}

function boundedPassage(text: string, limit: number) {
  if (text.length <= limit) return text;
  const sentence = text.lastIndexOf('. ', limit);
  return sentence > limit * 0.5
    ? text.slice(0, sentence + 1)
    : text.slice(0, limit);
}
function opinionExcerpt(text: string, query: string) {
  const excerpt = text.trim();
  if (excerpt.length <= 2500) return excerpt;
  const paragraphs = excerpt
    .split(/\n+/)
    .map(p => p.trim())
    .filter(p => p.length >= 90);
  const conclusion = paragraphs.find(p =>
    /\b(?:we (?:therefore )?(?:hold|conclude)|we have (?:thus )?concluded)\b/i.test(
      p
    )
  );
  const introduction = paragraphs[0] || excerpt;
  const terms = [...new Set(query.toLowerCase().match(/\b[a-z]{4,}\b/g) || [])];
  const matching = paragraphs
    .filter(p => p !== conclusion && p !== introduction)
    .map(p => ({
      p,
      score: terms.filter(t => p.toLowerCase().includes(t)).length,
    }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score)[0]?.p;
  return [
    ...new Set(
      [
        boundedPassage(introduction, 700),
        matching && boundedPassage(matching, 1800),
        conclusion && boundedPassage(conclusion, 1800),
      ].filter(Boolean)
    ),
  ].join('\n[…]\n');
}

function elementName(node: unknown) {
  return String((node as { nodeName?: unknown })?.nodeName ?? '').toLowerCase();
}
function elementClass(node: unknown) {
  return String(
    (
      node as { getAttribute?: (name: string) => string | null }
    )?.getAttribute?.('class') ?? ''
  );
}
function childElements(node: unknown) {
  const list = (node as { childNodes?: ArrayLike<unknown> })?.childNodes;
  return list ? Array.from({ length: list.length }, (_, i) => list[i]) : [];
}
function elementAttribute(node: unknown, name: string) {
  return String(
    (
      node as { getAttribute?: (attribute: string) => string | null }
    )?.getAttribute?.(name) ?? ''
  );
}
function normalizedWords(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}
function cleanPinpointText(text: string) {
  return normalizedWords(text).slice(0, 6000);
}
const opinionParts = new Set([
  'majority',
  'lead',
  'plurality',
  'per_curiam',
  'concurrence',
  'dissent',
]);
function opinionPart(raw: string): LegalPinpointPart {
  return opinionParts.has(raw) ? (raw as LegalPinpointPart) : 'unverified';
}
export function capOpinionPinpoints(
  html: string,
  excerpt?: string
): ResearchPinpoint[] {
  let invalid = false;
  const document = new DOMParser({
    errorHandler: () => {
      invalid = true;
    },
  }).parseFromString(html, 'text/html');
  if (invalid || !document) return [];
  const pinpoints: ResearchPinpoint[] = [];
  let currentPage = '';
  const walkOpinionBlock = (node: unknown, part: LegalPinpointPart) => {
    let raw = '';
    const chunks: { page: string; text: string }[] = [];
    const flush = () => {
      const text = cleanPinpointText(raw);
      if (currentPage && text.length >= 25)
        chunks.push({ page: currentPage, text });
      raw = '';
    };
    const walk = (inner: unknown) => {
      if (!inner || typeof inner !== 'object') return;
      if ((inner as { nodeType?: number }).nodeType === 3) {
        raw += String((inner as { nodeValue?: unknown }).nodeValue ?? '');
        return;
      }
      if ((inner as { nodeType?: number }).nodeType !== 1) return;
      const classes = elementClass(inner);
      if (classes.split(/\s+/).includes('page-label')) {
        flush();
        currentPage =
          elementAttribute(inner, 'data-label') ||
          normalizedWords(
            String((inner as { textContent?: unknown }).textContent ?? '')
          ).replace(/^\*/, '');
        return;
      }
      if (classes.split(/\s+/).includes('footnotemark')) return;
      for (const child of childElements(inner)) walk(child);
    };
    walk(node);
    flush();
    for (const chunk of chunks)
      pinpoints.push({
        kind: 'reporter-page',
        label: chunk.page,
        part,
        text: chunk.text,
        fragment: 'p' + chunk.page,
      });
  };
  const scan = (node: unknown, part?: LegalPinpointPart) => {
    if (!node || typeof node !== 'object') return;
    if ((node as { nodeType?: number }).nodeType !== 1) return;
    const name = elementName(node);
    const classes = new Set(elementClass(node).split(/\s+/).filter(Boolean));
    if (classes.has('page-label')) {
      currentPage =
        elementAttribute(node, 'data-label') ||
        normalizedWords(
          String((node as { textContent?: unknown }).textContent ?? '')
        ).replace(/^\*/, '');
      return;
    }
    if (name === 'article' && classes.has('opinion')) {
      const nextPart = opinionPart(elementAttribute(node, 'data-type'));
      for (const child of childElements(node)) scan(child, nextPart);
      return;
    }
    if (part && ['p', 'blockquote'].includes(name)) {
      walkOpinionBlock(node, part);
      return;
    }
    for (const child of childElements(node)) scan(child, part);
  };
  scan(document.documentElement);
  let selected = pinpoints;
  if (excerpt) {
    const sections = excerpt
      .split('\n[…]\n')
      .map(normalizedWords)
      .filter(section => section.length >= 8);
    selected = pinpoints.filter(pinpoint => {
      const text = normalizedWords(pinpoint.text);
      return sections.some(section =>
        [
          text.slice(0, 80),
          text.slice(-80),
          section.slice(0, 80),
          section.slice(-80),
        ]
          .filter(probe => probe.length >= 8)
          .some(probe => text.includes(probe) && section.includes(probe))
      );
    });
  }
  const bounded: ResearchPinpoint[] = [];
  let size = 0;
  for (const pinpoint of selected) {
    if (bounded.length >= 80 || size + pinpoint.text.length > 60000) break;
    bounded.push(pinpoint);
    size += pinpoint.text.length;
  }
  return bounded;
}

export async function archiveOpinions(
  query: string,
  signal: AbortSignal,
  transport: typeof fetch = systemFetch
): Promise<ResearchSource[]> {
  const results: ResearchSource[] = [];
  const citations = new Map<string, string>();
  for (const match of query.matchAll(
    /\b([1-9]\d{0,2})\s+U\.?\s*S\.?\s+([1-9]\d{0,3})\b/gi
  )) {
    citations.set(match[1] + ' U.S. ' + match[2], match[1]);
    if (citations.size === 3) break;
  }
  const volumes = new Map<string, unknown>();
  for (const [citation, volume] of citations) {
    signal.throwIfAborted();
    try {
      const volumeUrl = base + volume + '/';
      if (!volumes.has(volume))
        volumes.set(
          volume,
          await readArchive(volumeUrl + 'CasesMetadata.json', signal, transport)
        );
      const metadata = volumes.get(volume);
      if (!Array.isArray(metadata)) continue;
      const matches = metadata.filter(item => officiallyCited(item, citation));
      for (const item of matches.slice(0, 3)) {
        if (
          typeof item.file_name !== 'string' ||
          !/^\d{4,5}-\d{2,3}$/.test(item.file_name)
        )
          continue;
        const raw = await readArchive(
          volumeUrl + 'cases/' + item.file_name + '.json',
          signal,
          transport
        );
        if (
          !officiallyCited(raw, citation) ||
          typeof item.id !== 'number' ||
          raw.id !== item.id ||
          raw.file_name !== item.file_name ||
          !record(raw.court) ||
          raw.court.id !== supremeCourt.id ||
          raw.court.name !== supremeCourt.name ||
          typeof raw.name_abbreviation !== 'string' ||
          !raw.name_abbreviation.trim() ||
          !record(raw.casebody)
        )
          continue;
        const opinions = raw.casebody.opinions;
        if (!Array.isArray(opinions)) continue;
        const principal = opinions.find(
          o =>
            record(o) &&
            ['majority', 'lead', 'plurality', 'per_curiam'].includes(
              String(o.type)
            ) &&
            typeof o.text === 'string'
        );
        const excerpt =
          typeof principal?.text === 'string'
            ? opinionExcerpt(principal.text, query)
            : undefined;
        const html = await readArchiveText(
          volumeUrl + 'html/' + item.file_name + '.html',
          signal,
          transport
        );
        const pinpoints = html ? capOpinionPinpoints(html, excerpt) : [];
        results.push({
          title: raw.name_abbreviation.slice(0, 260),
          citation,
          publisher: 'Harvard Caselaw Access Project',
          court: supremeCourt.name,
          date:
            typeof raw.decision_date === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(raw.decision_date)
              ? raw.decision_date
              : undefined,
          treatment:
            'Subsequent treatment and current validity were not checked.',
          url: volumeUrl + 'html/' + item.file_name + '.html',
          excerpt,
          excerptKind: excerpt ? 'opinion' : undefined,
          pinpoints: pinpoints.length ? pinpoints : undefined,
        });
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return results;
}

export function archiveSourceUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.origin === 'https://static.case.law' &&
      !url.username &&
      !url.password &&
      /^\/us\/[1-9]\d{0,2}\/html\/\d{4,5}-\d{2,3}\.html$/.test(url.pathname)
    ) {
      const fragment = /^p\d{1,4}$/.test(url.hash.slice(1)) ? url.hash : '';
      return url.origin + url.pathname + fragment;
    }
  } catch {
    /* Only archive opinion links may be opened. */
  }
  return undefined;
}
