import { recordingKind } from '@affine/electron/ordin-recordings';

import {
  matchingReplay,
  type PlaybackSelection,
  rangeError,
  recordingRange,
  replayError,
  replayRequest,
} from '../recording-range';
import type { CaseCitation, LibraryFile, Message } from '../workspace-state';
import {
  type CaseSelection,
  citationOrigin,
  locatorInterval,
  originalIsCurrent,
} from './case-retrieval';
import { spokenOrWritten } from './evidence-locators';
import {
  durationProblem,
  nameProblem,
  recordingDescription,
} from './indexed-document';
import { mediaPermissions } from './media-permissions';
import {
  recordingTime,
  resolveRecordings,
  transcriptData,
} from './recording-chat';

type IntervalRequest = {
  range: NonNullable<ReturnType<typeof recordingRange>>;
  playback: boolean;
  prior?: PlaybackSelection;
  replay?: boolean;
};

export function intervalRequest(
  question: string,
  previous?: Message
): IntervalRequest | undefined {
  const range = recordingRange(question);
  const permissions = mediaPermissions(question);
  if (permissions.recheck) return;
  const replay = permissions.player && replayRequest(question);
  const selection =
    previous?.role === 'assistant' && !previous.model
      ? previous.playback
      : undefined;
  if (
    replay ||
    (!range &&
      selection &&
      /\b(?:what .{0,32}(?:said|say|asked|ask|hear|spoken)|summari[zs]e|transcri(?:be|pt)|dialogue|speech)\b/i.test(
        question
      ) &&
      /\b(?:that|this|same|previous|last) (?:\d+[- ]seconds? )?(?:excerpt|clip|part|segment|interval|selection)\b/i.test(
        question
      ))
  ) {
    if (!selection || (replay && !matchingReplay(replay, selection)))
      return { range: 'invalid', playback: true, replay: true };
    return {
      range: { start: selection.start, end: selection.end },
      playback: !!replay,
      prior: selection,
      replay: true,
    };
  }
  if (!range) return;
  const intent = question.replace(
    /\b[\w.-]+\.(?:mp4|mov|webm|avi|mkv|mp3|wav|m4a|aac|flac|ogg)\b/gi,
    ' '
  );
  const playback =
    permissions.player &&
    /^(?:(?:please|ok|can you|could you|would you)[, ]+)*(?:play|replay|listen to|watch)\b/i.test(
      question
    );
  if (
    playback &&
    /\b(?:explain|analy[zs]e|summari[zs]e|compare|describe|tell me|what|why|who)\b/i.test(
      question
    )
  )
    return;
  if (
    !playback &&
    (!/\b(?:speaker|spoken|said|says?|asks?|asked|hear|transcri(?:be|pt)|speech|dialogue|exchange|words?)\b/i.test(
      question
    ) ||
      /\b(?:compare|versus|translate|why|report|affidavit|contradict|frames?|count|how many|all recordings|both recordings)\b/i.test(
        intent
      ) ||
      (/\b(?:before|after)\b/i.test(intent) && !strictBounds(intent)))
  )
    return;
  return { range, playback };
}

function strictBounds(question: string) {
  return /\b(?:only (?:between|from|within|inside)|(?:inside|within) (?:these|those|the) (?:bounds|times|interval)|(?:do not|don['’]?t|never) include|exclude|strictly)\b/i.test(
    question
  );
}

// A bounded request for the actual words has a primary answer already.
// A chat completion can substitute a different passage or even a frame.
export function recheckedSpeech(
  question: string,
  start: number,
  seconds: number,
  observations: CaseCitation[] | string
) {
  if (
    !/\b(?:what (?:exactly )?(?:(?:was|is) said|(?:words? )?(?:were|are|was|is) spoken)|(?:re-?)?transcribe|(?:exact|verbatim|full) (?:words|transcript)|give me (?:the )?transcript)\b/i.test(
      question
    ) ||
    /\b(?:compar\w*|versus|translat\w*|why|who|how|explain|analy[sz]\w*|summari[sz]\w*|contrast|contradict\w*|sound[s]?|frames?|visible|elsewhere|speaker \d+|other recordings?|both recordings?)\b/i.test(
      question
    )
  )
    return;
  const interval = recordingTime(start) + '–' + recordingTime(start + seconds);
  const sources: CaseCitation[] = [];
  const lines: string[] = [];
  if (typeof observations === 'string') {
    return {
      text: 'The audio recheck for ' + interval + ' could not be completed.',
      sources,
    };
  }
  let omitted = false;
  for (const row of observations) {
    if (/non-speech sound/i.test(row.locator)) continue;
    const time = locatorInterval(row.locator);
    if (
      !time ||
      !/^Audio /i.test(row.locator) ||
      time.start < start ||
      time.end > start + seconds + 1e-6 ||
      time.end <= time.start ||
      !/^(?:(?:Gemini|Local) )?Machine transcript\b/i.test(row.text) ||
      /timing unavailable/i.test(row.locator) ||
      sources.length >= 40
    ) {
      omitted = true;
      continue;
    }
    const body = spokenOrWritten(row.text.replace(/^Gemini /i, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !body ||
      sources.some(s => s.locator === row.locator && s.text === row.text)
    )
      continue;
    sources.push(row);
    lines.push(
      '- ' +
        recordingTime(time.start) +
        '–' +
        recordingTime(time.end) +
        ' · ' +
        body.replace(/([[\]\\*_])/g, '\\$1') +
        ' [E:' +
        sources.length +
        ']'
    );
  }
  return {
    text: !lines.length
      ? 'The recheck returned no transcribed words with usable timing inside ' +
        interval +
        '.'
      : 'Rechecked speech · ' +
        interval +
        '\n\n' +
        lines.join('\n') +
        (omitted ? '\n\nOnly the listed segments could be included.' : ''),
    sources,
  };
}

export function rangeLocator(start: number, end: number, track?: number) {
  return (
    'Recording at ' +
    recordingTime(start) +
    '–' +
    recordingTime(end) +
    (track !== undefined ? ' · track ' + track : '')
  );
}

// A description may name only part of a file, e.g. "the 2-minute north
// entrance audio file". Require every identifying word, within one source.
function describedRecording(question: string) {
  const match =
    /\b(\d{1,6}(?:\.\d{1,3})?)[\s‐‑–-]*(seconds?|secs?|minutes?|mins?|hours?|hrs?)(?:[- ]long)?\s+([^,;:.\n]*?)\b(audio|video|recording)(?: file| clip)?\b/i.exec(
      question
    );
  if (!match) return;
  const duration = recordingDescription(
    match[1] + ' ' + match[2] + ' ' + match[4]
  );
  const words = match[3].toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return { duration, words };
}

export async function intervalReply(
  request: NonNullable<ReturnType<typeof intervalRequest>>,
  question: string,
  files: LibraryFile[],
  scope: CaseSelection,
  named: boolean,
  previous: Message | undefined,
  open:
    | ((file: LibraryFile, locator: string, autoplay: boolean) => boolean)
    | undefined,
  active: () => boolean
): Promise<Pick<Message, 'text' | 'sources' | 'playback'> | undefined> {
  const { range, playback } = request;
  if (range === 'invalid')
    return { text: request.replay ? replayError : rangeError };
  const prior = request.prior;
  const description =
    !named && !prior ? describedRecording(question) : undefined;
  let matches = prior
    ? files.filter(
        f =>
          prior.projectId === scope.projectId &&
          f.projectId === prior.projectId &&
          f.id === prior.fileId &&
          !!prior.sha256 &&
          f.sha256 === prior.sha256 &&
          recordingKind(f.name)
      )
    : named
      ? files.filter(f => recordingKind(f.name))
      : resolveRecordings(question, files, scope, previous);
  if (description?.words.length)
    matches = matches.filter(f => {
      const parts = new Set(f.name.toLowerCase().match(/[\p{L}\p{N}]+/gu));
      return description.words.every(w => parts.has(w));
    });
  if (prior && matches.length !== 1) return { text: replayError };
  if (matches.length !== 1 || (named && files.length !== 1))
    return nameProblem(
      {
        error: matches.length
          ? 'Which recording do you mean?'
          : 'I couldn’t match that recording in the selected files.',
        choices: matches,
      },
      scope.projectId
    );
  const file = matches[0];
  if (description?.duration) {
    const error = await durationProblem(file, description.duration, false);
    if (!active()) return;
    if (error) return { text: error };
  }
  const { id, sha256 } = file;
  const { projectId } = scope;
  const trackLabel = /\btrack\s+(\d+)\b/i.exec(question);
  const track =
    prior?.track ?? (trackLabel ? Number(trackLabel[1]) : undefined);
  if (track !== undefined && !Number.isSafeInteger(track))
    return { text: 'Specify the recording track number.' };
  const api = window.ordinDiscovery;
  if (playback) {
    if (
      prior &&
      (!api ||
        !(await originalIsCurrent(
          api.verifyForQuery ?? api.verifyOriginal,
          projectId,
          id
        )))
    )
      return {
        text: 'I couldn’t verify the original recording for replay. Check the file in Files.',
      };
    if (!active()) return;
    if (
      !file.sourceStatus ||
      !open?.(file, rangeLocator(range.start, range.end, track), true)
    )
      return { text: 'I couldn’t open that recording in the player.' };
    return {
      playback: {
        projectId,
        fileId: id,
        sha256,
        ...range,
        ...(track !== undefined ? { track } : {}),
      },
      text:
        'Opened ' +
        file.name +
        ' to play from ' +
        recordingTime(range.start) +
        ' to ' +
        recordingTime(range.end) +
        '.',
    };
  }
  if (
    !api ||
    !sha256 ||
    !(await originalIsCurrent(
      api.verifyForQuery ?? api.verifyOriginal,
      projectId,
      id
    ))
  )
    return {
      text: 'I couldn’t verify the original recording. Check the file in Files.',
    };
  if (!active()) return;
  const data = await api.read(projectId, id, range);
  if (!active()) return;
  if (
    !data.ok ||
    data.value.projectId !== projectId ||
    data.value.id !== id ||
    data.value.sha256 !== sha256
  )
    return {
      text: 'I couldn’t verify the saved transcript for this recording.',
    };

  // Filter before speaker reconciliation. Never mix later clip rechecks, frames
  // or a similarly named file with the standing transcript.
  const passages = data.value.passages.filter(p => {
    if (!/^Audio .+recording (?:index|gap), track \d+/i.test(p.locator))
      return false;
    if (
      track !== undefined &&
      Number(/\btrack (\d+)/i.exec(p.locator)?.[1]) !== track
    )
      return false;
    const interval = locatorInterval(p.locator);
    if (!interval || interval.start >= range.end || interval.end <= range.start)
      return false;
    if (p.reading?.originalSha256 && p.reading.originalSha256 !== sha256)
      return false;
    const state = citationOrigin(p, file).readingState;
    return state !== 'conflict' && state !== 'uncertain';
  });
  const { rows } = transcriptData({ ...data.value, passages }, sha256);
  // A single transcript passage can span minutes. Use the narrower, saved
  // word anchors when present, both for selection and for the player.
  const speaker =
    /\b(?:what|which [a-z]+) (?:did|does) speaker (\d+) (?:say|ask|request|tell|mention|report)\b/i.exec(
      question
    )?.[1];
  // Filter by speaker before preferring fully contained turns. An overlapping
  // turn from the requested speaker takes precedence over a different reply.
  // Word anchors split a turn into rows, only the first may carry its label.
  const labels = new Map<string, string>();
  const speech = rows.filter(row => {
    if (speaker) {
      const label =
        /^(?:\[(?:Counsel label|Possible voice match) · [^\]]+\]\s*)?Speaker (\d+)(?: \([^)]+\))?:/i.exec(
          row.text
        )?.[1];
      if (label) labels.set(row.key, label);
      if (labels.get(row.key) !== speaker) return false;
    }
    return (
      !row.gap && !row.quiet && row.start < range.end && row.end > range.start
    );
  });
  const bounded = speech.filter(
    c => c.start >= range.start && c.end <= range.end
  );
  // Do not trim a sentence at an invented word boundary. If the entire
  // request is inside a longer segment, disclose that segment's actual span.
  const selected = bounded.length || strictBounds(question) ? bounded : speech;
  const windowText =
    recordingTime(range.start) + '–' + recordingTime(range.end);
  if (!selected.length && !speaker)
    return {
      text:
        'The saved transcript has no speech with verified bounds inside ' +
        windowText +
        ' in ' +
        file.name +
        '. Would you like to recheck that audio interval?',
    };
  if (!selected.length)
    return {
      text:
        (speaker
          ? 'No speech is labeled Speaker ' + speaker + ' in '
          : 'No indexed speech is available for ') +
        windowText +
        ' in ' +
        file.name +
        '.',
    };
  const sources: CaseCitation[] = [];
  const lines: string[] = [];
  const tracks = new Set(selected.map(c => c.track));
  let size = 0;
  for (const cue of selected) {
    const text = cue.text.replace(/([[\]\\*_])/g, '\\$1').replace(/\s+/g, ' ');
    if (sources.length >= 40 || (size && size + text.length > 24000)) break;
    const original = locatorInterval(cue.locator);
    const locator =
      original && (original.start !== cue.start || original.end !== cue.end)
        ? cue.locator.replace(
            /^Audio [\d:.]+(?:[–-][\d:.]+)?/i,
            'Audio ' + recordingTime(cue.start) + '–' + recordingTime(cue.end)
          )
        : cue.locator;
    sources.push({
      projectId,
      sourceId: id,
      sourceName: file.name,
      sourceSha256: sha256,
      locator,
      text: cue.originalText.slice(0, 2000),
      unconfirmedSpeech: true,
    });
    lines.push(
      '- ' +
        (tracks.size > 1 ? 'Track ' + cue.track + ' · ' : '') +
        recordingTime(cue.start) +
        '–' +
        recordingTime(cue.end) +
        ' · ' +
        text +
        ' [E:' +
        sources.length +
        ']'
    );
    size += text.length;
  }
  const heading = !bounded.length
    ? 'Context only · Speech overlapping ' +
      windowText +
      ' may include words outside the excerpt.'
    : sources.length < selected.length
      ? 'First ' +
        sources.length +
        ' of ' +
        selected.length +
        ' segments within ' +
        windowText
      : speaker
        ? 'Speaker ' + speaker + ' · ' + windowText
        : 'Speech within ' + windowText;
  return {
    text: heading + '\n\n' + lines.join('\n'),
    sources,
  };
}
