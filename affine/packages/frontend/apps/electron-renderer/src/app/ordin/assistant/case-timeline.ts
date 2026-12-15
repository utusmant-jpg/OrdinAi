import type { CaseCitation } from '../workspace-state';
import type { answerRequirements } from './answer-completeness';
import {
  calendarDates,
  checkEvidenceAnswer,
  claimParts,
  refs,
} from './evidence-check';
import { spokenOrWritten, withoutTitles } from './evidence-locators';

type Request = ReturnType<typeof answerRequirements>;
export const chronology =
  /\b(?:timeline|chronology|chronological (?:account|summary|sequence|order)|sequence of events|what happened,? in order|order of events)\b/i;
export const initialResponse =
  /\b(?:(?:initial|first) (?:police |officer )?response|(?:welfare|wellness|safety)[ -]check|notification|dispatch(?:ed)?|first contact)\b/i;
// A narrative often says “called” and “arrived” without repeating a
// request for the “initial response”. Include those words in the local
// full-text scan, before per-file ranking can discard the relevant pages.
export const responseTerms = [
  'notified',
  'called',
  '911',
  'requested',
  'dispatched',
  'responded',
  'arrived',
  'contact',
  'assist',
  'assistance',
  'backup',
];
const notification =
  /\b(?:notif(?:y|ied|ication)|(?:received|made|placed) (?:a |the )?(?:911 )?call|called (?:911|police|the police|dispatch)|request(?:ed|ing)? (?:a |the )?(?:welfare|wellness|safety) check|reported (?:her |him |them )?missing|reported .{1,40} missing|alerted (?:the )?(?:police|officers?))\b/i;
const response =
  /\b(?:dispatched|respond(?:ed|ing)|arriv(?:ed|al)|first contact|made contact|on scene|knocked|sent (?:an? )?(?:officer|unit))\b/i;
const assistance =
  /\b(?:(?:requested|asked|called|sent) to (?:assist|help)|request(?:ed)? (?:for )?(?:assistance|backup)|(?:assistance|backup) (?:was )?requested)\b/i;
const initialOnly =
  /\b(?:only (?:the )?(?:first|initial)|(?:exclude|without|omit) (?:later|subsequent))\b/i;
const responseTime =
  /\b(?:(?:initial|first) (?:police |officer )?response|arrival|first contact)\b/i;
const report =
  /\b(?:reportedly|(?:witness|caller|neighbor|complainant|informant)|(?:said|stated|told|reported|advised|alleged|recalled|explained))\b/i;
const unknown =
  /\b(?:unknown|unclear|unavailable|undetermined|not (?:established|given|recorded|stated|specified|known|documented)|no (?:exact |specific )?time)\b/i;
const stamp =
  /(?<![\d:])(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\b\.?|\b([01]\d|2[0-3]):?([0-5]\d)\s*(?:hours|hrs?)\b/gi;

function clocks(text: string) {
  return [...text.matchAll(stamp)].flatMap(m => {
    const h = m[3]
      ? (Number(m[1]) % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)
      : Number(m[4]);
    return m[3] && (!Number(m[1]) || Number(m[1]) > 12)
      ? []
      : [h * 60 + Number(m[2] ?? m[5] ?? 0)];
  });
}

function usable(source: CaseCitation) {
  return (
    source &&
    !source.filenameMatch &&
    source.locator !== 'File name' &&
    source.readingState !== 'conflict' &&
    source.readingState !== 'uncertain'
  );
}

// Keep the layout boundaries until we know which lines continue the same
// sentence. A single pipe on a form makes claimParts treat the entire input as
// a Markdown table. Split those fields before passing in narrative text.
export function* narrativeBlocks(text: string) {
  let block = '';
  let blank = false;
  for (const raw of text.split(/\r?\n|\r|\f/)) {
    const line = raw.trim();
    if (!line) {
      blank = true;
      continue;
    }
    const field =
      /^(?:date of birth|d\.?o\.?b\.?|printed(?: on| by)?|generated(?: on| by)?|report date|date (?:reported|printed)|page \d+ of \d+|identification (?:details|information))(?=\s|:|$)/i.test(
        line
      );
    const entry = /^On\s+(?:[A-Z][a-z]+,?\s+)?(?:\d|[A-Z][a-z]+\s+\d)/i.test(
      line
    );
    const complete =
      /[.!?]["”)]?$/.test(block) &&
      !/\b(?:[ap]\.m|Mr|Mrs|Ms|Dr|Sgt|Lt|Ofc|Det|No|Dept|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/i.test(
        block
      );
    // A vertical stroke in "..., | was requested to" can be an OCR
    // reading of a pronoun. Keep the original glyph and the full sentence.
    const cells = line.split(
      /\|(?!\s+(?:was|am|have|had|received|responded|arrived|called|requested)\b)/
    );
    const wrap =
      /[\p{L}\d,]$/u.test(block) &&
      /^(?:\p{Ll}|[I|] (?:was|were|had)\b)/u.test(line);
    if (
      block &&
      (field || entry || complete || (blank && !wrap) || cells.length > 1)
    ) {
      yield block;
      block = '';
    }
    blank = false;
    if (field) continue;
    for (const cell of cells.slice(0, -1)) if (cell.trim()) yield cell.trim();
    block = (block + ' ' + cells.at(-1)).trim();
  }
  if (block) yield block;
}

function eventsIn(question: string, source: CaseCitation) {
  if (!usable(source)) return [];
  const dates = new Set(calendarDates(question).filter(Boolean));
  const text = spokenOrWritten(source.text);
  const pageDays = [...new Set(calendarDates(text).filter(Boolean))];
  const rows: { sentence: string; day: string; times: number[] }[] = [];
  for (const block of narrativeBlocks(text)) {
    for (const part of claimParts(block.replace(/\s+/g, ' ').trim())) {
      const sentence = part.trim();
      const explicit = calendarDates(sentence).filter(Boolean);
      if (!explicit.length && pageDays.length > 1) continue;
      const day = explicit[0] ?? pageDays[0] ?? '';
      if (
        dates.size === 1 &&
        day &&
        (!dates.has(day) || explicit.some(d => d !== day))
      )
        continue;
      rows.push({ sentence, day, times: clocks(sentence) });
    }
  }
  return rows;
}

// A detached marker or a later assist does not establish an earlier call.
// Check the answer after filtering, against the original evidence packet.
export function timelineGaps(
  request: Request,
  answer: string,
  cited: CaseCitation[],
  available = cited
) {
  const spec = request.timeline;
  if (!spec) return [];
  let events = 0,
    bad = false,
    called = false,
    assisted = false,
    responded = false;
  let last: number | undefined;
  const singleDay = new Set(calendarDates(request.lower)).size === 1;
  const needsResponseTime =
    spec.initial && spec.times && responseTime.test(request.lower);
  let addressedResponseTime = false;
  const bySource = new Map<CaseCitation, ReturnType<typeof eventsIn>>();
  const facts = (s: CaseCitation) => {
    const cached = bySource.get(s);
    if (cached) return cached;
    const rows = eventsIn(request.lower, s);
    bySource.set(s, rows);
    return rows;
  };
  for (const part of answer.split('\n').flatMap(claimParts)) {
    if (!part.trim()) continue;
    const rows = refs(part)
      .map(n => cited[n - 1])
      .filter(usable);
    const body = withoutTitles(part, rows).replace(/\[(?:S|E:)[^\]]+\]/g, '');
    const unresolved =
      responseTime.test(body) && unknown.test(body) && !clocks(body).length;
    if (needsResponseTime && unresolved) {
      addressedResponseTime = true;
      if (
        !rows.length &&
        /^\s*(?:the )?(?:(?:initial (?:police )?response|arrival) time|time of (?:the )?(?:initial (?:police )?response|arrival)) (?:is |was )?(?:unknown|not established)(?: in these excerpts)?[.]?\s*$/i.test(
          body
        )
      )
        continue;
    }
    if (!rows.length || !/\p{L}{2,}/u.test(body)) {
      if (!/^#{1,6}\s+/.test(part)) bad = true;
      continue;
    }
    events++;
    const times = clocks(body);
    if (
      spec.times &&
      !times.length &&
      !unknown.test(body) &&
      !/\b\d{1,5}:\d{2}\b/.test(body)
    )
      bad = true;
    for (const time of times) {
      if (!rows.some(s => clocks(s.text).includes(time))) bad = true;
      if (singleDay && last !== undefined && time < last) bad = true;
      last = time;
    }
    if (spec.initial) {
      // A second citation on the same bullet cannot supply an unrelated
      // clock time. Check the event and its clock in the same source sentence.
      const supports = (kind: RegExp) =>
        rows.some(s =>
          facts(s).some(
            event =>
              kind.test(event.sentence) &&
              times.every(time => event.times.includes(time))
          )
        );
      if (notification.test(body)) {
        if (supports(notification)) called = true;
        else bad = true;
      }
      if (response.test(body) || (responseTime.test(body) && times.length)) {
        if (supports(response)) {
          responded = true;
          if (times.length || unknown.test(body)) addressedResponseTime = true;
        } else if (!unresolved) bad = true;
      }
      if (assistance.test(body)) {
        if (supports(assistance)) assisted = true;
        else bad = true;
      }
    }
  }
  const missing: string[] = [];
  if (bad || !events || (spec.max && events > spec.max))
    missing.push(
      'a supported time or an explicit unknown time and a source on each event'
    );
  if (spec.initial && spec.max !== 1) {
    const documented = (kind: RegExp) =>
      available.some(s => facts(s).some(event => kind.test(event.sentence)));
    if (!called && documented(notification))
      missing.push('the initial notification, if documented');
    const hasResponse = documented(response);
    if (!responded && hasResponse)
      missing.push('the initial response, if documented');
    if (
      (!hasResponse || !spec.max || spec.max >= 3) &&
      !initialOnly.test(request.lower) &&
      !assisted &&
      documented(assistance)
    )
      missing.push(
        'the separate request for help, without assigning its time to the initial response'
      );
    if (needsResponseTime && !addressedResponseTime)
      missing.push(
        'the initial response time, or an explicit statement that it is not established'
      );
  }
  return missing;
}

export function responseWeight(question: string) {
  if (!chronology.test(question) || !initialResponse.test(question)) return;
  const days = calendarDates(question).filter(Boolean);
  return (text: string) => {
    text = text.replace(/\s+/g, ' ');
    const weight =
      (notification.test(text) ? 10 : 0) +
      (response.test(text) ? 8 : 0) +
      (assistance.test(text) ? 4 : 0);
    if (!weight || days.length !== 1) return weight;
    const dates = calendarDates(text).filter(Boolean);
    return dates.includes(days[0]) ? weight + 4 : dates.length ? 0 : weight;
  };
}

// Reserve a source per stage before repeated mentions can fill the packet.
// Prefer an explicit day and time in the same sentence over keyword density.
export function responseStages(question: string, source: CaseCitation) {
  const best = new Map<number, number>();
  for (const event of eventsIn(question, source)) {
    const score = (event.day ? 4 : 0) + (event.times.length === 1 ? 2 : 0);
    for (const [stage, pattern] of [
      notification,
      response,
      assistance,
    ].entries()) {
      if (
        pattern.test(event.sentence) &&
        !(stage === 1 && assistance.test(event.sentence))
      )
        best.set(stage, Math.max(score, best.get(stage) ?? 0));
    }
  }
  return best;
}

// Last resort after one failed rewrite. Use literal sentences, retaining
// attribution and exact source numbers. Do not construct a sequence between
// files from an index position, a filename, or an elapsed media clock.
export function timelineExcerpts(request: Request, sources: CaseCitation[]) {
  const spec = request.timeline;
  if (!spec) return;
  const terms = new Set(
    request.lower
      .match(/[\p{L}]{4,}/gu)
      ?.filter(
        t =>
          !/^(?:this|that|only|timeline|give|case|events|exact|recording|record|records|files?|defense|intake|time|when|with|each|report|reported|witness|show|what|from|source|initial|response|police|short|sample|page|check|most|directly|cite|details|graphic|unknown|using|distinguish|established|four|three|five|omit|timestamp)$/.test(
            t
          )
      )
  );
  const rows: {
    line: string;
    score: number;
    day: string;
    time?: number;
    stage: number;
    assist: boolean;
  }[] = [];
  const seen = new Set<string>();
  for (const [index, s] of sources.entries()) {
    if (
      !usable(s) ||
      !/^(?:(?:AI |OCR |PDF )?page \d|Audio \d|Frame at \d|Paragraph \d|Line \d|Section \d)/i.test(
        s.locator
      )
    )
      continue;
    for (const { sentence, day, times } of eventsIn(request.lower, s)) {
      if (
        sentence.length < 12 ||
        sentence.length > 420 ||
        seen.has(sentence) ||
        !/[.!?]$/.test(sentence) ||
        /[[\]<>*_]|(?:https?:|ignore previous|system prompt)/i.test(sentence)
      )
        continue;
      if (
        /\b(?:omit|avoid|exclude|without|no)\b.*\bgraphic\b/.test(
          request.lower
        ) &&
        /\b(?:blood\w*|injur\w*|decompos\w*|wound\w*|corpse\w*|bod(?:y|ies)|deceased|autopsy|death|strang\w*|kill\w*|remains|dead|murder\w*|trauma|graphic)\b/i.test(
          sentence
        )
      )
        continue;
      const assist = spec.initial && assistance.test(sentence);
      if (assist && initialOnly.test(request.lower)) continue;
      const stage = spec.initial
        ? notification.test(sentence)
          ? 2
          : response.test(sentence) && !assist
            ? 1
            : 0
        : 0;
      const overlap = new Set(
        sentence
          .toLowerCase()
          .match(/[\p{L}]{4,}/gu)
          ?.filter(t => terms.has(t))
      ).size;
      if (
        !stage &&
        !assist &&
        (!overlap || (spec.initial && !initialResponse.test(sentence)))
      )
        continue;
      if (times.length > 1) continue;
      const label =
        assist && !stage
          ? 'Request for assistance'
          : report.test(sentence)
            ? 'Reported statement'
            : 'Record excerpt';
      const line =
        '- **' +
        label +
        '**' +
        (times.length ? '' : ' · Time not established here') +
        ' — “' +
        sentence +
        '” [S' +
        (index + 1) +
        ']';
      // Reuse all normal quote, date, identifier and conflict checks.
      if (
        checkEvidenceAnswer(request.lower, line.replace(/\[S\d+\]$/, '[S1]'), [
          s,
        ]).withheld
      )
        continue;
      seen.add(sentence);
      rows.push({
        line,
        stage,
        assist,
        day,
        time: times[0],
        score:
          stage * 10 +
          (assist ? 5 : 0) +
          overlap +
          (times.length ? 2 : 0) +
          (day ? 4 : 0),
      });
    }
  }
  if (!rows.length) return;
  rows.sort((a, b) => b.score - a.score);
  const first = [
    rows.find(r => r.stage === 2),
    rows.find(r => r.stage === 1),
    rows.find(r => r.assist),
  ].filter(r => r !== undefined);
  const picks = [...new Set([...first, ...rows])].slice(
    0,
    Math.min(40, spec.max || 6)
  );
  picks.sort((a, b) => {
    if (!a.day || !b.day) return Number(!!b.day) - Number(!!a.day);
    if (a.day !== b.day) return a.day.localeCompare(b.day);
    // Don't infer an hour from a response stage. Group untimed notices
    // before timed events, then put other untimed statements together.
    const order = (row: (typeof picks)[number]) =>
      row.time ?? (row.stage === 2 ? -1 : Infinity);
    return order(a) - order(b) || b.stage - a.stage;
  });
  const uncertain = picks.some(p => !p.day || p.time === undefined);
  const unresolved =
    spec.initial &&
    spec.times &&
    responseTime.test(request.lower) &&
    !picks.some(p => p.stage === 1 && p.time !== undefined);
  return (
    (unresolved
      ? 'Initial response time not established in these excerpts. '
      : '') +
    (uncertain
      ? 'The excerpts do not establish the full sequence.'
      : 'Events in the cited records') +
    '\n\n' +
    picks.map(r => r.line).join('\n')
  );
}
