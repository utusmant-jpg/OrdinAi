import { fileKind } from '../file-kind';
import type { CaseCitation, LibraryFile } from '../workspace-state';

export function visualKind(file: LibraryFile) {
  const k = file.sourceFormat === 'image' ? 'Image' : fileKind(file.name);
  return k === 'Image' || k === 'Video' ? k : undefined;
}

export type VisualHit = {
  file: LibraryFile;
  source: CaseCitation;
  seconds?: number;
};
export type VisualIndex = {
  hits: VisualHit[];
  unread: number;
  examined: number;
};
export function visualSeconds(locator: string) {
  const t = /^Frame at (\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)(?=\s|,|$)/i.exec(
    locator
  );
  return t ? Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]) : undefined;
}

// A millisecond clock may refer to a frame indexed with six decimal places.
// Prefer an exact match. Callers must disambiguate multiple tracks or frames.
export function indexedFramesAt<T extends { seconds?: number }>(
  hits: T[],
  seconds: number,
  rounded: boolean
) {
  const exact = hits.filter(h => h.seconds === seconds);
  return exact.length || !rounded
    ? exact
    : hits.filter(
        h =>
          h.seconds !== undefined &&
          Math.round(h.seconds * 1000) === Math.round(seconds * 1000)
      );
}

export async function readVisualIndex(
  files: readonly LibraryFile[],
  projectId: string,
  active: () => boolean,
  progress?: (n: number, total: number) => void,
  consume?: (hits: VisualHit[]) => void
) {
  const bridge = window.ordinDiscovery;
  const items = [
    ...new Map(
      files
        .filter(f => f.projectId === projectId && visualKind(f))
        .map(f => [f.id, f])
    ).values(),
  ];
  const records: VisualHit[][] = [];
  let next = 0,
    unread = 0,
    examined = 0;
  progress?.(0, items.length);
  async function work() {
    while (active() && next < items.length) {
      const i = next++,
        file = items[i],
        video = visualKind(file) === 'Video';
      const hits: VisualHit[] = [];
      try {
        // This is an index lookup, so use the same verified query path as
        // case chat. Opening the original remains a separate operation.
        const result = bridge?.readForQuery
          ? await bridge.readForQuery(projectId, file.id, [])
          : await bridge?.read(projectId, file.id);
        if (!active()) return;
        if (
          result?.ok &&
          result.value.projectId === projectId &&
          result.value.id === file.id &&
          (!result.value.name || result.value.name === file.name)
        ) {
          for (const p of result.value.passages) {
            const seconds = video ? visualSeconds(p.locator) : undefined;
            if (
              (video && seconds === undefined) ||
              !p.text.trim() ||
              (p.reading?.originalSha256 &&
                file.sha256 &&
                p.reading.originalSha256 !== file.sha256)
            )
              continue;
            hits.push({
              file,
              seconds,
              source: {
                sourceId: file.id,
                projectId,
                sourceName: file.name,
                sourceSha256: file.sha256,
                text: p.text,
                locator: p.locator,
                readingId: p.reading?.readingId,
                readingState:
                  p.reading?.review?.decision === 'confirmed'
                    ? 'confirmed'
                    : p.reading?.state,
                visualRegion: p.visualRegion,
              },
            });
          }
        }
      } catch {
        /* A missing original doesn't invalidate the remaining exhibits. */
      }
      if (!active()) return;
      if (consume) consume(hits);
      else records[i] = hits;
      if (!hits.length) unread++;
      examined++;
      if (
        examined === items.length ||
        examined % Math.max(1, Math.floor(items.length / 100)) === 0
      )
        progress?.(examined, items.length);
    }
  }
  await Promise.all([work(), work()]);
  return { hits: records.flat(), unread, examined };
}

const variants = [
  ['grey', 'gray'],
  ['suitcase', 'luggage', 'suitcases'],
  ['backpack', 'rucksack'],
  ['vehicle', 'vehicles', 'car', 'cars', 'automobile'],
  ['cellphone', 'smartphone', 'phone'],
  ['tshirt', 'shirt', 'shirts'],
  ['pants', 'trousers'],
  ['sofa', 'couch'],
  ['bicycle', 'bike'],
  ['woman', 'women'],
  ['man', 'men'],
  ['tire', 'tyre'],
];
const equivalents = new Map(
  variants.flatMap(words => words.map(w => [w, words[0]] as const))
);
const ignore = new Set(
  'the with at in on by of wearing a an and to is that this holding'.split(' ')
);
function terms(text: string) {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\bt[ -]shirt\b/g, 'tshirt')
      .match(/[\p{L}\d]+/gu) ?? []
  ).map(w => equivalents.get(w) ?? w);
}
const collator = new Intl.Collator(undefined, { numeric: true });
export function visualMoment(id: string, seconds?: number, locator = '') {
  return JSON.stringify([
    id,
    seconds,
    seconds === undefined
      ? undefined
      : (locator.match(/\btrack (\d+)/i)?.[1] ?? '0'),
  ]);
}
export function visualMatches(index: VisualIndex, query: string) {
  let tokens = terms(query).filter(t => !ignore.has(t));
  if (!tokens.length) tokens = terms(query);
  const exact = query.trim().toLowerCase();
  const byTime = new Map<string, VisualHit>();
  const literal = new Set<VisualHit>();
  for (const hit of index.hits) {
    if (tokens.length) {
      const words = new Set(terms(hit.source.text));
      if (!tokens.every(t => words.has(t))) continue;
    }
    const id = visualMoment(hit.file.id, hit.seconds, hit.source.locator);
    const samePhrase = !!exact && hit.source.text.toLowerCase().includes(exact);
    if (samePhrase) literal.add(hit);
    if (!byTime.has(id) || samePhrase) byTime.set(id, hit);
  }
  return [...byTime.values()].sort(compareViews(h => literal.has(h)));
}
function compareViews(isLiteral: (h: VisualHit) => boolean) {
  return (a: VisualHit, b: VisualHit) =>
    Number(isLiteral(b)) - Number(isLiteral(a)) ||
    collator.compare(a.file.name, b.file.name) ||
    collator.compare(a.file.id, b.file.id) ||
    (a.seconds ?? 0) - (b.seconds ?? 0);
}
export function visualQuery(text: string) {
  const match =
    /^(?:(?:ok|please)[ ,]+)?(?:find|show|search|list)(?: me)? (?:all |every )?(?:photos?|photographs?|pictures?|images?|video frames?|frames?|stills?|visual matches|visuals)(?: and (?:video )?frames)? (?:of|with|where|showing|for|containing) (.{2,100})$/i.exec(
      text.trim().replace(/[.?!]+$/, '')
    );
  if (
    !match ||
    /\b(?:explain|then|compare|analy[sz]e|or|identify|without|except|not|first|last|before|after|why|how|when|who|also|only|different|same|from|between|hear|says?|speaks?|talks?)\b/i.test(
      match[1]
    )
  )
    return;
  const request = match[0].split(
    / (?:of|with|where|showing|for|containing) /i
  )[0];
  const kind = /\b(?:visuals?|and (?:video )?frames)\b/i.test(request)
    ? undefined
    : /\b(?:frames?|stills?)\b/i.test(request)
      ? 'Video'
      : 'Image';
  return { query: match[1], kind };
}
// Only shortcut an explicit original-frame request. A request for analysis,
// an ambiguous name, or an unsampled moment must reach normal retrieval.
export async function originalFrameReply(
  files: LibraryFile[],
  projectId: string,
  question: string,
  active: () => boolean
) {
  const request =
    /^(?:(?:ok|please)[ ,]+)?(?:show|display|grab|pull up)(?: me)? (?:(?:the|a) )?(?:video frame|frame|still(?: image)?) at (?:exactly )?((?:\d{1,4}:)?[0-5]?\d:[0-5]\d(?:\.\d{1,6})?) (?:from|in|of) (.+)$/i.exec(
      question.trim().replace(/[.?!]+$/, '')
    );
  if (!request || !active()) return;
  const name = request[2].replace(/^["“](.+)["”]$/, '$1').toLowerCase();
  const matches = files.filter(
    f =>
      f.projectId === projectId &&
      f.name.toLowerCase() === name &&
      visualKind(f) === 'Video'
  );
  if (matches.length !== 1) return;
  const seconds = request[1]
    .split(':')
    .reduce((n, part) => n * 60 + Number(part), 0);
  const index = await readVisualIndex(matches, projectId, active);
  if (!active()) return;
  const hits = indexedFramesAt(
    index.hits,
    seconds,
    /\.\d{3}$/.test(request[1])
  );
  const atTime = visualMatches({ ...index, hits }, '');
  if (atTime.length !== 1) return;
  const hit = atTime[0];
  return {
    text:
      '**Frame at ' +
      (hit.seconds === seconds
        ? request[1]
        : hit.source.locator.split(' ')[2]) +
      '** · ' +
      safeName(hit.file.name) +
      ' [E:1]',
    sources: [{ ...hit.source, text: hit.source.text.slice(0, 2000) }],
    contextProjectId: projectId,
    displayEvidence: true as const,
  };
}
function safeName(name: string) {
  return name.replace(/[\r\n[\]*_`<>]/g, ' ');
}
const previewLimit = 12;
function representatives(hits: VisualHit[]) {
  // One representative per file first, then adjacent moments.
  const first = new Map<string, VisualHit>();
  for (const hit of hits)
    if (!first.has(hit.file.id)) first.set(hit.file.id, hit);
  const chosen = [...first.values()].slice(0, previewLimit);
  for (const hit of hits) {
    if (chosen.length === previewLimit) break;
    if (first.get(hit.file.id) !== hit) chosen.push(hit);
  }
  return { chosen, count: hits.length, files: first.size };
}
// Unlike the interactive browser, chat only needs a count and a preview.
// Fold one file at a time so a long case never keeps every frame in memory.
export async function searchVisualReply(
  files: LibraryFile[],
  projectId: string,
  query: string,
  active: () => boolean,
  progress: (n: number, total: number) => void
) {
  let chosen: VisualHit[] = [],
    count = 0,
    matched = 0;
  // Keep the same ordering as Visual search without tokenizing the chosen
  // descriptions again for every subsequent exhibit.
  const exact = query.trim().toLowerCase();
  const ranks = new WeakMap<VisualHit, boolean>();
  const compare = compareViews(h => ranks.get(h) === true);
  const index = await readVisualIndex(
    files,
    projectId,
    active,
    progress,
    hits => {
      const local = visualMatches({ hits, examined: 1, unread: 0 }, query);
      if (!local.length) return;
      count += local.length;
      matched++;
      const best = local.slice(0, previewLimit);
      for (const h of best)
        ranks.set(h, !!exact && h.source.text.toLowerCase().includes(exact));
      chosen = representatives([...chosen, ...best].sort(compare)).chosen;
    }
  );
  if (!active()) return;
  return renderVisualReply(index, { chosen, count, files: matched });
}
export function visualReply(index: VisualIndex, query: string) {
  return renderVisualReply(index, representatives(visualMatches(index, query)));
}
function renderVisualReply(
  index: VisualIndex,
  { chosen, count, files }: ReturnType<typeof representatives>
) {
  if (!chosen.length) return;
  const sources = chosen.map(h => ({
    ...h.source,
    text: h.source.text.slice(0, 2000),
  }));
  const heading =
    '**' +
    count +
    ' matching ' +
    (count === 1 ? 'view' : 'views') +
    ' in ' +
    files +
    ' ' +
    (files === 1 ? 'file' : 'files') +
    '**';
  const detail =
    'Matches in saved visual descriptions.' +
    (count > chosen.length
      ? ' Showing ' +
        chosen.length +
        ' here. Use Visual search in Files for all matches.'
      : '') +
    (index.unread
      ? ' No visual index for ' +
        index.unread +
        ' of ' +
        index.examined +
        ' files.'
      : '');
  return {
    text: [
      heading,
      detail,
      chosen
        .map(
          (h, i) =>
            '- ' +
            safeName(h.file.name) +
            (h.seconds !== undefined
              ? ' · ' + h.source.locator.match(/\d+:\d+:\d+(?:\.\d+)?/)?.[0]
              : '') +
            ' [E:' +
            (i + 1) +
            ']'
        )
        .join('\n'),
    ].join('\n\n'),
    sources,
    contextProjectId: sources[0].projectId,
    displayEvidence: true as const,
  };
}

// Local 9x8 horizontal gradient signature plus color means. Only rank lookalikes,
// never discard an original, infer identity, or use the signature as a digest.
export function signature(rgba: Uint8ClampedArray) {
  const tone = [0, 0, 0],
    edges: number[] = [];
  const lum = (p: number) =>
    rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
  for (let i = 0; i < 72; i++) {
    for (let c = 0; c < 3; c++) tone[c] += rgba[i * 4 + c] / 72;
    if (i % 9 !== 8)
      edges.push(Math.sign(Math.round((lum(i * 4) - lum(i * 4 + 4)) / 6)));
  }
  return { tone, edges };
}
export function distance(
  a: ReturnType<typeof signature>,
  b: ReturnType<typeof signature>
) {
  return (
    a.edges.reduce((d, x, i) => d + Math.abs(x - b.edges[i]), 0) +
    a.tone.reduce((d, x, i) => d + Math.abs(x - b.tone[i]) / 8, 0)
  );
}
