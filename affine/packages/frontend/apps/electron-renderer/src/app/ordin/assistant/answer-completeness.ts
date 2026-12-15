import type { CaseCitation } from '../workspace-state';
import {
  casePassagePacket,
  locatorInterval,
  temporalCues,
} from './case-retrieval';
import { chronology, initialResponse } from './case-timeline';
import { mentionsEvent, requestedEvents } from './event-dates';
import { calendarDates, claimParts, refs } from './evidence-check';

const numbers =
  'zero one two three four five six seven eight nine ten eleven twelve'.split(
    ' '
  );

export function requestedCount(prompt: string, noun: string) {
  const match = new RegExp(
    '\\b(both|[1-9]\\d{0,2}|' +
      numbers.slice(1).join('|') +
      ')\\s+' +
      '(?:(?:short|brief|direct|open|distinct|separate|different|exact|non[- ]leading|open[- ]ended|follow[- ]up|cross[- ]exam(?:ination)?|witness|police|legal|recording|key|important|relevant|calendar|hearing|specific|case|source|requested),?\\s+){0,4}' +
      noun +
      '\\b'
  ).exec(prompt);
  if (!match) return 0;
  return match[1] === 'both'
    ? 2
    : Number(match[1]) || numbers.indexOf(match[1]);
}

// Collect measurable deliverables from the current request, never from a
// previous turn or the model's own proposed list.
export function answerRequirements(prompt: string) {
  const lower = prompt.toLowerCase();
  const hasFilenames = /\.[a-z0-9]{1,8}\b/.test(lower);
  const questions =
    /\b(?:draft|write|suggest|give|make|generate|prepare|propose|create|ask|list)\b/.test(
      lower
    )
      ? requestedCount(lower, 'questions?')
      : 0;
  const dates = requestedCount(lower, 'dates?');
  const timeline =
    !questions &&
    chronology.test(lower) &&
    !/\b(?:chart|graphic timeline|timeline graphic|picture|diagram|table|spreadsheet)\b/.test(
      lower
    )
      ? {
          max: requestedCount(
            lower.replace(/(\d+|[a-z]+)-event\b/g, '$1 events'),
            '(?:events?|entries|items|points?|steps?)'
          ),
          initial: initialResponse.test(lower),
          times: /\b(?:time|when|times|timing)\b/.test(lower),
        }
      : undefined;
  const events = questions ? [] : requestedEvents(prompt);
  const ordered =
    dates > 1 &&
    /\b(?:in (?:chronological )?order|chronologically|earliest (?:to latest|first))\b/.test(
      lower
    );
  const documents = requestedCount(
    lower,
    '(?:documents?|files?|reports?|pdfs?|recordings?|exhibits?)'
  );
  const timestamps =
    !!questions &&
    /\b(?:time ?stamps?|elapsed times?|time ?codes?)\b/.test(lower);
  const compare =
    /\b(?:compare|comparison|contrast|differences? between|differ(?:s|ed)? from|versus|vs)\b/.test(
      lower
    );
  const agreement =
    compare &&
    /\b(?:points? of agreement|where (?:do )?(?:both|they) agree|what (?:they|both) agree on)\b/.test(
      lower
    );
  const separate =
    compare &&
    (agreement ||
      /\b(?:each|per (?:source|file|document|recording)|separately)\b/.test(
        lower
      ));
  const openQuestion =
    questions > 0 && /\bopen(?:-ended)? question/.test(lower);
  const instructions = [
    /\b(?:visually|visible|footage|videos?|frames?|images?|photos?)\b/.test(
      lower
    ) &&
      'Describe each visible scene from its own frame note, with its own elapsed time and citation. Keep spoken claims separate. Use only the location or posture stated for each person in that frame. If posture is absent, describe position in the picture. Never infer posture from proximity to furniture.',
    timeline &&
      'Write a timeline with one event per bullet. End each event with its own [S#] on the same line, without repeating filenames. Separate what the record shows from attributed statements. Only give a time expressly tied to that event. Label an unestablished time as unknown. Order events only where supported. Never turn a recording offset into a time of day.',
    timeline?.initial &&
      'Look for the notification or request for help and the initial response before later assistance. Cite each separately if supported. If an event is missing, say what cannot be established.',
    timeline?.max &&
      'Use no more than ' +
        timeline.max +
        ' events. Never fill missing slots with guesses.',
    !questions &&
      /\b(?:time ?stamps?|elapsed times?|time ?codes?|cite times?)\b/i.test(
        lower
      ) &&
      'Copy elapsed times exactly from each locator, including fractional seconds. Cite each statement immediately. If the preceding segment contains a spoken introduction, cite that separately from the report.',

    events.length &&
      'For each requested event (' +
        events.join(', ') +
        '), give its date on a separate line. Cite the supporting [S#] immediately on that line. If the source supplies no date for an event, say that explicitly. Distinguish the events before discussing a conflict.',

    separate &&
      'Start with a separate short line per exhibit. Each line must cite only that exhibit. Include that account even if you later compare the accounts.',
    openQuestion &&
      !timestamps &&
      'Ask the witness to supply missing details. Do not insert a proposed time, date or number into the question.',
    agreement &&
      'Use a separate sentence beginning "Both accounts say" for shared facts and cite each source on that sentence. If there is no supported agreement, explicitly say so with both citations.',
    questions &&
      /\bopen(?:-ended)? question/.test(lower) &&
      'Start the proposed question directly with What, When, Where, How, Who or Which. Do not preface it with an accusation or assume an unverified premise.',
    questions &&
      'Write ' +
        questions +
        (questions === 1
          ? ' proposed question'
          : ' distinct proposed questions') +
        ', one per line ending in a question mark. Do not wrap proposed questions in quotation marks. Include the relevant [S#] on the same line as each question.',
    timestamps &&
      'For each question include an exact elapsed timestamp from its cited recording locator before the question. When a locator is an interval give the entire range, never infer a precise moment.',
    dates &&
      'Give ' +
        dates +
        ' full dates. Start each line with one event date (spell out the month), then name the event and its [S#]. Use dates from the text, never a filename. Avoid tables and repeated dates.',
    documents &&
      'Cover ' + documents + ' distinct documents. Identify and cite each one.',
    compare &&
      'State what each requested source says, with its own citation. Paraphrase each side unless exact wording was requested.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    lower,
    timeline,
    hasFilenames,
    questions,
    timestamps,
    dates,
    events,
    ordered,
    documents,
    compare,
    agreement,
    separate,
    openQuestion,
    instructions,
  };
}

type Requirements = ReturnType<typeof answerRequirements>;

function timecodes(line: string): string[] {
  return (
    line.match(/(?<![:\d])(?:\d{1,4}:)?[0-5]?\d:[0-5]\d(?:\.\d+)?(?![:\d])/g) ??
    []
  );
}

function normalizedTitle(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function exhibitStem(name: string) {
  return normalizedTitle(name.replace(/\.[a-z0-9]{1,8}$/i, ''));
}

function shortTitle(stem: string) {
  return stem.replace(/^\d{4} \d{1,2} \d{1,2} /, '');
}

// Resolve against the permitted catalog, never the model's short list.
// Longer literal names win over overlapping titles. A short title shared
// by two files does not identify either file without more information.
export function requestedFileNames(
  question: string,
  names: string[]
): Set<string> {
  const aliases = (text: string) =>
    text
      .replace(/\b(?:body ?cam(?:era)?|bwc)\b/g, 'body camera')
      .replace(/\b911 call\b/g, 'emergency call');
  const named = new Set<string>();
  let remaining = ' ' + normalizedTitle(question) + ' ';
  const titles = new Map<string, Set<string>>();
  for (const name of new Set(names)) {
    const literal = normalizedTitle(name);
    const stem = exhibitStem(name);
    const short = aliases(shortTitle(stem));
    for (const key of [literal, stem, short]) {
      if (key.length < 3 || /^\d+$/.test(key)) continue;
      const group = titles.get(key) ?? new Set<string>();
      group.add(name);
      titles.set(key, group);
    }
  }
  const candidates = [...titles.keys()].sort((a, b) => b.length - a.length);
  for (const useAliases of [false, true]) {
    if (useAliases) remaining = aliases(remaining);
    for (const key of candidates) {
      const token = ' ' + key + ' ';
      if (!remaining.includes(token)) continue;
      const choices = titles.get(key);
      if (choices?.size === 1) named.add([...choices][0]);
      remaining = remaining.replaceAll(token, ' ');
    }
  }
  return named;
}

// Inspect *surviving* claims. Counting headings, repeated questions, names
// in a caveat or references removed by validation can hide a missing item.
export function checkCompleteness(
  request: Requirements,
  answer: string,
  sources: CaseCitation[],
  scopedNames: string[] = []
) {
  const missing: string[] = [];
  const supported: string[] = [];
  // For a request about one recording position, nearby search context
  // cannot stand in for the actual moment. A recording interval is half-open.
  const times = temporalCues(request.lower).times;
  const time =
    times.length === 1 &&
    !/\b(?:before|after|near|around|within|from the start|earlier|later|between|clock time|time of day)\b/.test(
      request.lower
    )
      ? times[0]
      : undefined;
  const targets = time
    ? sources.filter(source => {
        const interval = locatorInterval(source.locator);
        if (!interval) return false;
        const { start, end } = interval;
        return (
          start === time.exact ||
          (time.wholeSecond && Math.floor(start) === time.exact) ||
          (start < time.exact && end > time.exact)
        );
      })
    : [];
  const startsHere = targets.filter(source => {
    const start = locatorInterval(source.locator)?.start;
    if (start === undefined) return false;
    return (
      time && (time.wholeSecond ? Math.floor(start) : start) === time.exact
    );
  });
  const anchoredSources = startsHere.length ? startsHere : targets;
  let covered = !targets.length;
  if (!request.instructions && !request.hasFilenames && covered)
    return { missing, supported };
  const named =
    request.compare || request.hasFilenames
      ? requestedFileNames(request.lower, [
          ...scopedNames,
          ...sources.map(s => s.sourceName),
        ])
      : new Set<string>();
  const citedIds = new Set<string>();
  const citedNames = new Set<string>();
  let shared = false;
  const questions = new Set<string>();
  const dates = new Map<string, string>();
  const missingEvents = new Set(request.events);
  for (const line of answer.split('\n').flatMap(claimParts)) {
    const cited = refs(line)
      .map(n => sources[n - 1])
      .filter(Boolean);
    if (!cited.length) continue;
    if (
      time &&
      !covered &&
      cited.some(source => anchoredSources.includes(source))
    ) {
      const positions = temporalCues(line).times;
      if (
        (!positions.length && !/\btime ?stamp/.test(request.lower)) ||
        positions.some(
          p =>
            p.exact === time.exact ||
            (time.wholeSecond && Math.floor(p.exact) === time.exact)
        )
      )
        covered = true;
    }
    let content = line;
    for (const source of cited) {
      if (source.sourceName)
        content = content.replaceAll(source.sourceName, ' ');
    }
    // A bare reference, a filename heading or a proposed witness question
    // alone cannot stand in for what that exhibit actually says.
    const statement = content.replace(/\[(?:S|E:)[^\]\n]+\]/g, '');
    const label =
      request.compare && named.size
        ? line.match(
            /^\s*(?:[-*+]|\d+[.)])?\s*([^:|\n]{2,160})\s*[:|](?!\d)/
          )?.[1]
        : undefined;
    const sides = label ? requestedFileNames(label, [...named]) : undefined;
    // A stray second marker on a bullet explicitly labelled for the first
    // file does not turn that bullet into an account of the other file.
    const covering = sides?.size
      ? cited.filter(source => sides.has(source.sourceName))
      : cited;
    const heading = normalizedTitle(statement);
    const comparisonClaim =
      !request.compare ||
      (!cited.some(s => {
        const stem = exhibitStem(s.sourceName);
        return (
          heading === stem ||
          heading === shortTitle(stem) ||
          heading === normalizedTitle(s.sourceName)
        );
      }) &&
        !(request.questions && statement.includes('?')) &&
        /\p{L}/u.test(statement) &&
        !/^\s*(?:sources?|references?)\s*:?\s*$/i.test(statement) &&
        covering.length > 0);
    const independent = new Set(covering.map(s => s.sourceId)).size === 1;
    if (comparisonClaim) {
      if (
        request.agreement &&
        /\b(?:both|agree(?:ment|s)?|consistent|common|shared?|overlap)\b/i.test(
          statement
        ) &&
        new Set(covering.map(s => s.sourceId)).size >= 2 &&
        [...named].every(name => covering.some(s => s.sourceName === name))
      )
        shared = true;
      // A statement about what both sources share does not explain
      // what each one says. Require individual support when requested.
      for (const source of request.separate && !independent ? [] : covering) {
        citedIds.add(source.sourceId);
        citedNames.add(source.sourceName);
      }
    }
    const previousCount = questions.size + dates.size;
    if (request.questions) {
      const times = timecodes(content);
      const anchored =
        !request.timestamps ||
        (times.length &&
          cited.some(s => {
            const locator = timecodes(s.locator);
            return (
              locator.length === times.length &&
              locator.every((t, i) => times[i] === t)
            );
          }));
      const answerInQuestion =
        request.openQuestion &&
        !request.timestamps &&
        /\b(?:\d{3,4}\s*(?:hours|hrs?)|\d{1,2}(?::\d\d)?\s*[ap]\.?m|\d{1,2}:\d{2})\b/i.test(
          statement
        );
      if (anchored && !answerInQuestion && content.includes('?')) {
        const wording = content
          .split('?')[0]
          .toLowerCase()
          .replace(/\[(?:s|e:)\d+[^\]]*\]/g, '')
          .replace(/[^\p{L}]+/gu, ' ')
          .trim();
        if (wording) questions.add(wording);
      }
    }
    for (const event of missingEvents) {
      if (
        mentionsEvent(content, event) &&
        calendarDates(content).some(
          date =>
            date &&
            cited.some(
              s =>
                s.locator !== 'File name' &&
                mentionsEvent(s.text, event) &&
                calendarDates(s.text).includes(date)
            )
        )
      )
        missingEvents.delete(event);
    }
    if (request.dates) {
      for (const date of calendarDates(content)) {
        if (!date) continue;
        const source = cited.find(
          s => s.locator !== 'File name' && calendarDates(s.text).includes(date)
        );
        if (!source) continue;
        dates.set(source.sourceId + ':' + date, date);
        // A later entry may refer back to an earlier date in the same
        // sentence. Judge the order by the event anchoring each entry.
        if (request.ordered) break;
      }
    }
    if (
      questions.size + dates.size > previousCount ||
      (request.compare && comparisonClaim) ||
      (!request.compare && !request.questions && !request.dates)
    )
      supported.push(line);
  }
  if (!covered) {
    missing.push('a citation to the requested recording position');
    if (!request.compare) supported.length = 0;
  }
  if (request.agreement && !shared)
    missing.push('a point of agreement supported by both sources');
  if (questions.size < request.questions)
    missing.push(
      request.questions +
        (request.questions === 1 ? ' question' : ' distinct questions') +
        (request.timestamps ? ' with matching timestamps' : '') +
        ' and citations'
    );
  for (const event of missingEvents)
    missing.push('the cited ' + event + ' date');
  if (dates.size < request.dates) missing.push(request.dates + ' cited dates');
  else if (request.ordered) {
    const values = Array.from(dates.values());
    if (values.some((date, i) => i && date < values[i - 1]))
      missing.push('the requested chronological order');
  }
  if (
    (named.size > 1 || request.compare) &&
    (named.size > citedIds.size ||
      [...named].some(name => !citedNames.has(name)))
  )
    missing.push('citations for each named file');
  if (citedIds.size < request.documents)
    missing.push(request.documents + ' separately cited documents');
  else if (
    request.compare &&
    named.size < 2 &&
    citedIds.size < 2 &&
    ((new Set(sources.map(s => s.sourceId)).size > 1 &&
      /\b(?:with|and|versus|vs|against)\b/.test(request.lower)) ||
      /\b(?:files|documents|recordings|reports|exhibits|pdfs|sources|(?:per|each) (?:file|document|source|recording))\b/.test(
        request.lower
      ))
  )
    missing.push('both sources for the comparison');
  return { missing, supported };
}

// Give date repairs access to the relevant passages even if a broad first
// pass used up the packet budget on unrelated files. Never renumber refs.
export function datedPassages(question: string, sources: CaseCitation[]) {
  const words = new Set(
    (question.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(
      w =>
        ![
          'about',
          'dates',
          'timeline',
          'order',
          'give',
          'each',
          'what',
          'when',
          'from',
          'with',
          'were',
          'source',
          'file',
          'cite',
          'create',
          'recorded',
        ].includes(w)
    )
  );
  const ranked = casePassagePacket(sources)
    .flatMap((passage, i) => {
      const dates = calendarDates(passage.excerpt).filter(Boolean);
      if (
        !dates.length ||
        // The first pass already considered flagged passages. For a
        // missing date, seek independent support that can stand on its own.
        passage.readingWarning ||
        sources[i].filenameMatch ||
        passage.location === 'File name'
      )
        return [];
      const content = passage.excerpt.toLowerCase();
      const name = passage.file.toLowerCase();
      const score = [...words].reduce(
        (n, w) =>
          n + (content.includes(w) ? 2 : 0) + (name.includes(w) ? 1 : 0),
        0
      );
      return [
        { passage, score, key: sources[i].sourceId + ':' + dates.join(',') },
      ];
    })
    .sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const first: ReturnType<typeof casePassagePacket> = [],
    more: ReturnType<typeof casePassagePacket> = [];
  for (const row of ranked) {
    (seen.has(row.key) ? more : first).push(row.passage);
    seen.add(row.key);
  }
  let remaining = 15000;
  return [...first, ...more].filter(row => {
    const size = JSON.stringify(row).length;
    if (size > remaining) return false;
    remaining -= size;
    return true;
  });
}
