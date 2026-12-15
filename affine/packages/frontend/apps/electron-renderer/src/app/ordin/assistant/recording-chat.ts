import type { DiscoveryContent } from '@affine/electron/ordin-discovery';

import { fileKind } from '../file-kind';
import {
  counselSpeakers,
  readWorkingTranscript,
  reviewedCues,
  type TranscriptCue,
} from '../sections/recording-transcript';
import type { CaseCitation, LibraryFile, Message } from '../workspace-state';
import type { CaseSelection } from './case-retrieval';

type RecordingIntent = 'transcript' | 'first' | 'starts';
const video =
  /\b(?:videos?|body ?cam(?:era)?s?|bwc|dash ?cam(?:era)?s?|footage)\b/i;
const audio = /\b(?:audio files?|calls?|911|voicemails?)\b/i;

// Only intercept a request for the recording itself. A transcript search,
// timestamp, comparison or a request to describe an event needs the model.
export function recordingIntent(question: string): RecordingIntent | undefined {
  const q = question
    .trim()
    .toLowerCase()
    .replace(/[!?.]+$/, '')
    .replace(/\s+/g, ' ');
  if (
    /\b(?:report|affidavit|according to|statement|deposition summary|document|order|screenshot|pdf|text messages?|letter|hearing notice)\b/.test(
      q
    )
  )
    return;
  if (
    q.length > 300 ||
    /\d:\d|\b(?:at|between|after|before|until|from \d+|when|why|what|during|about|excluding|except|only|first \d+|last|minutes?|seconds?|summary|summari[sz]e|compare|analy[sz]e|translate|and then|don't|not|without)\b/.test(
      q
    )
  )
    return;
  const request = q.replace(
    /^(?:(?:please|ok|okay|now|hey|just)[, ]+)*(?:(?:can|could|would) (?:you|u) (?:please )?)?/,
    ''
  );
  if (
    !/\b(?:and|then|where|said|say|says|mention|mentioning|showing|with the|of her|of him|of them)\b/.test(
      request
    ) &&
    /^(?:transcribe\b|(?:(?:give|show|get|send|pull up|export|download|print|provide|write out|i want|i need)(?: me)? )?(?:(?:a|the|its|this|full|whole|complete|entire|verbatim|timed|timestamped|video|audio|recording|interview|call|body ?cam(?:era)?) )*transcript(?:ion)?s?\b)/.test(
      request
    )
  )
    return 'transcript';
  if (
    /\b(?:how (?:many times|often)|count|number of times)\b/.test(q) &&
    /\b(?:initiat\w*|intita\w*|initi?ta\w*|start\w*|restart\w*|open\w*|str(?:ike|uck) up)\b/.test(
      q
    ) &&
    /\b(?:convos?|conversations?|dialogue|exchanges?|talking|speaking)\b/.test(
      q
    )
  )
    return 'starts';
  if (
    /\b(?:talk(?:ed|ing)?|spoke|speak(?:ing)?|sa(?:y|id) something|sa(?:y|id) anything|start(?:ed)? (?:the )?(?:convo|conversation|exchange)) first\b|\bwho (?:was (?:the )?first to (?:speak|talk)|(?:spoke|talked) (?:to \w+ )?first|started (?:the )?(?:conversation|convo|exchange))\b/.test(
      q
    )
  )
    return 'first';
  return undefined;
}

function normalize(s: string) {
  return s
    .toLowerCase()
    .replace(/\b(?:body[ -]?cam(?:era)?|bwc)\b/g, 'bodycam')
    .replace(/\bdash[ -]?cam(?:era)?\b/g, 'dashcam')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
}

export function resolveRecordings(
  question: string,
  files: LibraryFile[],
  scope: CaseSelection,
  previous?: Message
) {
  const q = normalize(question);
  const select = new Set(scope.fileIds);
  const all = files.filter(
    f =>
      f.projectId === scope.projectId &&
      (scope.wholeCase || select.has(f.id)) &&
      ['Audio', 'Video'].includes(fileKind(f.name))
  );
  const exact = all.filter(f =>
    question.toLowerCase().includes(f.name.toLowerCase())
  );
  if (exact.length) return exact;
  if (all.length === 1 && !scope.wholeCase && !video.test(q) && !audio.test(q))
    return all;
  let pool = all.filter(f =>
    video.test(q) && !audio.test(q)
      ? fileKind(f.name) === 'Video'
      : audio.test(q) && !video.test(q)
        ? fileKind(f.name) === 'Audio'
        : true
  );
  if (
    recordingIntent(question) !== 'transcript' &&
    /\b(?:officer|cop|detective)\b/i.test(q) &&
    !audio.test(q) &&
    pool.some(f => fileKind(f.name) === 'Video')
  )
    pool = pool.filter(
      f =>
        !(
          /\b(?:911|emergency call)\b/i.test(f.name) &&
          fileKind(f.name) === 'Audio'
        )
    );
  const distinctive = (s: string) =>
    s
      .split(' ')
      .filter(
        w =>
          w.length > 1 &&
          !/^(?:the|of|in|to|on|a|and|video|audio|recording|police|officer|camera|file|cam|first|talk|with)$/.test(
            w
          )
      );
  const names = pool.map(f =>
    distinctive(normalize(f.name.replace(/\.[^.]+$/, '')))
  );
  const terms = distinctive(q).filter(w =>
    names.some(words => words.includes(w))
  );
  if (terms.length)
    return pool.filter((_, i) => terms.every(t => names[i].includes(t)));
  if (/\b(?:bodycam|dashcam|interview|911|emergency|voicemail)\b/.test(q))
    return [];
  if (!/\b(?:all|both|every|videos|recordings|calls|files)\b/.test(q)) {
    const last = new Set(
      previous?.sources
        ?.filter(s => s.projectId === scope.projectId)
        .map(s => s.sourceId)
    );
    const recent = pool.filter(f => last.has(f.id));
    if (
      recent.length === 1 ||
      (recent.length &&
        !video.test(q) &&
        !audio.test(q) &&
        /\b(?:he|she|it|they|that|this)\b/.test(q))
    )
      return recent;
  }
  return pool;
}

function fileSource(file: LibraryFile, projectId: string): CaseCitation {
  return {
    sourceName: file.name,
    sourceId: file.id,
    projectId,
    sourceSha256: file.sha256,
    locator: 'File name',
    text: file.name,
    filenameMatch: true,
  };
}
export function recordingTime(seconds: number) {
  const ms = Math.round(seconds * 1000),
    s = Math.floor(ms / 1000);
  return (
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map(n => String(n).padStart(2, '0'))
      .join(':') + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
  );
}
export function transcriptData(content: DiscoveryContent, sha?: string) {
  const passages = content.passages.filter(p =>
    /\brecording (?:index|gap), track \d+/i.test(p.locator)
  );
  // A later, on-demand clip can overlap the standing index. Never silently
  // insert it as a second turn of dialogue.
  const indexed = passages.some(p => /^Audio /i.test(p.locator));
  const hints = new Map(passages.map(p => [p.locator, p]));
  const suggestions = new Map<string, string>();
  const names = counselSpeakers(
    content.projectId,
    content.id,
    sha,
    passages,
    suggestions
  );
  const rows = reviewedCues(
    indexed ? passages : content.passages,
    content.projectId,
    content.id,
    sha
  )
    .flatMap(c => {
      const passage = hints.get(c.locator);
      const slice = passage?.speechSlice;
      if (slice === null) return [];
      if (slice) {
        const label =
          /^Speaker (?:\d+|unassigned)(?: \([^)]+\))?:\s*/i.exec(c.text)?.[0] ??
          '';
        return [
          {
            ...c,
            ...slice,
            text: label + slice.text,
            originalText: slice.text,
          },
        ];
      }
      const anchors = passage?.speechAnchors?.filter(
        a =>
          a.seconds >= c.start &&
          a.seconds < c.end &&
          a.offset >= 0 &&
          a.offset < c.text.length
      );
      if (!anchors?.length) return [c];
      if (anchors[0].offset) anchors.unshift({ offset: 0, seconds: c.start });
      return anchors.map((a, i) => ({
        ...c,
        start: a.seconds,
        end: anchors[i + 1]?.seconds ?? c.end,
        text: c.text.slice(a.offset, anchors[i + 1]?.offset).trim(),
        originalText: c.text.slice(a.offset, anchors[i + 1]?.offset).trim(),
      }));
    })
    .map(c => {
      const gap =
        /recording gap, track/i.test(c.locator) ||
        /^(?:Recording gap\.|Whisper 1 could not reliably)/.test(c.text);
      const quiet =
        /^(?:The transcription service returned no intelligible speech|The decoded audio samples in this interval are all zero)/.test(
          c.text
        );
      return {
        ...c,
        gap,
        quiet,
        text: gap
          ? '[Speech unavailable]'
          : quiet
            ? '[No speech transcribed]'
            : names.has(c.locator)
              ? '[Counsel label · ' + names.get(c.locator) + '] ' + c.text
              : suggestions.has(c.locator)
                ? '[Possible voice match · ' +
                  suggestions.get(c.locator) +
                  '] ' +
                  c.text
                : c.text,
      };
    });
  const checked = content.coverageNotes
    ?.join(' ')
    .match(/provider audio (\d+) of (\d+)/);
  const partial =
    !checked ||
    Number(checked[1]) !== Number(checked[2]) ||
    rows.some(c => c.gap);
  return { rows, partial };
}

function firstWords(cue: TranscriptCue) {
  const first = cue.text.match(
    /^.{1,150}?[.!?](?=\s|$)(?:\s+.{1,60}?[.!?](?=\s|$))?/u
  )?.[0];
  return (
    first ??
    (cue.text.length <= 150
      ? cue.text
      : cue.text.slice(0, 150).replace(/\s+\S*$/, '') + '…')
  );
}

// Count exact text occurrences, never turn an occurrence into a speaker
// attribution or assume that it marks a new topic or a separate dialogue.
export function mentionRequest(question: string) {
  if (
    question.length > 260 ||
    /\d:\d|\b(?:report|affidavit|document|compare|summarize|after|minutes?|between|except|until)\b/i.test(
      question
    )
  )
    return;
  const count = /\bhow (?:often|many times)\b/i.test(question);
  if (
    !count &&
    !/\b(?:first|before (?:he|she|they|the officer) (?:did|does))\b/i.test(
      question
    )
  )
    return;
  const match =
    /\b(?:mention(?:ed)?|bring up|brought up|say|said)\s+(?:(?:the|a|an|word|phrase)\s+)*(?:["“]([^"”]{1,90})["”]|([\p{L}\d'-]+(?: [\p{L}\d'-]+){0,3}?))(?=\s+(?:first|before|on|in|during)\b|[?.!]*$)/iu.exec(
      question.trim()
    );
  const term = match?.[1] ?? match?.[2];
  if (
    !term ||
    /\b(?:it|this|that|anything|something|him|her|them|then|and|or|how|why)\b/i.test(
      term
    )
  )
    return;
  return { term, count };
}

function mentionLine(
  term: string,
  count: boolean,
  rows: TranscriptCue[],
  partial: boolean,
  base: CaseCitation,
  sources: CaseCitation[]
) {
  const tokens = normalize(term).split(' ');
  const hits: TranscriptCue[] = [];
  for (const row of rows) {
    const words = normalize(row.text).split(' ');
    for (let i = 0; i < words.length; i++)
      if (tokens.every((word, j) => word === words[i + j])) hits.push(row);
  }
  const heading = '**' + base.sourceName.replace(/[[\]*_`\\]/g, '') + '** — ';
  if (!hits.length)
    return (
      heading +
      'No exact match for “' +
      term +
      '” in the available transcript. [E:' +
      sources.push(base) +
      ']'
    );
  const first = hits[0];
  const ref = sources.push({
    ...base,
    filenameMatch: undefined,
    locator: first.locator,
    text: first.originalText.slice(0, 2000),
    unconfirmedSpeech: true,
  });
  const matches = count
    ? '“' +
      term +
      '” appears ' +
      hits.length +
      (hits.length === 1 ? ' time' : ' times') +
      ' in the ' +
      (partial ? 'available ' : '') +
      'transcript across all speakers. '
    : '';
  const sentence = first.text
    .split(/(?<=[.!?])\s+/)
    .find(s =>
      (' ' + normalize(s) + ' ').includes(' ' + normalize(term) + ' ')
    );
  return (
    heading +
    matches +
    'First ' +
    (partial ? 'available ' : '') +
    'match (' +
    recordingTime(first.start) +
    '–' +
    recordingTime(first.end) +
    ')' +
    (sentence && sentence.length <= 300
      ? ' “' + sentence + '”'
      : ' for “' + term + '”') +
    ' [E:' +
    ref +
    ']'
  );
}

export async function recordingReply(
  question: string,
  scope: CaseSelection,
  previous: Message | undefined,
  active: () => boolean
): Promise<Pick<Message, 'text' | 'sources' | 'transcriptFiles'> | undefined> {
  const intent = recordingIntent(question);
  const mention = mentionRequest(question);
  const contextQuestion =
    !intent &&
    /\b(?:before|after|when) (?:she|he|they) (?:first |initially |started |began )(?:talking|speaking|spoke|talked)\b/i.test(
      question
    ) &&
    !/\b(?:both|all|each|report|statement|affidavit|according|compare)\b/i.test(
      question
    );
  if (!intent && !contextQuestion && !mention) return;
  const bridge = window.ordinDiscovery;
  const listing = await bridge?.list(scope.projectId);
  if (!bridge || !listing?.ok || !active()) return;
  const files = resolveRecordings(question, listing.value, scope, previous);
  if (!files.length) return;
  if (contextQuestion && !mention && files.length > 1) {
    if (files.length > 5) return;
    return {
      text:
        'Which recording do you mean?\n\n' +
        files
          .map(
            (file, i) =>
              '- ' +
              file.name.replace(/[[\]*_`\\]/g, '') +
              ' [E:' +
              (i + 1) +
              ']'
          )
          .join('\n'),
      sources: files.map(f => fileSource(f, scope.projectId)),
    };
  }
  if (intent === 'transcript') {
    if (files.length > 40)
      return {
        text:
          'There are ' +
          files.length +
          ' matching recordings. Which filename or folder should I use?',
      };
    return {
      text:
        files.length > 1
          ? 'I found ' + files.length + ' matching recordings.'
          : 'Here’s the timestamped transcript.',
      sources: files.map(f => fileSource(f, scope.projectId)),
      transcriptFiles: true,
    };
  }
  if (files.length > 5)
    return {
      text:
        'Which recording do you mean? There are ' +
        files.length +
        ' possible matches.',
    };
  const sources: CaseCitation[] = [];
  const lines: string[] = [];
  let hasSpeech = false;
  for (const file of files) {
    if (!active()) return;
    const result = await bridge.read(scope.projectId, file.id);
    if (
      !result.ok ||
      result.value.projectId !== scope.projectId ||
      result.value.id !== file.id
    )
      return { text: 'I couldn’t read the recording’s transcript.' };
    const { rows, partial } = transcriptData(result.value, file.sha256);
    const words = rows.filter(c => !c.gap && !c.quiet);
    const cue = words[0];
    const labels = readWorkingTranscript(scope.projectId, file.id);
    const opening =
      cue && /^(Speaker \d+(?: \(part \d+\))?): (.+)$/u.exec(cue.text);
    if (
      files.length === 1 &&
      opening &&
      !labels[cue.key]?.speaker &&
      intent === 'first' &&
      /^\s*who (?:spoke|talked) first[?!. ]*$/i.test(question)
    ) {
      return {
        text:
          opening[1] +
          ' has the earliest transcribed speech at ' +
          recordingTime(cue.start) +
          ' — “' +
          firstWords({ ...cue, text: opening[2] }) +
          '” [E:1]',
        sources: [
          {
            ...fileSource(file, scope.projectId),
            filenameMatch: undefined,
            locator: cue.locator,
            text: cue.originalText.slice(0, 2000),
            unconfirmedSpeech: true,
          },
        ],
      };
    }
    if (
      words.some(
        c =>
          labels[c.key]?.speaker ||
          /^(?:\[?speaker \d+\]?(?: \(part \d+\))?|[\p{L} .'-]{1,36}):/iu.test(
            c.text
          )
      )
    )
      return;
    const base = fileSource(file, scope.projectId);
    if (mention) {
      lines.push(
        mentionLine(mention.term, mention.count, words, partial, base, sources)
      );
      continue;
    }
    const src = cue
      ? {
          ...base,
          filenameMatch: undefined,
          locator: cue.locator,
          text: cue.originalText.slice(0, 2000),
          unconfirmedSpeech: true as const,
        }
      : base;
    const cite = ' [E:' + sources.push(src) + ']';
    const name = '**' + file.name.replace(/[[\]*_`\\]/g, '') + '**';
    if (!cue) {
      lines.push(name + ' — No speech is available in the transcript.' + cite);
      continue;
    }
    hasSpeech = true;
    if (intent === 'starts')
      lines.push(
        name +
          ' — ' +
          (partial ? 'Available excerpt' : 'First transcribed words') +
          ' (' +
          recordingTime(cue.start) +
          ') “' +
          firstWords(cue) +
          '”' +
          cite
      );
    else
      lines.push(
        name +
          ' — ' +
          (partial ? 'Earliest available excerpt' : 'First transcribed words') +
          ' (' +
          recordingTime(cue.start) +
          '–' +
          recordingTime(cue.end) +
          ') “' +
          firstWords(cue) +
          '”' +
          cite
      );
  }
  const lead =
    contextQuestion && hasSpeech
      ? 'I can’t place the start of that exchange. The recording has no speaker labels, and the first words may belong to a different conversation.'
      : mention
        ? mention.count
          ? 'The transcript doesn’t separate the speakers, so I can’t give a count for one person.'
          : 'The speaker isn’t labeled, so I can’t establish who mentioned it first.'
        : !hasSpeech
          ? ''
          : intent === 'starts'
            ? 'I can’t give a reliable count. The transcripts don’t identify who is speaking or mark where one conversation ends and another begins.'
            : 'I can’t tell who spoke first from the transcript alone. The speakers aren’t identified.';
  return { text: [lead, ...lines].filter(Boolean).join('\n\n'), sources };
}

// Bind a short answer to the clarification it resolves. Only the immediately
// preceding choices in the same selection can supply the narrowed scope.
export function recordingChoice(
  text: string,
  messages: Message[],
  scope: CaseSelection
) {
  const prompt = messages.at(-2),
    options = messages.at(-1);
  if (
    prompt?.role !== 'user' ||
    options?.role !== 'assistant' ||
    options.model ||
    options.contextProjectId !== scope.projectId ||
    (!options.text.startsWith('Which recording do you mean?\n\n') &&
      !options.recordingSuggestion) ||
    !options.sources?.every(
      s => s.filenameMatch && s.projectId === scope.projectId
    )
  )
    return;
  const term = normalize(text)
    .replace(/^(?:the |i meant |i mean )+/, '')
    .replace(/ (?:please|one)$/, '');
  if (!term) return;
  const ordinal = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(term);
  const matches =
    options.recordingSuggestion &&
    options.sources.length === 1 &&
    /^(?:use this recording|yes|use it)$/.test(term)
      ? options.sources
      : ordinal >= 0
        ? [options.sources[ordinal]]
        : options.sources.filter(f =>
            (' ' + normalize(f.sourceName) + ' ').includes(' ' + term + ' ')
          );
  const source = matches[0];
  if (
    matches.length !== 1 ||
    !source ||
    (!scope.wholeCase && !scope.fileIds.includes(source.sourceId))
  )
    return;
  return {
    question: prompt.text,
    source,
    suggestion: options.recordingSuggestion,
    scope: { projectId: scope.projectId, fileIds: [source.sourceId] },
  };
}
