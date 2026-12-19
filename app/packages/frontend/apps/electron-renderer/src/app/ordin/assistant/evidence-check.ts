import type { CaseCitation } from '../workspace-state';
import { mentionsEvent, requestedEvents } from './event-dates';
import {
  checkOffsets,
  supportedPosture,
  withoutTitles,
} from './evidence-locators';
import { compareQuote } from './quote-verification';

// Tight checks for values for which a near match is a different answer.
// Keep the original spelling. In particular, 001, 1 and 1.0 are distinct.
const identifier =
  /(?<![\p{L}\p{N}_])(?:[\p{L}\p{N}]+(?:[-_/][\p{L}\p{N}]+)+(?:\.\d+)*|[A-Za-z]{1,8}\d{4,}(?:\.\d+)*)(?![\p{L}\p{N}_]|[-./]\d)/gu;
const amount =
  /(?<![\p{L}\p{N}_])[-+−]?(?:[$€£]\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*\.\d+%?|\d[\d,]*%)(?![\p{L}\p{N}_])/gu;
const fragment = /(?<![\p{L}\p{N}])\.\d+(?![\p{L}\p{N}])/gu;
const ref = /\[(?:S|E:)([1-9]\d{0,2})(?:\s*[,; ]\s*(?:S|E:)[1-9]\d{0,2})*\]/g;
const words = /(?:“([^”\n]+)”|"([^"\n]+)")/gu;
const absent =
  /\b(?:not\s+(?:list(?:ed)?|show(?:n)?|contain|include[d]?|appear|found|present)|no\s+(?:match|record|entry)|missing|absent|could(?:n['’]t| not) find)\b/i;

function ids(text: string) {
  return Array.from(text.matchAll(identifier), m => m[0]).filter(v =>
    /\d.*\d/.test(v)
  );
}
export function refs(text: string) {
  return [...text.matchAll(ref)].flatMap(m =>
    [...m[0].matchAll(/(?:S|E:)(\d+)/g)].map(x => Number(x[1]))
  );
}
// A date printed in a filename does not establish when an event occurred.
// Compare full calendar dates only. Use US order for ambiguous numeric dates.
const monthNames = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const calendarDate =
  /\b(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[/-](\d{1,2})[/-](\d{4})|(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}))(?=\b|T\d)/gi;

export function calendarDates(text: string) {
  // Filed orders also use "the 3rd day of October, 2024".
  const dated = text.replace(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:(?:day\s+)?of\s+)?([a-z]{3,9}\.?),?\s+(\d{4})\b/gi,
    '$2 $1, $3'
  );
  return Array.from(dated.matchAll(calendarDate), m => {
    const year = Number(m[1] ?? m[6] ?? m[9]);
    const month = m[7]
      ? monthNames.indexOf(m[7].slice(0, 3).toLowerCase()) + 1
      : Number(m[2] ?? m[4]);
    const day = Number(m[3] ?? m[5] ?? m[8]);
    const stamp = new Date(Date.UTC(year, month - 1, day));
    if (stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day)
      return '';
    return stamp.toISOString().slice(0, 10);
  });
}

// Preserve word order, numbers, negations and case. Typographic substitutions,
// line wrapping and a trailing editorial comma do not change the words.
// An ellipsis cannot be used to elide a disputed word such as "not".
function quoteText(value: string) {
  return value
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑]/g, '-')
    .replace(/(?<!\d)(?:…|\.{3})(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function supportedQuote(q: string, source: CaseCitation) {
  if (q === source.sourceName) return true;
  const quote = quoteText(q).replace(/,$/, '');
  if (!quote) return false;
  const match = compareQuote(quote, quoteText(source.text));
  return match.startsWith('Exact') || match.startsWith('Matches');
}

// Check literal sums in hundredths. Decline to interpret rounding, ambiguous
// thousands separators or mixed currencies as a verified calculation.
function badSum(text: string) {
  for (const m of text.matchAll(
    /([$€£]?\d+(?:\.\d{1,2})?)\s*([+-])\s*([$€£]?\d+(?:\.\d{1,2})?)\s*=\s*(-?[$€£]?\d+(?:\.\d{1,2})?)/gu
  )) {
    const values = [m[1], m[3], m[4]];
    if (new Set(values.map(s => s.replace(/[-.\d]/g, ''))).size > 1)
      return true;
    const [a, b, c] = values.map(s => {
      const [n, d = ''] = s.replace(/[-$€£]/g, '').split('.');
      return BigInt(n + d.padEnd(2, '0')) * (s.startsWith('-') ? -1n : 1n);
    });
    if ((m[2] === '+' ? a + b : a - b) !== c) return true;
  }
  return false;
}

type CheckedSource = {
  source: CaseCitation;
  ids: Set<string>;
  amounts: Set<string>;
  dates: Set<string>;
};

// Detect literal reversals without trying to infer who a pronoun refers to.
// "A did not see B" cannot support "A saw B", even if the file mentions B.
const statements =
  /\b([A-Z][\p{L}'’-]+(?: [A-Z][\p{L}'’-]+){0,2}|[Tt]he (?:witness|officer|driver|caller))\s+(did not |didn't |never )?(see|saw|hear|heard|sign|signed|receive|received|call|called|report|reported|enter|entered)\s+((?:the |a |an )?[\p{L}'’-]+(?: [\p{L}'’-]+)?)/gu;
function assertions(text: string) {
  return [...text.matchAll(statements)].map(m => ({
    who: m[1].toLowerCase(),
    negative: !!m[2],
    verb: m[3]
      .replace(/^saw$/, 'see')
      .replace(/^heard$/, 'hear')
      .replace(/ed$/, '')
      .replace(/^receiv$/, 'receive'),
    object: m[4]
      .toLowerCase()
      .replace(/^(?:the|an?) /, '')
      .split(' ')[0],
  }));
}
function contradiction(text: string, cited: CheckedSource[]) {
  for (const claim of assertions(text)) {
    const known = cited
      .flatMap(c => assertions(c.source.text))
      .filter(k => k.verb === claim.verb && k.object === claim.object);
    if (
      !known.length ||
      known.some(k => k.who === claim.who && k.negative === claim.negative)
    )
      continue;
    if (
      known.some(k => k.who === claim.who) ||
      (!claim.who.startsWith('the ') &&
        known.every(k => !k.who.startsWith('the ')))
    )
      return true;
  }
  return false;
}

// Only compare explicit clock equivalences. Two independently reported times
// (a spoken time and a form entry, for example) may genuinely disagree.
function conflictingClock(text: string) {
  const conversion =
    /(?<![\d:])([01]?\d|2[0-3]):?([0-5]\d)(?:\s*(?:hours|hrs))?\s*(?:\(\s*|=\s*|,?\s*(?:or|equivalent to|that is|i\.e\.,?)\s+)(1[0-2]|0?[1-9]):([0-5]\d)\s*([ap])\.?m\.?/gi;
  return [...text.matchAll(conversion)].some(
    m =>
      Number(m[1]) !==
        (Number(m[3]) % 12) + (m[5].toLowerCase() === 'p' ? 12 : 0) ||
      m[2] !== m[4]
  );
}

// A transcript of instructions to fill in a form is not the form. Require
// the reading of the written field itself, in the same cited passage.
function unsupportedEntry(clause: string, cited: CheckedSource[]) {
  if (
    !/\b(?:(?:hand)?written (?:on|in|into)|(?:entered|wrote|filled in) (?:on|in|into)|(?:hand)?written (?:time|date)|(?:form|sheet) (?:itself )?(?:shows|reads|states|bears|carries|gives|lists))\b/i.test(
      clause
    )
  )
    return false;
  if (
    /\b(?:unclear|cannot confirm|does not establish|not verified|cannot tell|cannot determine)\b/i.test(
      clause
    )
  )
    return false;
  const times = [
    ...clause.matchAll(/(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![:\d])/g),
  ].map(m => m[0]);
  if (!times.length && !/\b(?:time|date|form|sheet)\b/i.test(clause))
    return false;
  return !cited.some(({ source }) => {
    if (
      source.unconfirmedSpeech ||
      !/^(?:(?:OCR|AI) )?page \d+|^image\b/i.test(source.locator)
    )
      return false;
    const fields = source.text
      .split(/\n/)
      .filter(
        row =>
          /\b(?:handwrit(?:ten|ing)|completed form|signed (?:and dated|at)|(?:date|time)(?: of signature)?\s*[:=])/i.test(
            row
          ) &&
          !/\b(?:speaker|interviewer|inaudible|please (?:put|write))\b/i.test(
            row
          )
      );
    return (
      fields.length > 0 &&
      times.every(t =>
        fields.some(row =>
          new RegExp('(?<![0-9:])' + t + '(?![:0-9])').test(row)
        )
      )
    );
  });
}

// When a page is challenged about a specific dotted identifier, use the
// actual values in the selected text. Never "correct" the proposed suffix
// using a near match from a different source or a different page.
function verifySuffix(question: string, sources: CaseCitation[]) {
  if (
    !/\bsuffix(?:es)?\b/i.test(question) ||
    !/\b(?:does|whether|is|check|verify)\b/i.test(question)
  )
    return;
  const filenames = [...question.matchAll(/["“]([^"”\n]+\.pdf)["”]/gi)];
  const pages = [...question.matchAll(/\bpage\s+(\d+)\b/gi)];
  const candidates = ids(
    question.replace(/["“][^"”\n]+\.pdf["”]/gi, '')
  ).filter(v => /\.\d+$/.test(v));
  if (filenames.length !== 1 || pages.length !== 1 || candidates.length !== 1)
    return;
  const target = candidates[0],
    base = target.slice(0, target.lastIndexOf('.'));
  const file = filenames[0][1].toLowerCase(),
    page = Number(pages[0][1]);
  const matches = new Map<string, number>();
  const documents = new Set<string>();
  for (const [i, s] of sources.entries()) {
    if (
      s.sourceName.toLowerCase() !== file ||
      Number(/^(?:(?:OCR|AI)\s+)?Page\s+(\d+)\b/i.exec(s.locator)?.[1]) !== page
    )
      continue;
    if (s.readingState === 'conflict' || s.readingState === 'uncertain') return;
    documents.add(s.sourceId);
    for (const value of ids(s.text)) {
      if (
        value.startsWith(base + '.') &&
        /^\d+$/.test(value.slice(base.length + 1)) &&
        !matches.has(value)
      )
        matches.set(value, i + 1);
    }
  }
  if (documents.size !== 1 || !matches.size) return;
  const listed = Array.from(matches, ([id, n]) => id + ' [S' + n + ']').join(
    ', '
  );
  const outcome = matches.has(target)
    ? 'I found ' + target + ' [S' + matches.get(target) + '].'
    : 'I did not find ' +
      target +
      ' in the retrieved text for page ' +
      page +
      '.';
  return outcome + ' The matching identifiers on that page are ' + listed + '.';
}

// A period inside a name or title does not end the claim. Splitting there
// strands the citation on the surname and can leave a broken Markdown span.
export function claimParts(line: string) {
  if (line.includes('|')) return [line];
  const parts: string[] = [];
  // Mask quoted punctuation without changing offsets. A multi-sentence
  // quotation must not merge unrelated sentences before or after it.
  const visible = line.replace(words, q => 'Q'.repeat(q.length));
  // A citation placed after a full stop ends that sentence too. Keep
  // adjacent markers together, including after closing quotation marks.
  const trailing =
    /(?:[.!?]|Q)(?:\s*\[(?:S|E:)\d+(?:\s*[,; ]\s*(?:S|E:)\d+)*\])+\s+(?=[A-Z0-9“"*])/g;
  const cuts = new Set<number>();
  for (const m of visible.matchAll(trailing)) {
    if (
      m[0].startsWith('Q') &&
      !/[.!?]["”]/.test(line.slice(Math.max(0, m.index - 1), m.index + 1))
    )
      continue;
    cuts.add(m.index + m[0].trimEnd().length);
  }
  const marker = line.match(/^\s*\d+[.)]\s+/)?.[0].length ?? 0;
  const boundary =
    /[.!?]\s+(?!\s|(?:[([]?(?:\d{1,4}:)?[0-5]?\d:[0-5]\d(?:\.\d+)?[)\]]?\s*)?\[(?:S|E:)\d)/g;
  let start = 0;
  for (const split of visible.matchAll(boundary)) {
    const end = split.index + 1;
    if (
      end <= marker ||
      (split[0][0] === '.' &&
        /(?:\b[A-Z]|\b(?:Mr|Mrs|Ms|Dr|Prof|Sgt|Lt|Capt|Cpt|Ofc|Det|Hon|No|no|Dept|Jr|Sr|vs?|[Pp]p?|[Vv]ol|[Ee]x|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|[aApP]\.[mM]|e\.g|i\.e))\.$/.test(
          visible.slice(Math.max(0, end - 8), end)
        ))
    )
      continue;
    cuts.add(end);
  }
  for (const end of [...cuts].sort((a, b) => a - b)) {
    parts.push(
      start === 0 ? line.slice(0, end) : line.slice(start, end).trimStart()
    );
    start = end;
  }
  parts.push(start === 0 ? line : line.slice(start).trimStart());
  return parts;
}

// If a model omitted a citation or combined unsupported claims, retain
// literal activity fields independently of its prose. Never repair a
// citation by attaching it to an unverified model sentence.
function activityFields(
  question: string,
  sources: CaseCitation[],
  kept: string
) {
  if (!/\b(?:date|dates|when)\b/i.test(question)) return [];
  const pairs = [
    ...question.matchAll(
      /\bpage\s+(\d{1,6})\s+(?:of|in)\s+["“]([^"”\n]+\.pdf)["”]|["“]([^"”\n]+\.pdf)["”],?\s+page\s+(\d{1,6})\b/gi
    ),
  ];
  if (!pairs.length || pairs.length > 8) return [];
  const lines: string[] = [];
  for (const pair of pairs) {
    const name = (pair[2] ?? pair[3]).trim().toLowerCase(),
      page = Number(pair[1] ?? pair[4]);
    const matches = sources
      .map((s, i) => ({ s, i }))
      .filter(
        ({ s }) =>
          s.sourceName.toLowerCase() === name &&
          Number(/^(?:(?:OCR|AI)\s+)?Page\s+(\d+)\b/i.exec(s.locator)?.[1]) ===
            page
      );
    if (
      new Set(matches.map(({ s }) => s.sourceId)).size !== 1 ||
      matches.some(
        ({ s }) =>
          s.readingState === 'uncertain' || s.readingState === 'conflict'
      )
    )
      continue;
    const fields = new Map<string, number>();
    for (const { s, i } of matches) {
      for (const match of s.text.matchAll(
        /^[\t |*–-]*(?:Date of Activity|Activity Date)[\t :|*]*((?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/\d{4})(?=[\s|*]|$)/gim
      )) {
        if (!fields.has(match[1])) fields.set(match[1], i + 1);
      }
    }
    if (fields.size !== 1) continue;
    for (const [date, index] of fields) {
      if (
        kept
          .split('\n')
          .some(line => line.includes(date) && refs(line).includes(index))
      )
        continue;
      lines.push(
        'Activity date in the reading of page ' +
          page +
          ' — ' +
          date +
          ' [S' +
          index +
          ']'
      );
    }
  }
  return lines;
}

function supported(
  text: string,
  cited: CheckedSource[],
  proposed: Set<string>
) {
  const body = text.replace(ref, ' ');
  // A generated minus sign and digit stuck to a word (e.g. “floor−8”)
  // must occur in the source, just like any other identifier.
  for (const token of body.matchAll(/[\p{L}]+−\d+/gu))
    if (!cited.some(c => c.source.text.includes(token[0]))) return false;
  if (conflictingClock(body) || badSum(body) || contradiction(body, cited))
    return false;
  // A filename, a sample offset and the time burned into an image are distinct.
  if (
    /\b(?:recorded|captured|recording date|date of capture)\b/i.test(body) &&
    /\b(?:file ?name|upload date|published|publication date)\b/i.test(body) &&
    !/\b(?:not|cannot|unknown|unclear|doesn.t|isn.t)\b/i.test(body)
  )
    return false;
  for (const m of body.matchAll(
    /\b(?:[Cc]ase|[Ii]nvoice|[Aa]ccount|[Rr]eport|[Bb]adge|[Rr]eceipt)\s*(?:[Nn](?:o\.?|umber)|ID|#)\s*[:#]?\s*(\d{2,})(?![\w./-])/g
  )) {
    if (
      !cited.some(c =>
        new RegExp('(?<![\\w./-])' + m[1] + '(?![\\w/-]|\\.\\d)').test(
          c.source.text
        )
      )
    )
      return false;
  }
  const sources = cited.map(c => c.source);
  const observation = withoutTitles(body, sources);
  if (!supportedPosture(observation, sources)) return false;
  const content = checkOffsets(observation, sources);
  if (content === undefined) return false;
  const disputed = sources.some(
    s => s.readingState === 'conflict' || s.readingState === 'uncertain'
  );
  // A qualification cannot make an invented number into a possible reading.
  if (disputed) {
    for (const m of content.matchAll(/\b\d{3,}\b/g)) {
      const token = new RegExp('\\b' + m[0] + '\\b');
      if (!sources.some(s => token.test(s.text))) return false;
    }
  }
  if (
    disputed &&
    // A neutral proposed question does not assert the answer. Keep the
    // remaining quote, identifier, date and offset checks in force.
    !(
      /\?\s*[.*_]*$/.test(content.trim()) &&
      /^(?:[\s*#_\d().-]*)(?:(?:proposed |open |cross[- ]examination )?question\s*:\s*)?(?:what|how|when|where|which|who)\b/i.test(
        content
      ) &&
      !/\b(?:assuming|given|since|isn.t it true|as you)\b/i.test(content)
    ) &&
    !/\b(?:disagrees?|conflicts?|uncertain|unclear|cannot verify|cannot confirm|cannot determine|unreadable|could not confirm|ambiguous|illegible|inconclusive|appears? to|seems? to|may (?:read|say|show)|might (?:read|say|show))\b/i.test(
      content
    )
  ) {
    // An attributed account reports what a source says. It cannot establish
    // the value of a disputed field, even when that value occurs in the text.
    const attribution =
      /\b(?:according to|(?:both (?:sources|accounts|records|reports|documents|exhibits|files)|affidavit|transcript|caller|report|narrative|witness|document|statement|order|reading|interview|recording|account|text|speaker|officer|letter|photo(?:graph)?|image|frame|picture|video)\s+(?:also\s+)?(?:(?:does |do )?not (?:say|state|record|specify|indicate|identify)|says?|said|states?|reports?|describes?|notes?|indicates?|mentions?|adds?|records?|recounts?|alleges?|writes?|reads?|shows?|depicts?))\b/i;
    if (
      !attribution.test(content) ||
      /\b(?:badge|plate|number|code|identifier|serial|amount|date|invoice|account)\b/i.test(
        content
      )
    )
      return false;
  }
  if (
    calendarDates(content).some(
      date => !date || !cited.some(c => c.dates.has(date))
    )
  )
    return false;
  // "24-hour notation" describes the answer format, not a source ID.
  const fields = ids(
    content.replace(
      /\b(?:12|24)-hour(?=\s+(?:format|notation|clock|time)\b)/gi,
      ' '
    )
  );
  for (const value of fields) {
    if (cited.some(s => s.ids.has(value))) continue;
    // Hyphenated quantities are not inventory identifiers. Only accept
    // an independently recorded count, never a substring of an ID.
    const quantity =
      /^(\d+)-(box|carton|item|crate|page|file|unit|person|minute|second|hour)$/i.exec(
        value
      );
    if (
      quantity &&
      !/\b(?:id|number|identifier|code|serial|plate)\b/i.test(body)
    ) {
      const [, count, noun] = quantity;
      const literal = new RegExp(
        '(?<![\\w./-])' + count + '\\s+' + noun + '(?:s|es)?\\b',
        'i'
      );
      if (cited.some(({ source: s }) => literal.test(s.text))) continue;
    }
    // A reformatted date has already passed the calendar check above.
    // Do not also require a literal identifier match for an event date.
    if (
      !/\b(?:identifiers?|numbers?|ids?|codes?|dockets?)\b|#/i.test(body) &&
      /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})$/.test(value) &&
      calendarDates(value).some(d => d && cited.some(c => c.dates.has(d)))
    )
      continue;
    // An absent value can be repeated as the subject of a negative answer.
    // This exception never supplies an ID for an affirmative list.
    const before =
      body
        .slice(0, body.indexOf(value))
        .split(/[,;]|\bbut\b/i)
        .pop() ?? '';
    const after = body.slice(body.indexOf(value) + value.length);
    if (
      !proposed.has(value) ||
      !cited.length ||
      !(
        absent.test(before) ||
        /^\s+(?:is\s+)?(?:not listed|missing|absent|does not appear)\b/i.test(
          after
        )
      )
    )
      return false;
  }
  for (const m of content.matchAll(fragment)) {
    if (
      !/\b(?:base|suffix(?:es)?|identifiers?|case (?:number|id)s?)\b/i.test(
        body
      ) &&
      !cited.some(c => c.ids.size)
    )
      continue;
    if (!cited.some(s => [...s.ids].some(value => value.endsWith(m[0]))))
      return false;
  }
  // Only compare independent numbers. A dotted suffix belongs to its ID.
  const plain = content.replace(identifier, ' ');
  for (const m of plain.matchAll(amount)) {
    if (!cited.some(s => s.amounts.has(m[0]))) return false;
  }
  for (const match of body.matchAll(words)) {
    const quote = match[1] ?? match[2];
    if (
      quote.trim().split(/\s+/).length >= 3 &&
      !cited.some(s => supportedQuote(quote, s.source))
    )
      return false;
  }
  return true;
}

// Restore a requested date from the actual sentence that carries it.
// Never attach a later citation to uncited generated prose. Ambiguous
// readings and conflicting dates still go through the normal rewrite.
function eventReadings(
  question: string,
  answer: string,
  kept: string,
  sources: CaseCitation[]
) {
  const roles = requestedEvents(question);
  if (!roles.length) return [];
  const observed = new Set(calendarDates(answer).filter(Boolean));
  const lines: string[] = [];
  for (const role of roles) {
    if (
      claimParts(kept).some(
        line =>
          mentionsEvent(line, role) &&
          calendarDates(line).some(Boolean) &&
          refs(line).length
      )
    )
      continue;
    const found = new Map<string, string>();
    for (const n of new Set(refs(answer))) {
      const s = sources[n - 1];
      if (
        !s ||
        s.readingState === 'uncertain' ||
        s.readingState === 'conflict' ||
        s.filenameMatch ||
        !/^(?:(?:AI |OCR )?page \d+|Paragraph \d+|Sheet |Line \d+)/i.test(
          s.locator
        )
      )
        continue;
      for (const raw of s.text.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/)) {
        const sentence = raw.trim();
        if (
          sentence.length > 300 ||
          /[[\]<>|\x60*_\\“”"]/.test(sentence) ||
          !mentionsEvent(sentence, role) ||
          roles.some(r => r !== role && mentionsEvent(sentence, r))
        )
          continue;
        const dates = calendarDates(sentence);
        if (dates.length !== 1 || !dates[0]) continue;
        if (!found.has(dates[0]))
          found.set(dates[0], '“' + sentence + '” [S' + n + ']');
      }
    }
    if (found.size === 1) {
      const [[date, sentence]] = [...found];
      if (observed.has(date)) lines.push(sentence);
    }
  }
  return lines;
}

// A correct quotation from a later turn is not proof of who opened a call.
function wrongOpening(
  part: string,
  cited: CheckedSource[],
  all: CheckedSource[]
) {
  if (
    !/\b(?:opened|began|started|initiated)\s+(?:the |this )?(?:call|conversation|interview|exchange|recording)\b|\b(?:spoke|talked)\s+first\b|\bfirst (?:speaker|voice|words|utterance)\b/i.test(
      part.replace(words, '')
    )
  )
    return false;
  const start = (s: CaseCitation) => {
    const m = /^Audio (\d+):(\d\d):(\d\d(?:\.\d+)?)/i.exec(s.locator);
    return m
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : undefined;
  };
  const track = (s: CaseCitation) =>
    /recording index, track (\d+)/.exec(s.locator)?.[1];
  const speech = cited.map(c => c.source).filter(s => start(s) !== undefined);
  return (
    speech.length > 0 &&
    speech.every(s => {
      const segment = /speech segment (\d+)/.exec(s.locator);
      return (
        (segment && Number(segment[1]) > 1) ||
        all.some(
          ({ source: p }) =>
            p.sourceId === s.sourceId &&
            p.projectId === s.projectId &&
            track(p) === track(s) &&
            (/speech segment \d+/i.test(p.locator) ||
              /^Machine transcript/i.test(p.text)) &&
            (start(p) ?? Infinity) < (start(s) ?? -Infinity)
        )
      );
    })
  );
}

/** Checks literal source support. This does not certify semantic entailment.
 * Run before saving, suggesting follow-ups or writing to case memory. */
export function checkEvidenceAnswer(
  question: string,
  answer: string,
  sources: CaseCitation[]
) {
  const suffixAnswer = verifySuffix(question, sources);
  if (suffixAnswer) return { text: suffixAnswer, withheld: false };
  const proposed = new Set(ids(question));
  const checked = sources.map(row => {
    const source = row.locator === 'File name' ? { ...row, text: '' } : row;
    return {
      dates: new Set(calendarDates(source.text)),
      source,
      ids: new Set(ids(source.text)),
      amounts: new Set([...source.text.matchAll(amount)].map(m => m[0])),
    };
  });
  const onlyIds =
    /\b(?:identifiers|ids|case (?:numbers|identifiers))\b/i.test(question) &&
    /\b(?:no other numbers|(?:identifiers|ids|numbers) only)\b/i.test(question);
  const verified = new Map<string, number>();
  let withheld = false;
  let timeConflict = false;
  let entryConflict = false;
  const disputed = new Set<number>();
  let citedAnything = false;
  const requestedCodes =
    /\b(?:codes?|identifiers?|serial numbers?|plates?)\b/i.test(question);
  // A trailing file/page label belongs to the preceding sentence. Collapse
  // only metadata that agrees with the cited row, before sentence splitting.
  // A wrong label must fail the same check as any other invalid reference.
  const inline = answer.replace(
    /\(([^()\n]{1,256}\.pdf),?\s+(?:PDF\s+)?(?:page|p\.)\s*(\d+)\s+(\[(?:S|E:)(\d+)\])\)/gi,
    (_all, name: string, page: string, marker: string, n: string) => {
      const row = sources[Number(n) - 1];
      return row &&
        name.trim().toLowerCase() === row.sourceName.toLowerCase() &&
        /\bpage\s+(\d+)\b/i.exec(row.locator)?.[1] === page
        ? marker
        : '[S0]';
    }
  );
  const originalLines = inline.split('\n');
  const lines = originalLines.map(line => {
    // Preserve Markdown table alignment. A row containing a suspect value
    // is withheld as a unit. A citation after punctuation belongs to that sentence.
    const parts = claimParts(line);
    const kept: string[] = [];
    for (const [index, part] of parts.entries()) {
      const indexes = refs(part);
      const cited = indexes.map(i => checked[i - 1]).filter(Boolean);
      if (indexes.length) citedAnything = true;
      if (
        indexes.length &&
        !line.includes('|') &&
        !/[\p{L}\p{N}]/u.test(
          withoutTitles(
            part.replace(ref, ' '),
            cited.map(c => c.source)
          )
            .replace(/^\s*\d+[.)]/, '')
            .replace(/\b(?:PDF\s+)?(?:p\.|page)\s*\d+\b/gi, '')
        )
      ) {
        withheld = true;
        continue;
      }
      if (unsupportedEntry(part, cited)) {
        entryConflict = true;
        withheld = true;
        continue;
      }
      if (
        // A model-invented suffix is neither a source number nor a
        // stable citation. Never turn it into a clickable evidence link.
        /\[(?:S|E:)\s*\d/i.test(part.replace(ref, '')) ||
        cited.length !== indexes.length ||
        wrongOpening(part, cited, checked) ||
        !supported(part, cited, proposed)
      ) {
        // A short code is often stated immediately before a cited frame.
        // Recover only the literal token, never the unsupported sentence.
        if (
          requestedCodes &&
          !onlyIds &&
          !indexes.length &&
          !part.includes('[') &&
          !part.includes('|') &&
          !absent.test(part) &&
          /^\s*(?:the\s+)?(?:\w+\s+)?(?:code|identifier|plate|serial number)\s*(?:is|reads?|:)\s*[*_]*[\w/-]+[*_]*[.!]?\s*$/i.test(
            part
          )
        ) {
          const tokens = ids(part);
          const next = refs(parts[index + 1] ?? '');
          const found = next.filter(n => {
            const c = checked[n - 1];
            return (
              c &&
              c.ids.has(tokens[0]) &&
              !c.source.filenameMatch &&
              c.source.readingState !== 'uncertain' &&
              c.source.readingState !== 'conflict'
            );
          });
          if (tokens.length === 1 && found.length === 1) {
            kept.push('“' + tokens[0] + '” [S' + found[0] + ']');
            withheld = true;
            continue;
          }
        }
        if (conflictingClock(part.replace(ref, ' '))) timeConflict = true;
        for (const index of indexes) {
          const state = checked[index - 1]?.source.readingState;
          if (state === 'conflict' || state === 'uncertain')
            disputed.add(index);
        }
        withheld = true;
        continue;
      }
      if (onlyIds && !absent.test(part)) {
        for (const value of ids(part.replace(ref, ''))) {
          const i = indexes.find(index => checked[index - 1]?.ids.has(value));
          if (i && !verified.has(value)) verified.set(value, i);
        }
      }
      kept.push(part);
    }
    return kept.join(' ');
  });
  const notice = entryConflict
    ? 'The cited passages do not confirm what was written in the field. Check the original form.'
    : timeConflict
      ? 'I omitted a conflicting clock conversion. Check the spoken time and the written record separately.'
      : disputed.size
        ? 'I can’t confirm that detail from ' +
          [...disputed]
            .slice(0, 4)
            .map(index => '[S' + index + ']')
            .join(' ') +
          '.'
        : 'I could not verify part of the answer against its citations. Check the original for the missing details.';
  if (onlyIds && citedAnything) {
    const formatted = Array.from(
      verified,
      ([value, index]) => value + ' [S' + index + ']'
    ).join('\n\n');
    if (formatted) return { text: formatted, withheld };
    return {
      text: 'I could not verify the requested identifiers in the cited passages.',
      withheld: true,
    };
  }
  if (!withheld) return { text: inline, withheld: false };
  // When every data row fails verification, the table header, separator
  // and any conclusion depending on rejected identity details must not
  // survive as a seemingly supported, standalone result.
  for (let i = 1; i < lines.length; i++) {
    if (
      !/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/.test(lines[i]) ||
      !originalLines[i - 1].includes('|')
    )
      continue;
    if (!lines[i - 1].includes('|')) {
      lines[i - 1] = '';
      for (
        let row = i;
        row < lines.length && originalLines[row].includes('|');
        row++
      )
        lines[row] = '';
      continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j] === '') j++;
    if (!lines[j]?.includes('|')) lines[i - 1] = lines[i] = '';
  }
  // A list can lose a whole row while its original lead-in still claims
  // an exhaustive result. Replace that lead-in and keep the surviving
  // entries explicitly partial, without inventing a revised total.
  const item = /^\s*(?:[-*+]|\d+[.)])\s+/;
  for (let start = 0; start < originalLines.length; start++) {
    if (!item.test(originalLines[start])) continue;
    let end = start;
    let lost = false;
    let first = -1;
    while (
      end < originalLines.length &&
      (!originalLines[end].trim() || item.test(originalLines[end]))
    ) {
      if (item.test(originalLines[end])) {
        if (!item.test(lines[end])) lost = true;
        else if (first === -1) first = end;
      }
      end++;
    }
    if (lost) {
      let intro = start - 1;
      while (intro >= 0 && !originalLines[intro].trim()) intro--;
      if (
        intro >= 0 &&
        /(?:[:：]\**$|\b(?:all|total|only|there (?:are|were)|found|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b)/i.test(
          lines[intro]
        )
      )
        lines[intro] = '';
      if (first >= 0) {
        for (let i = first; i < end; i++)
          lines[i] = lines[i].replace(item, '- ');
        lines[first] = '**Partial list**\n\n' + lines[first];
      }
    }
    start = end - 1;
  }
  const kept = lines
    .filter(
      line =>
        !/\b(?:once (?:the |that )?\w+ is identified|assuming (?:they|both names) (?:are|refer to) the same (?:person|individual)|given (?:that|this) identification)\b/i.test(
          line
        )
    )
    .filter(line => !/^\s*(?:[-*]|\d+\.)\s*$/.test(line))
    .join('\n')
    .trim();
  const canRecover =
    !onlyIds && !entryConflict && !timeConflict && !disputed.size;
  const events = canRecover
    ? eventReadings(question, answer, kept, sources)
    : [];
  const fields = canRecover ? activityFields(question, sources, kept) : [];
  return {
    text:
      [...events, kept, ...fields, entryConflict || timeConflict ? notice : '']
        .filter(Boolean)
        .join('\n\n') || notice,
    withheld: true,
  };
}

// A rejected interpretation must never leave an uncited conclusion behind.
// For a pair of named documents show matching source text, without deciding
// which account is true or promoting the excerpts to case memory.
export function comparisonReadings(
  question: string,
  draft: string,
  sources: CaseCitation[]
) {
  const terms = new Set(
    question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []
  );
  const named = new Set<string>();
  const matches = new Map<
    string,
    { score: number; excerpt: string; ref: number }
  >();
  for (const index of new Set(refs(draft))) {
    const source = sources[index - 1];
    if (!source || !/^(?:OCR |AI )?page \d+/i.test(source.locator)) continue;
    const stem = source.sourceName
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .trim();
    if (stem.length < 4 || !question.toLowerCase().includes(stem)) continue;
    named.add(source.sourceId);
    for (const sentence of source.text.split(/(?<=[.!?])\s+|\n+/)) {
      if (
        sentence.length > 520 ||
        !/[.!?]$/.test(sentence) ||
        /[[\]<>|`*_\\]|\b(?:https?:|[ESR]\d+\b)/i.test(sentence)
      )
        continue;
      const words = new Set(
        sentence.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []
      );
      let score = 0;
      for (const word of words)
        if (
          terms.has(word) &&
          !stem.includes(word) &&
          !/^(?:that|with|from|this|what|which|were|about|each|both|file|only|compare|there|saved|text)$/.test(
            word
          )
        )
          score += /\d/.test(word) ? 2 : 1;
      if (score >= 2 && score > (matches.get(source.sourceId)?.score ?? 0))
        matches.set(source.sourceId, { score, excerpt: sentence, ref: index });
    }
  }
  if (named.size !== 2 || matches.size !== 2) return;
  return [
    'I could not verify the comparison. These passages are from the saved readings. Check both originals before relying on the wording.',
    ...Array.from(
      matches.values(),
      m => '“' + m.excerpt + '” [S' + m.ref + ']'
    ),
  ].join('\n\n');
}
