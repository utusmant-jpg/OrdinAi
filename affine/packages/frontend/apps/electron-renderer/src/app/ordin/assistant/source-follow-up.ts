import type { DiscoveryBridge } from '@affine/electron/ordin-discovery';

import type { CaseCitation, Message } from '../workspace-state';
import { narrativeBlocks } from './case-timeline';
import { claimParts, refs } from './evidence-check';
import { spokenOrWritten, withoutTitles } from './evidence-locators';

export const caseIntroduction =
  /\b(?:(?:what(?:['’]?s| is| was)|tell me what)\s+(?:this|the|our|my)\s+(?:case|matter)\s+(?:is )?about|(?:case|matter) (?:summary|overview|background)|(?:summari[sz]e|explain|describe|tell me about|overview of) (?:this|the|our|my) (?:case|matter))\b/i;
const followUp =
  /^(?:(?:ok(?:ay)?|and|but|so|please|can you|could you)[, ]+)*(?:where (?:exactly )?(?:(?:does|did|is) (?:it|that|this|the (?:record|file|report)) (?:actually |exactly )?(?:say|show|state|mention|appear|written|stated|found|supported)(?: (?:that|this|it))?|did (?:that|this) come from|did you (?:find|get|see|read) (?:that|this|it)(?: from)?)|(?:show me |cite |what(?:['’]?s| is) )?(?:the |your )?(?:sources?|citations?|support|proof)(?: (?:of|for|behind) (?:that|this|it|those claims))?)(?: exactly| please)?[\s?!.]*$/i;

const strip = (s: string) =>
  s
    .replace(/\[(?:S|E:)\d+(?:[,; ]+(?:S|E:)\d+)*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const sentences = (s: string) =>
  s
    .split(/\r?\n/)
    .flatMap(claimParts)
    .filter(t => /[\p{L}\d]/u.test(strip(t)));
const noise = new Set(
  'about also after against before being case coverage could does english file first from into material materials matter only pages plain report reports recording source stated their there they these this that were what when where which with would your according police department'.split(
    ' '
  )
);
const terms = (s: string) => [
  ...new Set(
    s
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu)
      ?.filter(t => !noise.has(t))
  ),
];
const safe = (s: string) =>
  s
    .replace(/[[\]\\*_<>|]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();

// Names and years cannot be supplied by a later paragraph, the filename or
// the model's own prior answer. This is a literal check, not a truth score.
function details(part: string, sources: CaseCitation[]) {
  const body = withoutTitles(strip(part), sources);
  const pattern =
    /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{Ll}’'-]{2,}|(?:19|20)\d{2})(?![\p{L}\p{N}])/gu;
  return [
    ...new Set(
      [...body.matchAll(pattern)]
        .filter(
          m =>
            (m.index > 0 ||
              /^\d/.test(m[0]) ||
              /^\s+\p{Lu}/u.test(body.slice(m[0].length))) &&
            !noise.has(m[0].toLowerCase()) &&
            !/^(?:The|This|They|For|Two|One|Three|On|And|With|That|From|According|August|September|October|November|December|January|February|March|April|May|June|July)$/.test(
              m[0]
            )
        )
        .map(m => m[0])
    ),
  ];
}
function absent(part: string, rows: CaseCitation[]) {
  const found = new Set(
    rows.flatMap(s => s.text.toLowerCase().match(/[\p{L}\p{N}’'-]+/gu) ?? [])
  );
  return details(part, rows).filter(w => !found.has(w.toLowerCase()));
}

export function overviewNeedsSources(answer: string, sources: CaseCitation[]) {
  return sentences(answer).some(part => {
    const rows = refs(part)
      .map(i => sources[i - 1])
      .filter(s => s && !s.filenameMatch);
    return !rows.length || absent(part, rows).length > 0;
  });
}

// Search with claim words, never by sending a prior answer back as evidence.
// Filenames and media boilerplate in that answer can otherwise turn a general
// source question into a recording-only search.
export function followUpSearch(question: string, previous?: Message) {
  if (!previous?.sources?.length || !followUp.test(question.trim())) return;
  const text = withoutTitles(strip(previous.text), previous.sources);
  return (
    'Case overview ' +
    terms(text)
      .filter(
        w =>
          !/^(?:videos?|audio|footage|transcript|interviews?|frames?|clips?|recordings?)$/.test(
            w
          )
      )
      .slice(0, 40)
      .join(' ')
  );
}

function sameLocation(a: CaseCitation, b: CaseCitation) {
  const loc = (x: string) =>
    x.replace(/,\s*characters? .+$/i, '').toLowerCase();
  return (
    a.sourceId === b.sourceId &&
    a.projectId === b.projectId &&
    loc(a.locator) === loc(b.locator) &&
    (a.locator === b.locator || b.text.includes(a.text)) &&
    (!a.sourceSha256 || a.sourceSha256 === b.sourceSha256)
  );
}

// A new search can rank a previously cited page below its cutoff. Reopen
// that page by stable ID and check the original and reading before using it.
export async function restoreLinks(
  previous: Message,
  live: CaseCitation[],
  reader: DiscoveryBridge,
  active: () => boolean
) {
  const wanted = new Set(refs(previous.text));
  for (const [i, link] of (previous.sources ?? []).entries()) {
    if (!active()) return;
    if (
      !wanted.has(i + 1) ||
      !link.sourceSha256 ||
      link.filenameMatch ||
      live.some(s => sameLocation(link, s))
    )
      continue;
    const page = /^(?:OCR |PDF )?page (\d+)/i.exec(link.locator)?.[1];
    const result = reader.readForQuery
      ? await reader.readForQuery(
          link.projectId,
          link.sourceId,
          terms(link.text).slice(0, 12),
          [],
          page ? Number(page) : undefined
        )
      : await reader.read(link.projectId, link.sourceId);
    if (
      !result.ok ||
      result.value.id !== link.sourceId ||
      result.value.projectId !== link.projectId ||
      result.value.sha256 !== link.sourceSha256
    )
      continue;
    const match = result.value.passages.find(
      p =>
        sameLocation(link, { ...link, locator: p.locator }) &&
        (!link.readingId || link.readingId === p.reading?.readingId) &&
        p.text.includes(link.text)
    );
    if (match)
      live.push({
        ...link,
        sourceName: result.value.name,
        readingState:
          match.reading?.review?.decision === 'confirmed'
            ? 'confirmed'
            : (match.reading?.state ?? link.readingState),
      });
  }
}

// Show the actual wording on a source challenge. The old answer supplies
// search hints only. All quotes and links come from the current scoped read.
export function matchingExcerpts(
  answer: string,
  prior: CaseCitation[],
  live: CaseCitation[],
  follow = false
) {
  const selected: CaseCitation[] = [];
  const lines: string[] = [];
  const parts = sentences(answer).filter(
    part => !/^Matching passages$/i.test(part.trim())
  );
  const rows = live.filter(
    s =>
      !s.filenameMatch &&
      s.locator !== 'File name' &&
      s.readingState !== 'conflict' &&
      s.readingState !== 'uncertain'
  );
  const candidates = rows.flatMap(row =>
    [...narrativeBlocks(spokenOrWritten(row.text))]
      .flatMap(block => claimParts(block.replace(/\s+/g, ' ')))
      .flatMap((sentence, order) => {
        if (!sentence.trim() || sentence.length > 750) return [];
        return [{ row, order, sentence, words: new Set(terms(sentence)) }];
      })
  );
  for (const part of parts.slice(0, 12)) {
    const keywords = terms(withoutTitles(strip(part), prior));
    const cited = refs(part)
      .map(i => prior[i - 1])
      .filter(Boolean);
    const ranked = candidates
      .map(item => {
        const overlap = keywords.filter(t => item.words.has(t)).length;
        const direct = cited.some(c => sameLocation(c, item.row));
        return {
          ...item,
          score:
            overlap || direct
              ? overlap * 3 +
                Number(direct) * 4 +
                Number(/\.pdf$/i.test(item.row.sourceName))
              : 0,
          overlap,
          direct,
        };
      })
      .filter(
        c =>
          (c.direct && c.overlap > 0) ||
          c.overlap >= Math.min(2, Math.max(keywords.length, 1))
      )
      .sort((a, b) => b.score - a.score);
    const used = new Set<string>();
    for (const match of ranked) {
      const { row, words, order } = match;
      if (used.size === 2 || selected.length >= 8) break;
      if (used.has(row.sourceId)) continue;
      used.add(row.sourceId);
      // A notice may state the event in one sentence and name the people
      // in the next. Show both with the same link if each is a match.
      const companion =
        match.overlap &&
        ranked.find(
          other =>
            other.row === row &&
            Math.abs(other.order - order) === 1 &&
            other.overlap >= 2 &&
            keywords.some(k => other.words.has(k) && !words.has(k))
        );
      const excerpts = companion
        ? [match, companion].sort((a, b) => a.order - b.order)
        : [match];
      // Several facts may be supported by different sentences on one
      // page. Reuse the link, deduplicating only the identical quotation.
      const existing = selected.findIndex(s => sameLocation(s, row));
      const ref = existing >= 0 ? existing + 1 : selected.push(row);
      for (const excerpt of excerpts) {
        const line = '- “' + safe(excerpt.sentence) + '” [E:' + ref + ']';
        if (!lines.includes(line)) lines.push(line);
      }
    }
  }
  if (!lines.length)
    return {
      text: 'Which statement do you want to check? I couldn’t locate a matching passage in the selected files.',
      sources: [],
    };
  // Only passages linked in this answer can support a detail. A name on
  // an unrelated retrieved page cannot fill a gap in the quoted account.
  const gaps = new Set(
    follow
      ? parts.flatMap(part => absent(withoutTitles(part, prior), selected))
      : []
  );
  if (gaps.size)
    lines.push(
      'I couldn’t verify these details in the matching passages — ' +
        [...gaps].slice(0, 12).map(safe).join(', ') +
        '.'
    );
  if (follow && parts.length > 1) lines.push('Which statement did you mean?');
  return {
    text: ['Matching passages', ...lines].join('\n\n'),
    sources: selected,
  };
}
