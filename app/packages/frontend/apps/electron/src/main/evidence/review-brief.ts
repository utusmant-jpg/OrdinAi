import {
  type CaseBrain,
  type CaseBrainCitation as Citation,
  type CaseBrainEvent,
  type CaseBrainFact,
  isReadingMismatch,
  type ReviewFocus,
  type ReviewItem,
  type ReviewResult,
  type ReviewRow,
} from '../../shared/ordin-case-brain';
import { separateAccounts } from './case-comparison';
import { contextQuery } from './case-context';

// These cues organize the brief only. They never establish a fact, identity,
// conflict or the legal significance of a passage. Text and citations below
// come from the saved case, with no additional provider requests.
const themes: [RegExp, string, number][] = [
  [
    /\b(?:charged with|counts? of|indictment|charge[sd]? (?:against|of)|criminal complaint|information charges)\b/i,
    'Charges in the record',
    19,
  ],
  [
    /\b(?:alibi|recant\w*|exculpat\w*|excluded\b.{0,48}\bas|could not (?:have been|identify)|misidentifi\w*|ruled out)\b/i,
    'Potential defense evidence',
    22,
  ],
  [
    /\b(?:cause of death|medical examiner|autopsy|toxicology|coroner|postmortem)\b/i,
    'Medical findings',
    16,
  ],
  [
    /\b(?:intentional\w*|intend(?:ed)?|intent(?! to (?:file|rely))|knowingly|accidental\w*|self.defen[cs]e)\b/i,
    'Intent and explanation',
    16,
  ],
  [
    /\b(?:found (?:dead|unresponsive)|unconscious|unresponsive|breath(?:e|ing)|injur\w*|overdose|collision|crash|assault\w*|fatal\w*|stabbed|shot|struck)\b/i,
    'Account of the incident',
    15,
  ],
  [
    /\b(?:9[- ]?1[- ]?1 (?:call|report|dispatch|audio)|(?:call(?:ed|ing)?|dial(?:ed|ing)?) 9[- ]?1[- ]?1|dispatch\w*|emergency call|paramedic\w*|CPR)\b/i,
    'Emergency response',
    14,
  ],
  [
    /\b(?:miranda|waiv\w* (?:of )?(?:rights|counsel)|invok\w*|right to (?:silence|counsel))\b/i,
    'Rights and questioning',
    14,
  ],
  [
    /\b(?:consent\w*|search(?:ed)?|seiz\w*|warrant|probable cause|traffic stop)\b/i,
    'Stops and searches',
    14,
  ],
  [
    /\b(?:dna|fingerprint\w*|forensic test\w*|laboratory|lab report|chain of custody|blood alcohol)\b/i,
    'Physical evidence and testing',
    15,
  ],
  [
    /\b(?:witness identification|lineup|identif(?:y|ied|ication)|eyewitness|recogniz\w*)\b/i,
    'Witness identification',
    13,
  ],
  [
    /\b(?:license plate|partial plate|vehicle|truck|sedan|car|van)\b/i,
    'Vehicle description',
    10,
  ],
  [
    /\b(?:confess\w*|admitted|denied|interview\w*|interrogat\w*)\b/i,
    'Statements and interviews',
    10,
  ],
  [
    /\b(?:surveillance|body.?(?:worn )?cam\w*|video|CCTV|footage|recording)\b/i,
    'Recording evidence',
    9,
  ],
  [
    /\b(?:delivered|delivery|transferred|payment|transaction|cash deposit|wire transfer|invoice|receipt)\b/i,
    'Deliveries and transfers',
    9,
  ],
  [
    /\b(?:location|GPS|phone records?|cell site|text messages?|timestamp\w*)\b/i,
    'Location and digital records',
    11,
  ],
];

const unnamed =
  /^(?:a speaker|he|she|they|his|her|the caller|someone|the speaker)\b/i;
const administrative =
  /\b(?:fil(?:ed|ing)|signature|mail(?:ed|ing)|motion to withdraw|certificate of service|served|docket|hearing date|scheduled|courthouse|notice of|letter|postmarked|rescheduled|court clerk)\b/i;
const noise =
  /\b(?:transcript only, name unconfirmed|OCR|illegible|inaudible|speaker (?:labels?|identity|identities|attribution)|fragment(?:s|ed)?|trails off|transcription error|overlay|watermark|check the original|who is named here)\b/i;
const distinct = (c: Citation) => [c.sourceId, c.locator, c.quote].join('\0');
const sourceTitle = (c: Citation) =>
  c.sourceName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim() || 'Case record';
const valid = (id: string, c: Citation) =>
  c.projectId === id && c.sourceId && c.locator && c.quote.trim();
type Observation = CaseBrainEvent | CaseBrainFact;
type Candidate = {
  row: ReviewRow;
  score: number;
  kind: 'account' | 'event' | 'conflict' | 'question' | 'reference';
};

function account(entry: Observation): Candidate {
  const event = 'when' in entry;
  const title = themes.find(([pattern]) => pattern.test(entry.text));
  const routine =
    administrative.test(entry.text) ||
    (event && ['report', 'receipt', 'publication'].includes(entry.clock ?? ''));
  const label = event
    ? 'Timeline'
    : entry.basis === 'reported'
      ? 'Reported account'
      : entry.basis === 'observation'
        ? 'Observation'
        : 'Key fact';
  const text =
    event && !entry.text.includes(entry.when)
      ? entry.when + ' · ' + entry.text
      : entry.text;
  const score =
    (title?.[2] ?? 5) +
    (event && entry.clock === 'event' ? 1 : 0) +
    (entry.citations.length > 1 ? 2 : 0) +
    (entry.text.length <= 165 ? 2 : 0) -
    (unnamed.test(entry.text) ? 3 : 0) -
    (routine ? 12 : 0);
  return {
    kind: event ? 'event' : 'account',
    score,
    row: {
      id: entry.id,
      title: title?.[1] ?? sourceTitle(entry.citations[0]),
      text,
      label,
      citations: entry.citations,
    },
  };
}

const generic = new Set(
  'record evidence records files original told speaker interview said officer statement did whether what report anything person following recorded details verify show according asked could police establish time order case testimony individual transcript affidavit caller motion state name later times earlier says previous minutes seconds year month described written accused defendant court attorney'.split(
    ' '
  )
);
function terms(text: string) {
  return [...contextQuery(text, []).keys()].filter(
    t => !generic.has(t) && !/^\d+$/.test(t)
  );
}

// A document may refer to many camera, plate or exhibit numbers. Do
// not suggest a different numbered item on the strength of shared vocabulary.
function referenceNumber(text: string) {
  return /\b(?:camera|plate|exhibit|badge|gate|bay|room|invoice)\s*#?\s*(\d+\w*)\b/i
    .exec(text)?.[1]
    ?.toLowerCase();
}

// Invert only the small set of selected topics. One scan across the entire
// saved record finds further passages, including those beyond the first page.
// Matching concepts may provide context but must never turn into additional
// support for a claim or automatically settle a contested account.
export function addContext(brain: CaseBrain, rows: ReviewRow[]) {
  if (!rows.length) return;
  const lookup = new Map<string, number[]>();
  const matches = rows.map((row, i) => {
    for (const term of terms(row.text)) {
      const hits = lookup.get(term) ?? [];
      hits.push(i);
      lookup.set(term, hits);
    }
    return {
      identifier: referenceNumber(row.text),
      excluded: new Set(row.citations.concat(row.related ?? []).map(distinct)),
      sources: new Map<string, { score: number; citation: Citation }>(),
    };
  });
  // Most of the vocabulary repeats thousands of times. Expand a word
  // once per brief rather than building a full query for each observation.
  const vocabulary = new Map<string, string[]>();
  const overlaps = new Set<string>();
  const scores = new Int32Array(rows.length);
  const compare = (entry: Observation) => {
    if (
      !entry.citations.length ||
      !entry.citations.every(c => valid(brain.projectId, c)) ||
      ('basis' in entry && entry.basis === 'inference')
    )
      return;
    overlaps.clear();
    const words = entry.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.some(w => lookup.has(w))) return;
    for (const word of words) {
      if (/^\d+$/.test(word)) continue;
      let cues = vocabulary.get(word);
      if (!cues) {
        cues = terms(word).filter(t => lookup.has(t));
        if (vocabulary.size < 12000) vocabulary.set(word, cues);
      }
      for (const cue of cues) overlaps.add(cue);
    }
    if (overlaps.size < 3) return;
    scores.fill(0);
    for (const term of overlaps) {
      const list = lookup.get(term);
      if (list) for (const i of list) scores[i] += term.startsWith('@') ? 1 : 2;
    }
    for (let i = 0; i < rows.length; i++) {
      if (scores[i] < 6 || rows[i].id === entry.id) continue;
      const { sources, excluded, identifier } = matches[i];
      if (identifier && identifier !== referenceNumber(entry.text)) continue;
      for (const citation of entry.citations) {
        if (excluded.has(distinct(citation))) continue;
        const source = citation.originalHash || citation.sourceId;
        const previous = sources.get(source);
        if (!previous || previous.score < scores[i])
          sources.set(source, { score: scores[i], citation });
      }
    }
  };
  brain.facts.forEach(compare);
  brain.timeline.forEach(compare);
  rows.forEach((row, i) => {
    const extra = [...matches[i].sources.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(m => m.citation);
    if (extra.length) row.related = [...(row.related ?? []), ...extra];
  });
}

function timingAnswers(brain: CaseBrain, accept: (cs: Citation[]) => boolean) {
  const index = new Map<string, CaseBrainEvent | null>();
  if (!brain.questions.some(q => /^(?:at )?what time did /i.test(q.text)))
    return index;
  const verbs: Record<string, string> = {
    arrived: 'arrive',
    departed: 'depart',
    left: 'leave',
    called: 'call',
    returned: 'return',
    started: 'start',
    stopped: 'stop',
    ended: 'end',
  };
  for (const event of brain.timeline) {
    if (event.clock !== 'event' || !accept(event.citations)) continue;
    for (const cite of event.citations) {
      const hit =
        /^([\p{L} .'-]{3,80}) (arrived|departed|left|called|returned|started|stopped|ended) at (\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]\.?m\.?)?)(?:[. ]|$)/iu.exec(
          cite.quote.trim()
        );
      if (!hit || !event.when.toLowerCase().includes(hit[3].toLowerCase()))
        continue;
      const key = hit[1].toLowerCase() + ' ' + verbs[hit[2].toLowerCase()];
      const previous = index.get(key);
      index.set(
        key,
        event.disputed ||
          previous === null ||
          (previous && previous.when !== event.when)
          ? null
          : event
      );
    }
  }
  return index;
}

export function buildBrief(
  brain: CaseBrain,
  items: ReviewItem[]
): (focus: ReviewFocus) => ReviewResult {
  const candidates = new Map<string, Candidate>();
  const decided = new Set<string>();
  const accept = (cs: Citation[]) =>
    cs.length > 0 && cs.every(c => valid(brain.projectId, c));
  const offer = (candidate: Candidate) => {
    const key = candidate.row.title.toLowerCase();
    const existing = candidates.get(key);
    if (!existing || existing.score < candidate.score)
      candidates.set(key, candidate);
  };
  for (const item of items) {
    if (!accept(item.citations)) continue;
    if (item.state !== 'pending') {
      if (item.category === 'Conflict' || item.category === 'Lead')
        decided.add(
          item.text + '\n' + item.citations.map(distinct).sort().join('\n')
        );
      continue;
    }
    if (item.category !== 'Missing item' || !item.reference) continue;
    const precise = /\.\w{2,5}\b/i.test(item.citations[0].quote);
    offer({
      kind: 'reference',
      score: precise ? 22 : 8,
      row: {
        id: item.id,
        title: 'Referenced evidence',
        text:
          'No filename match for “' +
          item.citations[0].quote +
          '” in this case.',
        detail:
          'The reference could use a different name. A missing filename match does not establish that evidence is absent.',
        label: 'File reference',
        citations: item.citations,
      },
    });
  }

  for (const conflict of brain.contradictions) {
    if (
      conflict.verification !== 'supported' ||
      !accept(conflict.citations) ||
      isReadingMismatch(conflict) ||
      (decided.size &&
        decided.has(
          (conflict.kind ?? 'Possible conflict') +
            ' — ' +
            conflict.text +
            '\n' +
            conflict.citations.map(distinct).sort().join('\n')
        ))
    )
      continue;
    // The independent comparison pass checks these two passages. Never
    // substitute an unrelated third citation to make an invalid pair pass.
    const [a, b] = conflict.citations;
    if (!b || !separateAccounts(a, b)) continue;
    const title =
      conflict.kind === 'timing'
        ? 'Timing across accounts'
        : conflict.kind === 'changed statement'
          ? 'Change in an account'
          : 'Accounts that differ';
    offer({
      kind: 'conflict',
      score: 32,
      row: {
        id: conflict.id,
        title,
        text: conflict.text,
        label: 'Possible conflict',
        citations: conflict.citations,
      },
    });
  }

  // A parsed event plus an exact passage can answer a narrow timing
  // question. Index these answers across all sources before ranking leads.
  // Keep contested readings, identity and compound questions unresolved.
  const answers = timingAnswers(brain, accept);
  for (const question of brain.questions) {
    const all = [...question.citations, ...(question.counter ?? [])];
    if (
      !accept(question.citations) ||
      !accept(all) ||
      !question.text.trim() ||
      noise.test(question.text) ||
      (decided.size &&
        decided.has(
          [question.kind, question.text, question.limitation]
            .filter(Boolean)
            .join(' · ') +
            '\n' +
            all.map(distinct).sort().join('\n')
        ))
    )
      continue;
    const timing =
      /^(?:at )?what time did (.{3,80}) (arrive|depart|leave|call|return|start|stop|end)\?$/i.exec(
        question.text.trim()
      );
    const answer =
      timing &&
      !question.counter?.length &&
      answers.get((timing[1] + ' ' + timing[2]).toLowerCase());
    if (answer) {
      const hit = account(answer);
      hit.score = Math.max(17, hit.score);
      hit.row.detail = question.text;
      hit.row.related = question.citations;
      offer(hit);
      continue;
    }
    const favorable = question.kind === 'favorable';
    const gap = question.kind === 'gap';
    const material = themes.find(([pattern]) => pattern.test(question.text));
    offer({
      kind: 'question',
      score:
        (favorable ? 22 : gap ? 15 : question.kind === 'credibility' ? 10 : 3) +
        (material ? 4 : 0) -
        (administrative.test(question.text) ? 10 : 0),
      row: {
        id: question.id,
        title: favorable
          ? 'Potential defense evidence'
          : gap
            ? 'Evidence still in question'
            : question.kind === 'credibility'
              ? 'Reliability of an account'
              : 'Open question',
        label: 'Open question',
        text: question.text,
        detail: question.limitation,
        citations: question.citations,
        related: question.counter,
      },
    });
  }

  // Names can favor a self-contained statement over one that only says
  // "he" or "she". They are never used here to join people or sources.
  const participants = new Set<string>();
  for (const person of brain.people) {
    if (
      (person.role === 'defendant' || person.role === 'victim') &&
      accept(person.citations)
    ) {
      for (const part of person.name.toLowerCase().match(/[\p{L}]{4,}/gu) ?? [])
        participants.add(part);
    }
  }
  // Repeated extracts share a topic in the brief. This is only choice of
  // representative, never a claim that the events are the same.
  const seen = new Set<string>();
  const add = (entry: Observation) => {
    if (
      !entry.text.trim() ||
      !accept(entry.citations) ||
      noise.test(entry.text) ||
      ('basis' in entry && entry.basis === 'inference') ||
      ('disputed' in entry && entry.disputed)
    )
      return;
    const key = entry.text;
    if (seen.has(key)) return;
    seen.add(key);
    const candidate = account(entry);
    if (participants.size && candidate.score > 0) {
      const words = entry.text.toLowerCase().match(/[\p{L}]{4,}/gu) ?? [];
      candidate.score += Math.min(
        2,
        new Set(words.filter(w => participants.has(w))).size
      );
    }
    offer(candidate);
  };
  brain.facts.forEach(add);
  brain.timeline.forEach(add);
  const ordered = [...candidates.values()].sort((a, b) => b.score - a.score);
  const synopsis = ordered.filter(
    c =>
      c.score > 0 &&
      (c.kind === 'account' || c.kind === 'event') &&
      c.row.text.length <= 220
  );
  const initial =
    synopsis.find(c => c.row.title === 'Charges in the record') ?? synopsis[0];
  const summary: ReviewRow[] = [];
  if (initial) {
    summary.push(initial.row);
    const other =
      synopsis.find(
        c =>
          c !== initial &&
          c.row.text.length + initial.row.text.length <= 318 &&
          c.row.title === 'Account of the incident'
      ) ??
      synopsis.find(
        c =>
          c !== initial &&
          c.row.text.length + initial.row.text.length <= 318 &&
          c.kind === 'event'
      );
    if (other) summary.push(other.row);
  }
  const rows: ReviewRow[] = [];
  const shown = new Set<string>();
  let leads = 0;
  for (const { row, kind, score } of ordered) {
    if (rows.length === 8) break;
    if ((score <= 0 && rows.length) || (kind === 'question' && leads >= 1))
      continue;
    if (shown.has(row.text)) continue;
    shown.add(row.text);
    if (kind === 'question') leads++;
    rows.push(row);
  }
  addContext(
    brain,
    rows.filter(r => r.label !== 'File reference')
  );
  const result: ReviewResult = {
    rows,
    total: rows.length,
    summary: summary.map(r => r.text).join(' '),
    citations: summary.flatMap(r => r.citations),
  };
  return () => result;
}
