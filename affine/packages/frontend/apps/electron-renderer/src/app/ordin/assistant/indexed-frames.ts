import type { DiscoveryPassage } from '@affine/electron/ordin-discovery';
import { recordingKind } from '@affine/electron/ordin-recordings';

import { clockSeconds } from '../recording-range';
import type { CaseCitation, LibraryFile, Message } from '../workspace-state';
import { requestedCount } from './answer-completeness';
import {
  type CaseSelection,
  citationOrigin,
  locatorInterval,
  originalIsCurrent,
} from './case-retrieval';
import { claimParts } from './evidence-check';
import { spokenOrWritten } from './evidence-locators';
import { nameProblem } from './indexed-document';
import { mediaPermissions } from './media-permissions';
import { recordingTime, resolveRecordings } from './recording-chat';

const safe = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/[[\]\\*_]/g, '\\$&');
const token = /[\p{L}\p{N}]+/gu;
const clock =
  /(?<![\d:])(?:(?:\d+:)?\d{1,3}:[0-5]\d(?:\.\d+)?|\d+(?:\.\d+)?(?=\s*(?:seconds?|secs?)\b))(?![\d:])/gi;

export function frameRequest(question: string) {
  const q = question.toLowerCase();
  const allowed = mediaPermissions(q);
  if (
    allowed.recheck ||
    (allowed.player &&
      !(
        allowed.savedOnly && /^(?:please )?(?:show|display)\b/.test(q.trim())
      )) ||
    !/\b(?:visual(?:ly)?|visible|see|shown|frames?|stills?|on[- ]screen)\b/.test(
      q
    )
  )
    return;
  const points = [...q.matchAll(clock)].map(m => ({
    seconds: clockSeconds(m[0]),
    offset: m.index,
  }));
  const count = requestedCount(
    q.replace(/\belapsed times?\b/g, 'timestamps'),
    '(?:(?:timed |timestamped )?(?:visual )?(?:timestamps?|times?|frames?|observations?|details?|scenes?))'
  );
  const framesOnly =
    /\b(?:only|solely|just)\s+(?:(?:existing|saved|the|indexed|sampled|visible|visual|video)\s+)*(?:frames?|stills?|pictures?|visuals?)\b|\b(?:frames?|visuals?) only\b/.test(
      q
    );
  const compare =
    count > 0 && /\b(?:each|both|every|per (?:video|recording|file))\b/.test(q);
  if (
    !framesOnly &&
    !compare &&
    !(
      points.length &&
      (allowed.savedOnly || points.length > 1 || /\bexact(?:ly)?\b/.test(q))
    )
  )
    return;
  if (
    !framesOnly &&
    !compare &&
    /\b(?:between|around|near|earlier|later|before|after|through|until)\b|\d\s*[-–—]\s*\d+:/.test(
      q
    )
  )
    return;
  return {
    points,
    count,
    compare,
    framesOnly,
    heard:
      !framesOnly &&
      /\b(?:what (?:is|was) (?:heard|said)|heard|audio|soundtrack|transcript|speech)\b/.test(
        q
      ) &&
      !/\b(?:no|without|exclude|do not infer|ignore)\b[^.!?]{0,48}\b(?:speech|audio|transcript|sound)\b/.test(
        q
      ),
    omitGraphic:
      /\b(?:avoid|omit|exclude|skip|no|without|non[- ])\s*(?:any )?graphic\b/.test(
        q
      ),
  };
}

type Plan = NonNullable<ReturnType<typeof frameRequest>>;

// Bind a time to the video named in its clause (including an unambiguous
// short name). A shared time without a qualifier applies to each video.
function pointsByVideo(question: string, plan: Plan, files: LibraryFile[]) {
  const result = new Map(files.map(file => [file, new Set<number>()]));
  if (!plan.points.length) return result;
  const owners = new Map<string, LibraryFile | null>();
  for (const file of files) {
    const stem = file.name.toLowerCase().replace(/\.[^.]+$/, '');
    for (const word of new Set(stem.match(token))) {
      owners.set(word, owners.has(word) ? null : file);
    }
  }
  const namedIn = (part: string) =>
    (part.match(token) ?? []).flatMap(word => owners.get(word) ?? []);
  const text = question.toLowerCase();
  for (const { seconds, offset } of plan.points) {
    const clause =
      text
        .slice(0, offset)
        .split(/[;!?\n]|\.\s/)
        .at(-1) ?? '';
    // “A at 0:12 and B at 0:35” names only B for the second instant.
    // “A and B at 0:12” still names both.
    const local = namedIn(clause.split(clock).at(-1) ?? '');
    const named = local.length ? local : namedIn(clause);
    for (const file of named.length ? named : files)
      result.get(file)?.add(Math.round(seconds * 1000));
  }
  return result;
}

function observation(p: DiscoveryPassage, plan: Plan) {
  const text = spokenOrWritten(p.text).replace(
    /^(?:Sampled frame, )?Gemini machine (?:observation|transcript) \(verify against original\):\s*/i,
    ''
  );
  const parts = claimParts(text.replace(/\s+/g, ' ')).filter(
    part =>
      !plan.omitGraphic ||
      !/\b(?:body(?![- ]?cam)|bodies|blood\w*|wound\w*|injur\w*|deceas\w*|corpse\w*|dead|death|remains|kill\w*|strang\w*|graphic|murder\w*)\b/i.test(
        part
      )
  );
  return parts.join(' ').trim();
}

// Build the final rows from the index, rather than trying to count timestamps
// in model prose. A row cannot survive without its own file, image and text.
// Read one recording at a time and retain only selected observations.
export async function frameReply(
  question: string,
  plan: Plan,
  files: LibraryFile[],
  scope: CaseSelection,
  previous: Message | undefined,
  active: () => boolean
): Promise<Pick<Message, 'text' | 'sources'> | undefined> {
  const api = window.ordinDiscovery;
  if (!api) return { text: 'The saved video index is unavailable.' };
  const candidates = files.filter(
    f =>
      f.projectId === scope.projectId &&
      (scope.wholeCase || scope.fileIds.includes(f.id)) &&
      recordingKind(f.name) === 'video'
  );
  const matched = resolveRecordings(question, candidates, scope, previous);
  const videos = matched.length
    ? matched
    : candidates.length === 1
      ? candidates
      : [];
  if (
    !videos.length ||
    (videos.length > 1 &&
      !plan.compare &&
      !/\b(?:both|each|all|every)\b/i.test(question))
  ) {
    return nameProblem(
      {
        error: candidates.length
          ? 'Which video do you mean?'
          : 'There are no videos in this selection.',
        choices: candidates,
      },
      scope.projectId
    );
  }
  const sources: CaseCitation[] = [];
  const lines = [
    'Based on sampled frames. The index does not establish what happened between frames.',
  ];
  const points = pointsByVideo(question, plan, videos);
  let gaps = false;
  for (const [file, chosen] of points) {
    if (!active()) return;
    lines.push('', '**' + safe(file.name) + '**');
    const { projectId } = scope;
    const { id, sha256 } = file;
    const verified =
      sha256 &&
      (await originalIsCurrent(
        api.verifyForQuery ?? api.verifyOriginal,
        projectId,
        id
      ));
    if (!active()) return;
    const result = verified && (await api.read(projectId, id));
    if (!active()) return;
    if (
      !result ||
      !result.ok ||
      result.value.projectId !== projectId ||
      result.value.id !== id ||
      result.value.sha256 !== sha256
    ) {
      lines.push('I couldn’t verify the original for this video.');
      continue;
    }
    const want = Math.max(plan.count, chosen.size, 1);
    const frames = new Map<number, DiscoveryPassage>();
    let speech: DiscoveryPassage | undefined;
    for (const p of result.value.passages) {
      if (
        !/recording index, track \d+/i.test(p.locator) ||
        !p.text.trim() ||
        (p.reading?.originalSha256 && p.reading.originalSha256 !== sha256)
      )
        continue;
      const state = citationOrigin(p, file).readingState;
      if (state === 'conflict' || state === 'uncertain') continue;
      const at = locatorInterval(p.locator);
      if (!at) continue;
      if (/^Frame at /i.test(p.locator)) {
        const ms = Math.round(at.start * 1000);
        if (!frames.has(ms) && observation(p, plan)) frames.set(ms, p);
      } else if (
        plan.heard &&
        !speech &&
        /^Audio /i.test(p.locator) &&
        observation(p, plan) &&
        !/no intelligible speech|all zero|no speech/i.test(p.text)
      )
        speech = p;
    }
    const cite = (p: DiscoveryPassage) => {
      sources.push({
        ...citationOrigin(p, file),
        sourceId: id,
        projectId,
        sourceName: file.name,
        sourceSha256: sha256,
        locator: p.locator,
        text: p.text.slice(0, 2000),
        ...(/^Audio /i.test(p.locator)
          ? { unconfirmedSpeech: true as const }
          : {}),
      });
      return ' [E:' + sources.length + ']';
    };
    const captions = new Set([...chosen].map(t => frames.get(t)?.text));
    const available = [...frames.keys()].sort((a, b) => a - b);
    // Prefer distinct descriptions at separated points over duplicate frames.
    for (const ms of available) {
      if (chosen.size >= want) break;
      const p = frames.get(ms);
      if (!p || captions.has(p.text)) continue;
      captions.add(p.text);
      chosen.add(ms);
    }
    for (const ms of [...chosen].sort((a, b) => a - b)) {
      const p = frames.get(ms);
      if (!p) gaps = true;
      lines.push(
        '- ' +
          recordingTime(ms / 1000) +
          ' — ' +
          (p
            ? safe(observation(p, plan)) + cite(p)
            : 'No usable indexed description at this exact time.')
      );
    }
    if (chosen.size < want) {
      gaps = true;
      lines.push(
        'Missing ' +
          (want - chosen.size) +
          ' distinct frame observation' +
          (want - chosen.size === 1 ? '' : 's') +
          '.'
      );
    }
    if (plan.heard) {
      const at = speech && locatorInterval(speech.locator);
      lines.push(
        '',
        speech && at
          ? '**Heard** · ' +
              recordingTime(at.start) +
              '–' +
              recordingTime(at.end) +
              ' — ' +
              safe(observation(speech, plan)) +
              cite(speech)
          : '**Heard** · No usable transcript excerpt for this video.'
      );
    }
  }
  if (gaps)
    lines.push(
      '',
      'Would you like to recheck the missing frames against the original video?'
    );
  return { text: lines.join('\n'), sources };
}
