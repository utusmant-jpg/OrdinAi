import { ModelError } from '../models/model-error';
import type { Observation } from './recording-journal';
import { type RecordingStep, timecode } from './recording-plan';

export const maiModel = 'microsoft/mai-transcribe-2.5';
export const maiOptions = {
  azure: {
    timestamps: 'word',
    transcribeStyle: 'verbatim',
    diarization: { enabled: true },
  },
};

// Keep a single speaker namespace across journal checkpoints. Never join
// independent tracks or reuse a voice number after a provider request resets.
export type SpeechWindow = {
  start: number;
  seconds: number;
  stream: number;
  channels: number;
  part: number;
};
export function speechWindows(steps: RecordingStep[]) {
  const windows = new Map<RecordingStep, SpeechWindow>();
  const active = new Map<number, SpeechWindow>();
  for (const step of steps) {
    if (step.mode !== 'audio') continue;
    let window = active.get(step.stream);
    const end = step.start + step.seconds;
    if (
      !window ||
      end - window.start > 7200.001 ||
      Math.abs(window.start + window.seconds - step.start) > 0.001
    ) {
      window = {
        start: step.start,
        seconds: 0,
        channels: step.channels ?? 1,
        stream: step.stream,
        part: (window?.part ?? 0) + 1,
      };
      active.set(step.stream, window);
    }
    window.seconds = end - window.start;
    windows.set(step, window);
  }
  return windows;
}

type Word = { text: string; start: number; end: number; speaker: number };
type Turn = {
  unattributed?: true;
  start: number;
  end: number;
  text: string;
  speaker: number;
};
export type MaiReading = { turns: Turn[]; words: Word[] };
export class MaiMetadataError extends ModelError {}
function invalid(): never {
  throw new MaiMetadataError(
    'MAI-Transcribe-2.5 returned incomplete speaker or timing data.'
  );
}
const normalize = (s: string) => s.replace(/\s/g, '');
export function parseMai(data: any, begin: number, end: number): MaiReading {
  const phrases = data?.providerMetadata?.azure?.phrases;
  if (typeof data?.text !== 'string' || !Array.isArray(phrases)) invalid();
  // Azure can mask individual words in its timed metadata while retaining
  // the verbatim text in the same response. Only align identical token
  // boundaries and matching punctuation. Never guess at a missing word.
  const verbatim = data.text.match(/\S+/gu) ?? [];
  let cursor = 0;
  const turns: Turn[] = [];
  const words: Word[] = [];
  for (const p of phrases) {
    if (
      typeof p?.text !== 'string' ||
      !p.text.trim() ||
      !Number.isSafeInteger(p.speaker) ||
      p.speaker < 0
    )
      invalid();
    const speaker = p.speaker + 1;
    let turn: Turn | undefined;
    const timed = Array.isArray(p.words) && p.words.length;
    const units = timed ? p.words : [p];
    if (
      timed &&
      normalize(units.map((w: any) => w?.text).join(' ')) !== normalize(p.text)
    )
      invalid();
    for (const w of units) {
      if (
        typeof w?.text !== 'string' ||
        !w.text.trim() ||
        !Number.isFinite(w.offsetMilliseconds) ||
        w.offsetMilliseconds < 0 ||
        !Number.isFinite(w.durationMilliseconds) ||
        w.durationMilliseconds < 0
      )
        invalid();
      const start = begin + w.offsetMilliseconds / 1000;
      const stop = Math.min(
        end,
        start + Math.max(1, w.durationMilliseconds) / 1000
      );
      if (start >= end || stop <= start) invalid();
      const text = w.text.trim().replace(/\S+/gu, (token: string) => {
        const raw = verbatim[cursor++];
        if (raw === token) return token;
        if (
          !raw ||
          !token.includes('*') ||
          raw.length !== token.length ||
          [...token].some((c, i) =>
            c === '*' ? !/[\p{L}\p{N}]/u.test(raw[i]) : raw[i] !== c
          )
        )
          invalid();
        return raw;
      });
      if (timed) words.push({ text, start, end: stop, speaker });
      if (!turn || start - turn.end >= 2.5 || start - turn.start >= 15) {
        turn = { text, start, end: stop, speaker };
        turns.push(turn);
      } else {
        turn.end = Math.max(turn.end, stop);
        turn.text += ' ' + text;
      }
    }
  }
  if (
    cursor !== verbatim.length ||
    normalize(turns.map(t => t.text).join(' ')) !== normalize(data.text)
  )
    invalid();
  // A single provider phrase can contain both a question and the
  // response. Only separate at a timed word boundary with a direct
  // address. Preserve every raw token and never infer who replied.
  return { turns: separateReplies(turns, words), words };
}

export function separateReplies(turns: Turn[], words: Word[]) {
  const result: Turn[] = [];
  let cursor = 0;
  for (const turn of turns) {
    const match =
      /\? (?=(?:(?:Yes|No|So|Well|Thank you|Absolutely), )?(?:(?:Chief )?Justice \p{Lu}[\p{L}’'-]+|Your Honor|Mr\. Chief Justice)[,.](?: |$))/u.exec(
        turn.text
      );
    if (!match || turn.unattributed) {
      result.push(turn);
      continue;
    }
    while (cursor < words.length && words[cursor].start < turn.start) cursor++;
    let next = cursor;
    while (next < words.length && words[next].start < turn.end) next++;
    const span = words.slice(cursor, next);
    const cut = span.findIndex(w => w.text.endsWith('?')) + 1;
    if (
      !cut ||
      cut >= span.length ||
      span.some(w => w.speaker !== turn.speaker) ||
      span.map(w => w.text).join(' ') !== turn.text ||
      span
        .slice(0, cut)
        .map(w => w.text)
        .join(' ').length !==
        match.index + 1 ||
      span[cut].start < span[cut - 1].end
    ) {
      result.push(turn);
      continue;
    }
    result.push(
      {
        ...turn,
        text: turn.text.slice(0, match.index + 1),
        end: span[cut - 1].end,
      },
      {
        ...turn,
        text: turn.text.slice(match.index + 2),
        start: span[cut].start,
        unattributed: true,
      }
    );
  }
  return result;
}

export function maiObservation(
  reading: MaiReading,
  start: number,
  seconds: number,
  part: number | string
): Observation {
  const inside = (t: { start: number }) =>
    t.start >= start && t.start < start + seconds;
  const turns = reading.turns.filter(inside);
  const words = reading.words.filter(inside);
  const range = (a: number, b: number) =>
    'Audio ' + timecode(a) + '–' + timecode(b);
  return {
    model: maiModel,
    aligned: true,
    kind: turns.length || words.length ? 'speech' : 'no-speech',
    words,
    passages: turns.length
      ? turns.map((t, i) => ({
          locator: range(t.start, t.end) + ', speech segment ' + (i + 1),
          text:
            'Machine transcript (verify against original): ' +
            (t.unattributed ? 'Speaker unassigned' : 'Speaker ' + t.speaker) +
            (typeof part === 'string'
              ? ' (' + part + ')'
              : part > 1
                ? ' (part ' + part + ')'
                : '') +
            ': ' +
            t.text,
        }))
      : words.length
        ? []
        : [
            {
              locator: range(start, start + seconds),
              text: 'The transcription service returned no intelligible speech for this interval. This is not proof of silence.',
            },
          ],
  };
}
