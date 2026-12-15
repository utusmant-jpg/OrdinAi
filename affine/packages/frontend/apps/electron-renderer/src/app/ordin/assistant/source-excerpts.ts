import type { CaseBrainEvent } from '@affine/electron/ordin-case-brain';
import type {
  DiscoveryBridge,
  DiscoveryFile,
  DiscoveryPassage,
} from '@affine/electron/ordin-discovery';

import type { CaseCitation } from '../workspace-state';
import {
  type CaseSelection,
  citationOrigin,
  originalIsCurrent,
} from './case-retrieval';

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const printable = (s: string) => clean(s).replace(/[\\*`<>[\]|_]/g, '\\$&');
const pageOf = (s: string) => Number(/^(?:OCR )?page (\d+)\b/i.exec(s)?.[1]);
const months =
  'January February March April May June July August September October November December'.split(
    ' '
  );
function cite(
  file: DiscoveryFile,
  p: DiscoveryPassage,
  excerpt: string
): CaseCitation {
  return {
    projectId: file.projectId,
    sourceId: file.id,
    sourceName: file.name,
    locator: p.locator,
    text: excerpt,
    ...citationOrigin(p, file),
  };
}
type FetchRows = (
  file: DiscoveryFile,
  page?: number
) => Promise<DiscoveryPassage[]>;

// Restrict a local answer to a single identified opinion and an actual
// reporter disposition line. Discussion of a cited decision is not a holding.
async function disposition(q: string, files: DiscoveryFile[], read: FetchRows) {
  const named = files.filter(f =>
    q.toLowerCase().includes(f.name.toLowerCase())
  );
  const date = new RegExp(
    '\\b(' + months.join('|') + ') (\\d{1,2})(?:,? (\\d{4}))?\\b',
    'i'
  ).exec(q);
  const candidates = named.length
    ? named
    : files.filter(f => {
        if (!date || !/\bopinion\b/i.test(q) || !/\bopinion\b/i.test(f.name))
          return false;
        const m = /(\d{4})[-_](\d\d)[-_](\d\d)/.exec(f.name);
        return (
          m &&
          (!date[3] || m[1] === date[3]) &&
          months[Number(m[2]) - 1]?.toLowerCase() === date[1].toLowerCase() &&
          Number(m[3]) === Number(date[2])
        );
      });
  if (candidates.length !== 1 || candidates[0].sourceFormat !== 'pdf') return;
  const file = candidates[0];
  const page = Number(/\bpage\s+(\d+)\b/i.exec(q)?.[1]);
  if (!page && !/\bopinion\b/i.test(file.name)) return;
  if (/\bpage\s+/i.test(q) && !page) return;
  if (/\bpages\b|\bpage\s+\d+\s*(?:[-–]|and\s+\d)/i.test(q)) return;
  const hits = [];
  for (const p of await read(file, page || undefined)) {
    if (!pageOf(p.locator) || (page && pageOf(p.locator) !== page)) continue;
    const text = p.text.split(/\n(?:Visible features|Description):/i)[0];
    for (const m of text.matchAll(
      /^\s*(\d{1,4}\s+(?:F\.?\s*(?:[234]d|4th)|U\.\s*S\.|S\.\s*Ct\.)\s+\d+,\s*(?:vacated|affirmed|reversed|dismissed)(?: and remanded)?\.)\s*$/gim
    )) {
      hits.push(cite(file, p, m[1]));
    }
  }
  if (hits.length !== 1) return;
  const s = hits[0];
  return {
    text:
      '“' + printable(s.text) + '” (PDF page ' + pageOf(s.locator) + ') [E:1]',
    sources: hits,
  };
}

// An extracted citation can begin or end mid-sentence. Expand only
// within its own transcribed paragraph, never into a visual description.
function sentence(p: DiscoveryPassage, quote: string) {
  const text = clean(
    p.text
      .split(/\n(?:Visible features|Description):/i)[0]
      .replace(
        /^Machine observation \(verify against original\):\s*(?:Transcription:\s*)?/i,
        ''
      )
  );
  const at = text.indexOf(clean(quote));
  if (at < 0) return;
  const end = at + clean(quote).length;
  const before = text.slice(0, at);
  const left =
    before
      .split(
        /(?<=[?!;]|\p{Ll}{3}\.|\d\.)\s+(?=[\p{L}“"])|\b[A-Z]{4,} (?![A-Z]{3,}\b)/u
      )
      .at(-1) ?? '';
  const right = /[.?!]$/.test(clean(quote))
    ? ''
    : (text
        .slice(end, end + 220)
        .match(/^.*?(?:[?!;]|[\p{Ll}\d]{2,}\.)(?=\s|$)/u)?.[0] ?? '');
  const expanded = left + clean(quote) + right;
  if (
    expanded.length <= 460 &&
    /[.!?;]$/.test(expanded) &&
    text.includes(expanded)
  )
    return expanded;
  // Prefer intact source fragments over text truncated inside a name.
  if (right && clean(quote).length + right.length < 350)
    return clean(quote) + right;
  return clean(quote);
}

// Choose dates corroborated in multiple files first. Dates and quotes
// must occur together in the saved page. Never publish a generated event
// description as though it were a quotation or treat a file date as an event.
async function chronology(
  events: CaseBrainEvent[],
  files: DiscoveryFile[],
  read: FetchRows
) {
  const available = new Map(files.map(f => [f.id, f]));
  const dates = new Map<string, Set<string>>();
  const candidates = [];
  for (const e of events) {
    const date = e.sortKey?.slice(0, 10);
    if (e.disputed || !date || !/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    const [year, month, day] = date.split('-');
    const when = months[Number(month) - 1] + ' ' + Number(day) + ', ' + year;
    if (clean(e.when).toLowerCase() !== when.toLowerCase()) continue;
    for (const c of e.citations) {
      const file = available.get(c.sourceId);
      if (
        !file ||
        !file.sha256 ||
        file.sha256 !== c.originalHash ||
        file.projectId !== c.projectId ||
        !pageOf(c.locator) ||
        c.quote.length < 32
      )
        continue;
      const ids = dates.get(date) ?? new Set<string>();
      ids.add(file.id);
      dates.set(date, ids);
      if (
        clean(c.quote).toLowerCase().includes(when.toLowerCase()) &&
        c.quote.length <= 350
      )
        candidates.push({ date, when, file, c });
    }
  }
  candidates.sort(
    (a, b) =>
      (dates.get(b.date)?.size ?? 0) - (dates.get(a.date)?.size ?? 0) ||
      b.c.quote.length - a.c.quote.length
  );
  const used = new Set<string>();
  const matches = [];
  let checked = 0;
  for (const { date, when, file, c } of candidates) {
    if (used.has(date)) continue;
    if (++checked > 24 || matches.length >= 8) break;
    const row = (await read(file, pageOf(c.locator))).find(
      p => p.locator === c.locator && clean(p.text).includes(clean(c.quote))
    );
    if (!row) continue;
    const excerpt = sentence(row, c.quote);
    if (!excerpt) continue;
    matches.push({ date, when, source: cite(file, row, excerpt) });
    used.add(date);
  }
  if (matches.length < 3) return;
  matches.sort((a, b) => a.date.localeCompare(b.date));
  return {
    text:
      'Selected dated passages, in order\n\n' +
      matches
        .map(
          ({ when, source }, i) =>
            '- **' +
            when +
            '** — “' +
            printable(source.text) +
            '” [E:' +
            (i + 1) +
            ']'
        )
        .join('\n'),
    sources: matches.map(m => m.source),
  };
}

export async function sourceExcerpts(
  question: string,
  scope: CaseSelection,
  api: DiscoveryBridge,
  active: () => boolean,
  brain = window.ordinCaseBrain
) {
  const q = clean(question);
  if (q.length > 480) return;
  const timeline =
    scope.wholeCase &&
    /^(?:what happened(?: in (?:this|the) case)?,? in order|(?:show|give) me (?:the |a )?case timeline)[?.!]*$/i.test(
      q
    );
  const ruling =
    /\b(?:disposition|judgment below)\b/i.test(q) &&
    !/\b(?:why|explain|compare|reasoning|dissent|except|difference|history|impact|analy[sz]e)\b/i.test(
      q
    );
  const exchange =
    /\b(?:who (?:asked|answered)|who was (?:asking|answering))\b/i.test(q) &&
    /\bexchange\b/i.test(q);
  if (!timeline && !ruling && !exchange) return;
  const listing = await api.list(scope.projectId);
  if (!listing.ok || !active()) return;
  const files = listing.value.filter(
    f =>
      f.projectId === scope.projectId &&
      (scope.wholeCase || scope.fileIds.includes(f.id))
  );
  const verified = new Set<string>();
  const read: FetchRows = async (file, page) => {
    if (!active() || !file.sha256) return [];
    if (!verified.has(file.id)) {
      if (
        !(await originalIsCurrent(
          api.verifyForQuery ?? api.verifyOriginal,
          file.projectId,
          file.id
        ))
      )
        return [];
      verified.add(file.id);
    }
    const data = api.readForQuery
      ? await api.readForQuery(file.projectId, file.id, [], [], page)
      : await api.read(file.projectId, file.id);
    if (
      !data.ok ||
      data.value.projectId !== file.projectId ||
      data.value.id !== file.id ||
      !active()
    )
      return [];
    return data.value.passages.filter(p => {
      if (page && pageOf(p.locator) !== page) return false;
      if (p.reading?.originalSha256 && p.reading.originalSha256 !== file.sha256)
        return false;
      const state = citationOrigin(p, file).readingState;
      return state !== 'uncertain' && state !== 'conflict';
    });
  };
  if (ruling) return disposition(q, files, read);
  if (exchange) return transcriptExchange(q, files, read);
  if (!brain?.page) return;
  const first = await brain.page(scope.projectId, {
    section: 'timeline',
    size: 100,
  });
  if (first.data.projectId !== scope.projectId || !active()) return;
  const events = [...first.data.timeline];
  if (first.matched > 100) {
    const last = await brain.page(scope.projectId, {
      section: 'timeline',
      size: 100,
      offset: Math.max(100, first.matched - 100),
    });
    if (
      last.data.projectId !== scope.projectId ||
      last.data.updatedAt !== first.data.updatedAt ||
      !active()
    )
      return;
    events.push(...last.data.timeline);
  }
  return chronology(events, files, read);
}

// Speaker numbers are local to one provider request. Use named turns
// only when a corresponding transcript and the timed audio agree on the
// words on BOTH sides of a unique handoff.
async function transcriptExchange(
  q: string,
  files: DiscoveryFile[],
  read: FetchRows
) {
  const named = files.filter(f =>
    q.toLowerCase().includes(f.name.toLowerCase())
  );
  if (
    named.length !== 1 ||
    !/\.(?:mp3|m4a|wav|mp4|webm|ogg|flac)$/i.test(named[0].name)
  )
    return;
  const audio = named[0];
  const stem = audio.name.replace(/\.[^.]+$/, '').toLowerCase();
  const pdfs = files.filter(f => f.name.toLowerCase() === stem + '.pdf');
  const topic = /\babout ["“]?([\p{L} '-]{4,90}?)["”]?(?: near | at |[?.])/iu
    .exec(q)?.[1]
    ?.trim()
    .toLowerCase();
  if (!topic || topic.split(' ').length < 2 || pdfs.length !== 1) return;
  const pdf = pdfs[0];
  const transcript = (p: DiscoveryPassage) =>
    clean(
      p.text.split(/\nVisible features:/i)[0].replace(/^\s*\d{1,2}\s+/gm, '')
    );
  const rows = (await read(pdf)).filter(p => pageOf(p.locator));
  const hits = rows.filter(p => transcript(p).toLowerCase().includes(topic));
  if (hits.length !== 1) return;
  const page = hits[0];
  const content = transcript(page);
  const pos = content.toLowerCase().indexOf(topic);
  const match =
    /^([^?]{0,100}\?) ((?:MR\.|MS\.|MRS\.|(?:CHIEF )?JUSTICE) [A-Z'-]+): ([^?!]{15,400}?[.!])(?: |$)/.exec(
      content.slice(pos)
    );
  if (!match) return;
  const head = content.slice(0, pos);
  const prompt = (head.split(/[.!?] |: /).at(-1) ?? '') + match[1];
  if (prompt.length > 300 || prompt.length < 14) return;
  const before = rows.find(p => pageOf(p.locator) === pageOf(page.locator) - 1);
  const label = /\b((?:(?:CHIEF )?JUSTICE|MR\.|MS\.|MRS\.) [A-Z'-]+):/g;
  const here = [...head.matchAll(label)].at(-1);
  const from = here ? page : before;
  const asker =
    here?.[1] ??
    (before && [...transcript(before).matchAll(label)].at(-1)?.[1]);
  if (
    !from ||
    !asker ||
    asker === match[2] ||
    !match[3].toUpperCase().includes(asker)
  )
    return;
  const speech = (await read(audio)).filter(
    p => p.locator.startsWith('Audio ') && /speech segment/.test(p.locator)
  );
  const words = (p: DiscoveryPassage) =>
    clean(
      p.text.replace(/^.*?Speaker (?:\d+|unassigned)(?: \([^)]+\))?:\s*/, '')
    );
  const offsets = speech.flatMap((p, i) =>
    words(p).toLowerCase().includes(topic) ? [i] : []
  );
  if (offsets.length !== 1) return;
  const index = offsets[0];
  if (/near (?:the )?(?:very )?end/i.test(q) && index < speech.length * 0.75)
    return;
  const passages = [speech[index]];
  const phrase = prompt + ' ' + match[3];
  while (!passages.map(words).join(' ').includes(phrase)) {
    const next = speech[index + passages.length];
    if (
      !next ||
      passages.length >= 4 ||
      next.locator.split('track ').at(-1) !==
        speech[index].locator.split('track ').at(-1)
    )
      return;
    passages.push(next);
  }
  const sources = passages.map(p => ({
    ...cite(audio, p, p.text),
    unconfirmedSpeech: true as const,
  }));
  const audioRefs = sources.map((_, i) => '[E:' + (i + 1) + ']').join(' ');
  const by = cite(pdf, from, from.text);
  const response = cite(pdf, page, page.text);
  return {
    text:
      '**' +
      asker +
      '** asked, “' +
      printable(prompt) +
      '” [E:' +
      (sources.length + 1) +
      '] ' +
      audioRefs +
      '\n\n**' +
      match[2] +
      '** answered, “' +
      printable(match[3]) +
      '” [E:' +
      (sources.length + 2) +
      '] ' +
      audioRefs,
    sources: [...sources, by, response],
  };
}
