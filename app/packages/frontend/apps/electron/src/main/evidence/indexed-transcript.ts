import type { DiscoveryPassage } from '../../shared/ordin-discovery';
import type { RecordingPlan } from '../../shared/ordin-recordings';
import {
  Journal,
  journalPath,
  resultPassages,
  savedPlan,
} from './recording-journal';
import { recordingSteps, timecode } from './recording-plan';

export type SpeechRow = {
  track: number;
  locator: string;
  range: string;
  text: string;
  gap?: true;
};

function elapsed(clock: string) {
  const [h, m, s] = clock.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

const interval =
  /^Audio (\d+:\d\d:\d\d(?:\.\d+)?)[–-](\d+:\d\d:\d\d(?:\.\d+)?)(?:, speech segment (\d+))?(?: · recording (index|gap), track (\d+))?(?:, part (\d+))?$/i;
const label =
  /^(?:(?:Local|Gemini) )?Machine transcript(?: \(verify against original\))?:\s*/i;

// A segment number is local to a transcription window. The same ordinal
// in the next window or on a different stream is a different observation.
function windowRows(
  passages: DiscoveryPassage[],
  track: number,
  fallback: string,
  checkOrder: boolean
) {
  const rows: SpeechRow[] = [];
  const gap = (text: string, range = fallback) =>
    rows.push({ track, range, text, gap: true, locator: range });
  let next = 1;
  let lastStart = -1;
  let part = 0;
  for (const p of passages) {
    const match = interval.exec(p.locator);
    if (!match || (match[5] !== undefined && Number(match[5]) !== track)) {
      gap('Unreadable segment reference');
      continue;
    }
    const [, start, end, ordinal, kind, , piece] = match;
    const range = start + '–' + end;
    const number = Number(ordinal);
    const previous = rows.at(-1);
    if (piece && Number(piece) > 1) {
      if (
        !previous ||
        previous.gap ||
        previous.range !== range ||
        Number(piece) !== part + 1 ||
        previous.locator.replace(/, part \d+$/, '') !==
          p.locator.replace(/, part \d+$/, '')
      ) {
        gap('Missing part of a segment', range);
      } else {
        previous.text += p.text;
        part++;
      }
      continue;
    }
    part = Number(piece || 0);
    if (
      kind === 'gap' ||
      !p.text.trim() ||
      /^(?:Recording gap\.|Whisper 1 could not reliably)/i.test(p.text)
    ) {
      gap('Speech unavailable', range);
      continue;
    }
    if (
      /^(?:The transcription service returned no intelligible speech|The decoded audio samples in this interval are all zero)/.test(
        p.text
      )
    )
      continue;
    if (elapsed(end) < elapsed(start) || elapsed(start) < lastStart) {
      gap('Inconsistent segment times', range);
    }
    lastStart = elapsed(start);
    if (checkOrder && ordinal && next !== number) {
      if (number > next)
        gap(
          'Missing segment' +
            (number === next + 1
              ? ' ' + next
              : 's ' + next + '–' + (number - 1)),
          previous ? previous.range.split('–')[1] + '–' + start : fallback
        );
      else gap('Conflicting segment numbers', range);
    }
    next = number + 1;
    const text = p.text.replace(label, '');
    if (!text.trim()) {
      gap('Speech unavailable', range);
      continue;
    }
    rows.push({ track, locator: p.locator, range, text });
  }
  return rows;
}

// Read the current journal, without the case search budget, secondary
// observations or estimated speaker names used for conversational retrieval.
export function journalTranscript(
  plan: RecordingPlan,
  journal: Pick<Journal, 'get'>
) {
  const rows: SpeechRow[] = [];
  let i = 0;
  for (const step of recordingSteps(plan)) {
    const result = journal.get(i++);
    if (step.mode !== 'audio') continue;
    const track = step.stream;
    const range =
      timecode(step.start) + '–' + timecode(step.start + step.seconds);
    const obs = result?.observation;
    const gap = (text: string) =>
      rows.push({ track, range, locator: range, text, gap: true });
    if (!obs || obs.kind === 'frame') {
      gap(result?.issue ? 'Speech unavailable' : 'Audio not processed');
      continue;
    }
    if (obs.kind !== 'speech') {
      if (result?.issue || obs.kind === 'no-speech')
        gap('No speech transcribed');
      continue;
    }
    const parts = windowRows(resultPassages(result), track, range, true);
    rows.push(...parts);
    const last = parts.findLast(row => !row.gap);
    if (
      !last ||
      (obs.savedPassages !== undefined &&
        obs.savedPassages !== obs.passages.length) ||
      (obs.words?.length &&
        obs.words[obs.words.length - 1].start >
          elapsed(last.range.split('–')[1]) + 0.01)
    )
      gap('Missing speech in this interval');
  }
  return rows.sort((a, b) => a.track - b.track);
}

export async function readIndexedSpeech(directory: string) {
  const dir = journalPath(directory);
  const plan = await savedPlan(dir);
  if (!plan) return;
  return journalTranscript(plan, await Journal.open(dir));
}

// Quick chat stores the original timed paragraphs together with frame notes.
// Extract only Audio blocks from the full saved note, never its chat preview.
export function quickTranscript(note: string) {
  const rows: SpeechRow[] = [];
  for (const block of note.split(/\n\n(?=Track \d+ at \d+:)/)) {
    const track = Number(/^Track (\d+) at /.exec(block)?.[1] ?? 0);
    const passages: DiscoveryPassage[] = [];
    for (const part of block.split(/\n\n(?=(?:Audio|Frame at) \d+:)/)) {
      if (!part.startsWith('Audio ')) continue;
      const [locator, ...lines] = part.split('\n');
      passages.push({ locator, text: lines.join('\n').trim() });
    }
    rows.push(
      ...windowRows(passages, track, 'Saved audio', block.startsWith('Track '))
    );
  }
  return rows.sort((a, b) => a.track - b.track);
}

export function legacyTranscript(passages: DiscoveryPassage[]) {
  const tracks = new Map<number, DiscoveryPassage[]>();
  for (const p of passages) {
    const match = interval.exec(p.locator);
    if (!match?.[5]) continue;
    const track = Number(match[5]);
    if (!tracks.has(track)) tracks.set(track, []);
    tracks.get(track)?.push(p);
  }
  return [...tracks].flatMap(([track, ps]) => [
    {
      track,
      locator: 'Legacy index',
      range: 'Legacy index',
      gap: true as const,
      text: 'Full interval coverage unavailable',
    },
    ...windowRows(ps, track, 'Saved audio', false),
  ]);
}
