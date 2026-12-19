import type { DiscoveryPassage } from '@affine/electron/ordin-discovery';

import { momentInterval } from './case-moments';

export type TimedReading = {
  start: number;
  end: number;
  locator: string;
  text: string;
};

export function recordingReadings(passages: DiscoveryPassage[]) {
  const speech: TimedReading[] = [];
  const frames: TimedReading[] = [];
  for (const { locator, text } of passages) {
    if (/recording gap|timing unavailable|non-speech sound/i.test(locator))
      continue;
    const at = momentInterval(locator);
    if (!at || !Number.isFinite(at.start) || !Number.isFinite(at.end)) continue;
    const body = text
      .replace(
        /^\s*(?:Gemini |Local )?Machine (?:transcript|observation) \(verify against original\):\s*/i,
        ''
      )
      .trim();
    if (
      !body ||
      /^The transcription service returned no intelligible speech/i.test(body)
    )
      continue;
    const row = { ...at, locator, text: body };
    if (/^Frame at /i.test(locator)) frames.push(row);
    else if (at.end > at.start) speech.push(row);
  }
  const byStart = (a: TimedReading, b: TimedReading) => a.start - b.start;
  return { speech: speech.sort(byStart), frames: frames.sort(byStart) };
}

export type Readings = ReturnType<typeof recordingReadings>;

// Keep the original half-open speech ranges. A frame near a cue is only
// a sample at its own timestamp, never a description of the entire cue.
export function atRecordingTime(readings: Readings, elapsed: number) {
  const { frames, speech } = readings;
  const active = speech.filter(
    row => row.start <= elapsed && elapsed < row.end
  );
  let lo = 0,
    hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid].start < elapsed) lo = mid + 1;
    else hi = mid;
  }
  const frame = [frames[lo - 1], frames[lo]]
    .filter(row => row && Math.abs(row.start - elapsed) <= 5)
    .sort(
      (a, b) => Math.abs(a.start - elapsed) - Math.abs(b.start - elapsed)
    )[0] as TimedReading | undefined;
  return { active, frame };
}

// A distinctive phrase at the start of a short cue provides a candidate
// time. Do not interpolate individual word times within a transcript block.
function phrases(readings: Readings) {
  const result = new Map<string, TimedReading | null>();
  for (const cue of readings.speech) {
    if (
      cue.end - cue.start > 12 ||
      /\[(?:inaudible|unclear|unintelligible)\]/i.test(cue.text)
    )
      continue;
    const words = cue.text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.slice(0, 7);
    if (!words || words.length < 5 || new Set(words).size < 4) continue;
    const key = words.join(' ');
    result.set(key, result.has(key) ? null : cue);
  }
  return result;
}

type Pair = { here: TimedReading; there: TimedReading; offset: number };
export type ClockFit = {
  start: number;
  end: number;
  anchorA: number;
  anchorB: number;
  driftSecondsPerHour: number;
  matches: number;
  maxResidual: number;
  example: string;
};

function median(numbers: number[]) {
  numbers.sort((a, b) => a - b);
  return (
    (numbers[(numbers.length - 1) >> 1] + numbers[numbers.length >> 1]) / 2
  );
}

// Estimate drift from widely spaced cue pairs. Use evenly distributed
// pivots to bound the work on long interviews. Reject extrapolation from
// short clusters and slopes inconsistent with ordinary recorder clocks.
function fit(pairs: Pair[]): ClockFit | undefined {
  if (pairs.length < 3) return;
  const span = pairs[pairs.length - 1].here.start - pairs[0].here.start;
  if (span < 20) return;
  const slopes: number[] = [];
  for (let i = 0; i < pairs.length; i += Math.ceil(pairs.length / 16)) {
    for (const pair of pairs) {
      const dt = pair.here.start - pairs[i].here.start;
      if (Math.abs(dt) >= span / 3)
        slopes.push((pair.offset - pairs[i].offset) / dt);
    }
  }
  const drift = median(slopes);
  if (!Number.isFinite(drift) || Math.abs(drift) > 0.005) return;
  const offset = median(
    pairs.map(pair => pair.offset - drift * pair.here.start)
  );
  const residual = (pair: Pair) =>
    Math.abs(pair.offset - (offset + drift * pair.here.start));
  const matches = pairs.filter(pair => residual(pair) <= 0.35);
  if (matches.length < Math.max(3, pairs.length * 0.8)) return;
  const first = matches[0],
    last = matches[matches.length - 1];
  if (last.here.start - first.here.start < 20) return;
  const anchorB = first.here.start * (1 + drift) + offset;
  if (anchorB < 0) return;
  return {
    start: first.here.start,
    end: last.here.start,
    anchorA: first.here.start,
    anchorB,
    driftSecondsPerHour: drift * 3600,
    matches: matches.length,
    maxResidual: matches.reduce(
      (max, pair) => Math.max(max, residual(pair)),
      0
    ),
    example: first.here.text,
  };
}

/** Native elapsed times only. No automatic clock or speaker attribution. */
export function suggestClocks(primary: Readings, peer: Readings) {
  const other = phrases(peer);
  const pairs: Pair[] = [];
  for (const [key, here] of phrases(primary)) {
    const there = other.get(key);
    if (here && there)
      pairs.push({ here, there, offset: there.start - here.start });
  }
  const fits: ClockFit[] = [];
  let group: Pair[] = [];
  const flush = () => {
    const result = fit(group);
    if (result) fits.push(result);
    group = [];
  };
  for (const pair of pairs) {
    const prev = group.at(-1);
    if (prev) {
      const dt = pair.here.start - prev.here.start;
      if (dt < 1 && Math.abs(pair.offset - prev.offset) < 0.35) continue;
      // A cut, pause or offset jump must never become a gradual speed change.
      if (
        pair.there.start <= prev.there.start ||
        Math.abs(pair.offset - prev.offset) > 0.75 + dt * 0.005
      )
        flush();
    }
    group.push(pair);
  }
  flush();
  return fits;
}
