export type RecordingRange = { start: number; end: number };

// Only written by a successful local playback command. A previous model
// reply, citation, open tab or filename cannot authorize a new range.
export type PlaybackSelection = RecordingRange & {
  fileId: string;
  projectId?: string;
  sha256?: string;
  track?: number;
};

export const replayError =
  'Which excerpt should I replay? Give the recording and both times.';

export function replayRequest(question: string) {
  const q = question
    .trim()
    .toLowerCase()
    .replace(
      /^(?:(?:please|ok(?:ay)?|can you|could you|would you|can u|now)[, ]+)+/,
      ''
    );
  if (
    !/^(?:replay|play|repeat|watch|listen to|show|run)\b/.test(q) ||
    !(
      /^(?:replay|repeat)\b/.test(q) ||
      /\b(?:same|again|once more|previous|last (?:clip|excerpt|segment|interval))\b/.test(
        q
      )
    ) ||
    recordingRange(q)
  )
    return;
  if (
    /^repeat\b/.test(q) &&
    !/\b(?:clip|excerpt|playback|segment|recording|video|audio|interval|snippet)\b/.test(
      q
    )
  )
    return;
  if (
    /^(?:show|run)\b/.test(q) &&
    !/\b(?:clip|excerpt|playback|segment|recording|video|audio|interval|snippet)\b/.test(
      q
    )
  )
    return;
  const duration =
    /\b(\d+(?:\.\d+)?)\s*[-‐‑–]?\s*(seconds?|secs?|s|minutes?|mins?)\b/.exec(q);
  const remainder = q
    .replace(duration?.[0] ?? '', ' ')
    .replace(
      /\b(?:replay|play|repeat|run|watch|listen to|show|me|the|it|that|this|same|just|only|last|previous|exact|clip|part|excerpt|recording|segment|interval|snippet|video|audio|selection|once|one more time|again|more|and|then|stop|pause|at the end|please)\b/g,
      ' '
    )
    .replace(/[\s,.!?]+/g, '');
  return {
    ambiguous: !!remainder,
    duration: duration
      ? Number(duration[1]) * (duration[2].startsWith('m') ? 60 : 1)
      : undefined,
  };
}

export function matchingReplay(
  request: NonNullable<ReturnType<typeof replayRequest>>,
  selection?: PlaybackSelection
) {
  return (
    !!selection &&
    !request.ambiguous &&
    Number.isFinite(selection.start) &&
    Number.isFinite(selection.end) &&
    selection.start >= 0 &&
    selection.end > selection.start &&
    (request.duration === undefined ||
      Math.abs(selection.end - selection.start - request.duration) < 0.0005)
  );
}

export function clockSeconds(clock: string) {
  return clock.split(':').reduce((s, part) => s * 60 + Number(part), 0);
}

// Keep wall-clock dates and single seek points out of interval commands.
// A second explicit stop must agree with the range before we start playback.
const clock = String.raw`(?<![\d:])((?:\d{1,6}:[0-5]\d|\d{1,6}):[0-5]\d(?:\.\d{1,3})?)(?![\d:]|\.\d)`;
const interval = new RegExp(
  clock +
    '\\s*(?:[-–—]|to|through|until|and|(?:,?\\s*(?:and\\s+)?(?:then\\s+)?(?:stop|pause)(?:\\s+at)?))\\s*' +
    clock,
  'gi'
);
export function recordingRange(
  question: string
): RecordingRange | 'invalid' | undefined {
  const matches = [...question.matchAll(interval)];
  if (!matches.length) {
    // A malformed end must not silently become an unbounded point seek.
    if (
      /\b\d+(?::\d+){1,2}(?:\.\d+)?\s*(?:[-–—]|to|until|through)\s*\d+:\d+/i.test(
        question
      )
    )
      return 'invalid';
    return;
  }
  const [match] = matches;
  if (
    /\band\b/i.test(match[0]) &&
    !/\b(?:stop|pause)\b/i.test(match[0]) &&
    !/\bbetween\s*$/i.test(question.slice(0, match.index))
  )
    return;
  const start = clockSeconds(match[1]);
  const end = clockSeconds(match[2]);
  if (matches.length !== 1 || end <= start) return 'invalid';
  const rest = question.slice(match.index + match[0].length);
  if (/^\s*(?:[-–—]|to|until|through)\s*\d+:\d+/i.test(rest)) return 'invalid';
  for (const stop of rest.matchAll(/\b(?:stop|pause)\s+at\s+([\d:.]+)/gi)) {
    if (clockSeconds(stop[1].replace(/\.$/, '')) !== end) return 'invalid';
  }
  return { start, end };
}

export const rangeError =
  'Give one recording interval with a start time and a later stop time.';

// One-shot, in the file's timebase. A compatibility player may start at a
// nonzero source offset or be replaced before it reaches the requested end.
// timeupdate alone can be hundreds of ms late. Recheck the media clock after
// stalls and rate changes and release the boundary for subsequent manual play.
export function bindPlaybackEnd(
  player: HTMLMediaElement,
  end: number,
  offset: () => number = () => 0,
  onFinish?: () => void
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const events = [
    'play',
    'playing',
    'pause',
    'timeupdate',
    'seeking',
    'seeked',
    'ratechange',
    'ended',
  ];
  function dispose() {
    clearTimeout(timer);
    for (const event of events) player.removeEventListener(event, check);
  }
  function check() {
    clearTimeout(timer);
    const target = end - offset();
    const remaining = target - player.currentTime;
    if (remaining <= 0.001) {
      dispose();
      onFinish?.();
      player.pause();
      if (remaining < -0.001) player.currentTime = Math.max(0, target);
    } else if (
      !player.paused &&
      !player.ended &&
      !player.seeking &&
      player.playbackRate > 0
    ) {
      timer = setTimeout(
        check,
        Math.min(1000, Math.max(8, (remaining * 1000) / player.playbackRate))
      );
    }
  }
  for (const event of events) player.addEventListener(event, check);
  return dispose;
}
