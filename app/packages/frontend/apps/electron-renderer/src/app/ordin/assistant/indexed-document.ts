import type { DiscoveryBridge } from '@affine/electron/ordin-discovery';
import { recordingKind } from '@affine/electron/ordin-recordings';
import type {
  IndexedDocumentRequest,
  WorkBridge,
} from '@affine/electron/ordin-work';

import { clockSeconds } from '../recording-range';
import type { CaseCitation, LibraryFile, Message } from '../workspace-state';
import type { CaseSelection } from './case-retrieval';
import { recordingTime, resolveRecordings } from './recording-chat';
import { workProductRef } from './work-tools';

export const strictSource =
  /\b(?:based (?:solely|only|exclusively) on|using only|use only|solely from|only (?:use|from|in|the)|exclusively from|restricted to|limit(?:ed)? to)\b/i;
const extension = /\.[a-z0-9]{2,10}(?![\p{L}\p{N}_-])/giu;
const sourceExtension =
  /^(?:pdf|docx?|xlsx?|pptx?|txt|md|csv|tsv|png|bmp|jpe?g|webp|heic|tiff?|gif|rtf|odt|html?|json|eml|zip)$/i;
const lower = (s: string) => s.normalize('NFC').toLowerCase();
type Named = { id: string; name: string; sha256?: string };
type Problem<T> = { error: string; choices?: T[]; suggest?: boolean };
type Duration = { seconds: number; kind?: string };
type Names<T> = {
  matches: T[];
  problem?: Problem<T>;
  durations?: Map<string, Duration>;
};

const durationPrefix =
  /^(?:the\s+)?(\d{1,6}(?:\.\d{1,3})?)[\s‐‑–-]*(s(?:ec(?:ond)?)?|m(?:in(?:ute)?)?|h(?:ou)?r?)s?(?:[- ]long)?(?:\s+(audio|video))?(?:\s+(?:file|recording|clip))?$/i;
const separator =
  /(?<!\S)(?:and|or|from|in|for|of|only|on|use|using|named|called|to|play|replay)\s+|[,;:\n([]/;

export function recordingDescription(prefix: string): Duration | undefined {
  const match = durationPrefix.exec(prefix.trim());
  if (!match) return;
  const unit = match[2][0].toLowerCase();
  return {
    seconds: Number(match[1]) * (unit === 'm' ? 60 : unit === 'h' ? 3600 : 1),
    kind: match[3]?.toLowerCase(),
  };
}

export async function durationProblem(
  file: LibraryFile,
  expected: Duration,
  quick: boolean
) {
  const kind = recordingKind(file.name);
  if (!kind || (expected.kind && expected.kind !== kind))
    return (
      'The file type does not match the description of “' + file.name + '”.'
    );
  // Quick chat's recording notes start with the duration of the original.
  // For case files, probe the verified original, never digits in its name.
  let duration: number | undefined;
  if (quick) {
    const clock = /^Duration (\d+:\d\d:\d\d(?:\.\d+)?)/.exec(
      file.note ?? ''
    )?.[1];
    if (clock) duration = clockSeconds(clock);
  } else if (file.projectId) {
    const plan = await window.ordinRecordings
      ?.playback?.(file.projectId, file.id)
      .catch(() => undefined);
    if (plan?.ok) duration = plan.value.duration;
  }
  if (!duration || !Number.isFinite(duration))
    return (
      'I couldn’t verify the duration of “' +
      file.name +
      '”. Check the original or specify just the filename.'
    );
  if (expected.seconds <= 0 || Math.abs(duration - expected.seconds) >= 0.5)
    return (
      '“' +
      file.name +
      '” runs ' +
      recordingTime(duration) +
      '. That differs from the requested duration of ' +
      recordingTime(expected.seconds) +
      '.'
    );
  return;
}

// Bounded edit distance with adjacent-key transpositions. Do not use a
// spelling suggestion to substitute a different numbered exhibit.
function similar(a: string, b: string) {
  const limit = a.length >= 12 ? 2 : 1;
  if (
    a.length < 4 ||
    Math.abs(a.length - b.length) > limit ||
    a.length > 255 ||
    a.replace(/\D/g, '') !== b.replace(/\D/g, '')
  )
    return Infinity;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  let prior = row;
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(
        Math.min(
          row[j] + 1,
          next[j - 1] + 1,
          row[j - 1] + Number(a[i - 1] !== b[j - 1]),
          i > 1 && j > 1 && a[i - 2] === b[j - 1] && a[i - 1] === b[j - 2]
            ? prior[j - 2] + 1
            : Infinity
        )
      );
    }
    prior = row;
    row = next;
  }
  return row[b.length] <= limit ? row[b.length] : Infinity;
}

export function resolveNames<T extends Named>(
  question: string,
  files: T[]
): Names<T> {
  const text = lower(question);
  const byExtension = new Map<string, T[]>();
  for (const file of files) {
    const ext = lower(file.name).split('.').at(-1) ?? '';
    if (!byExtension.has(ext)) byExtension.set(ext, []);
    byExtension.get(ext)?.push(file);
  }
  const selected = new Map<string, T>();
  const durations = new Map<string, Duration>();
  const restricted = strictSource.test(text);
  let end = 0;
  for (const match of text.matchAll(extension)) {
    const suffix = match[0],
      ext = suffix.slice(1);
    // A name may itself contain a familiar suffix (call.wav.mp4). Keep
    // the entire stem for the final extension, including punctuation.
    if (/^\.[a-z0-9]{2,10}\b/.test(text.slice(match.index + suffix.length)))
      continue;
    if (
      !sourceExtension.test(ext) &&
      !recordingKind('f' + suffix) &&
      !byExtension.has(ext) &&
      !(restricted && /[a-z]/.test(ext))
    )
      continue;
    if (match.index === 0 || /[\s"“(]/.test(text[match.index - 1])) continue;
    const before = text.slice(end, match.index);
    end = match.index + suffix.length;
    const candidates = byExtension.get(ext) ?? [];
    const quoted =
      /(?:^|[\s,(])["“]([^"“”]+)$/.exec(before)?.[1] ??
      /(?:^|[\s,(])['‘]([^'‘’]+)$/.exec(before)?.[1];
    const stem = quoted ?? before.split(separator).at(-1)?.trim() ?? '';
    const exact = candidates.filter(file => {
      const name = lower(file.name).slice(0, -suffix.length);
      if (quoted) return name === quoted;
      // A shorter suffix is not an exact name when the supplied filename
      // has an extra word (e.g. "Missing interview.mp4" vs "interview.mp4").
      if (
        before.endsWith(name) &&
        stem.endsWith(' ' + name) &&
        /(?:^|\s)(?:of|from|only|in|using|and|on|play|replay|use|for)\s+$/i.test(
          before.slice(0, -stem.length)
        ) &&
        !recordingDescription(stem.slice(0, -name.length)) &&
        !/^(?:(?:the|both|each|file|video|recording|audio|document)\s+)+$/i.test(
          stem.slice(0, -name.length)
        )
      )
        return false;
      return (
        before.endsWith(name) &&
        (before.length === name.length ||
          /[\s,;(“"'‘[]/.test(before[before.length - name.length - 1]))
      );
    });
    const longest = exact.reduce((n, f) => Math.max(n, f.name.length), 0);
    let choices = exact.filter(f => f.name.length === longest);
    if (!choices.length) {
      let best = Infinity;
      for (const file of candidates) {
        const distance = similar(
          stem,
          lower(file.name).slice(0, -suffix.length)
        );
        if (!Number.isFinite(distance) || distance > best) continue;
        if (distance < best) choices = [];
        best = distance;
        choices.push(file);
      }
      const allow =
        /\b(?:nearest|closest|typo|best match|correct (?:my|the) spelling)\b/i.test(
          question
        );
      if (
        !choices.length ||
        !allow ||
        /\b(?:exact(?:ly)?|do not guess|don.t guess)\b/i.test(question)
      )
        return {
          matches: [],
          problem: {
            error:
              'I couldn’t match “' +
              stem +
              suffix +
              '” to an exact filename in this selection.',
            choices,
            suggest:
              best === 1 &&
              choices.length === 1 &&
              [...text.matchAll(extension)].length === 1 &&
              !/\b(?:exact(?:ly)?|do not guess|don.t guess)\b/i.test(question),
          },
        };
    }
    if (choices.length !== 1)
      return {
        matches: [],
        problem: {
          error: 'Several files share that name. Which one should I use?',
          choices,
        },
      };
    const file = choices[0];
    const nameLength =
      quoted?.length ?? lower(file.name).length - suffix.length;
    const prefix = before
      .slice(0, -nameLength)
      .replace(/["“'‘]$/, '')
      .trimEnd();
    const description = recordingDescription(
      prefix.split(separator).at(-1) ?? ''
    );
    if (description) {
      const prior = durations.get(file.id);
      if (
        prior &&
        (prior.seconds !== description.seconds ||
          (prior.kind && description.kind && prior.kind !== description.kind))
      )
        return {
          matches: [],
          problem: {
            error:
              'The descriptions of “' +
              file.name +
              '” disagree. Confirm the recording to use.',
          },
        };
      durations.set(file.id, {
        ...description,
        kind: description.kind ?? prior?.kind,
      });
    }
    selected.set(file.id, file);
  }
  return {
    matches: [...selected.values()],
    ...(durations.size ? { durations } : {}),
  };
}

export function documentIntent(question: string, previous?: Message) {
  const q = question
    .replace(/\s+/g, ' ')
    .replace(/(\S)\.(?:pdf|docx?)\b/gi, '$1')
    .trim();
  const inventory =
    /\b(?:file inventory|inventory of (?:all |the |case )*files|file list|list of (?:all |the |case )*files|(?:all|each|every) (?:\d+ )?(?:case )?files?\b.*\bfile ?type)\b/i.test(
      q
    );
  const speech =
    /\b(?:transcript(?:ion)?s?|transcribe|indexed speech|speech segments?|every (?:spoken )?(?:word|utterance))\b/i.test(
      q
    ) ||
    ((previous?.transcriptFiles ||
      previous?.transcriptSelection ||
      previous?.workProducts?.some(w => /transcript/i.test(w.title))) &&
      /\b(?:it|them|that|both|these|those)\b/i.test(q));
  const deliver =
    /\b(?:pdf|docx?|word document|word file|downloadable|export|download|print|as word|in word)\b/i.test(
      q
    );
  if (!deliver || (!inventory && !speech)) return;
  if (
    !/\b(?:give|create|provide|produce|make|write|export|download(?:able)?|send|save|print|docx|i need|i want|(?:as|in|into|to) (?:a )?(?:pdf|word))\b/i.test(
      q
    ) &&
    !/^(?:pdf|transcript|word)\b/i.test(q)
  )
    return;
  if (
    /\b(?:summari[zs]e|summary of|analy[zs]e|compare|review the transcript|cross.examination|memo|translate|redact)\b/i.test(
      q
    ) &&
    !/\b(?:full|complete|verbatim|entire|every|all \d+)\b/i.test(q)
  )
    return;
  const kind: IndexedDocumentRequest['kind'] =
    /\b(?:docx|word (?:file|doc(?:ument)?)|as word|in word)\b/i.test(q)
      ? 'docx'
      : /\bpdf\b/i.test(q)
        ? 'pdf'
        : 'docx';
  const content: IndexedDocumentRequest['content'] = inventory
    ? 'inventory'
    : 'transcript';
  const title =
    /\b(?:titled|entitled)\s+["“]?([^.,;\n"”]{1,140}?)(?=["”,.;]| (?:from|with|containing|using|based on) |$)/i
      .exec(q)?.[1]
      ?.trim() || (inventory ? 'File inventory' : 'Indexed transcript');
  return { kind, title, content };
}

const safe = (s: string) =>
  s.replace(/[\r\n]/g, ' ').replace(/([\\|*_[\]<>\x60])/g, '\\$1');
export function nameProblem<T extends Named>(
  problem: Problem<T>,
  projectId?: string
) {
  const choices = problem.choices?.slice(0, 5) ?? [];
  if (!choices.length) return { text: problem.error };
  const options = choices.map(
    (f, i) => '- ' + safe(f.name) + (projectId ? ' [E:' + (i + 1) + ']' : '')
  );
  const sources = projectId
    ? choices.map(f => ({
        projectId,
        sourceId: f.id,
        sourceName: f.name,
        sourceSha256: f.sha256,
        locator: 'File name',
        text: f.name,
        filenameMatch: true as const,
      }))
    : undefined;
  const suggestion =
    projectId &&
    problem.suggest &&
    choices.length === 1 &&
    recordingKind(choices[0].name);
  return {
    ...(suggestion ? { recordingSuggestion: true as const } : {}),
    text:
      (suggestion
        ? 'Did you mean this recording?'
        : choices.every(f => recordingKind(f.name))
          ? 'Which recording do you mean?'
          : problem.error) +
      '\n\n' +
      options.join('\n'),
    sources,
    contextProjectId: projectId,
  };
}

async function sceneMatch(
  q: string,
  files: LibraryFile[],
  api: DiscoveryBridge,
  active: () => boolean
) {
  const time =
    /\b(?:around|at|near|about|roughly)\s+(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)\b/i.exec(
      q
    );
  const target = time
    ? Number(time[1] ?? 0) * 3600 + Number(time[2]) * 60 + Number(time[3])
    : undefined;
  if (
    !/\b(?:scene|showing|shows|displays?|headed|words|screen|frame|footage)\b/i.test(
      q
    ) &&
    !time
  )
    return;
  const phrase =
    /\b(?:headed|titled|reading|that reads|that says|shows?|showing|displaying|with the words)\s+["“]?(.+?)(?=["”.,?!;]|\s+(?:at|around|near|about|roughly)\s+\d+:|$)/i.exec(
      q
    )?.[1];
  if (!phrase) return;
  const words = lower(
    phrase.replace(/^.*\b(?:headed|titled|that reads|that says)\s+["“]?/i, '')
  )
    .match(/[\p{L}\p{N}]+/gu)
    ?.filter(
      w =>
        ![
          'the',
          'a',
          'an',
          'document',
          'screen',
          'with',
          'that',
          'video',
        ].includes(w)
    );
  if (!words?.length) return;
  const hits = new Map<LibraryFile, number>();
  for (const f of files) {
    if (!active() || !f.projectId || recordingKind(f.name) !== 'video')
      continue;
    const read = await api.read(f.projectId, f.id);
    if (
      !read.ok ||
      read.value.id !== f.id ||
      read.value.projectId !== f.projectId ||
      (f.sha256 && read.value.sha256 !== f.sha256)
    )
      return new Map<LibraryFile, number>();
    for (const p of read.value.passages) {
      const clock = /^Frame at (\d+):(\d+):([\d.]+)/i.exec(p.locator);
      if (!clock) continue;
      const seconds =
        Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
      if (target !== undefined && Math.abs(seconds - target) > 8) continue;
      const text = lower(p.text).replace(/[^\p{L}\p{N}]+/gu, ' ');
      if (
        text.includes(words.join(' ')) &&
        (!hits.has(f) ||
          (target !== undefined &&
            Math.abs(seconds - target) <
              Math.abs((hits.get(f) ?? Infinity) - target)))
      )
        hits.set(f, seconds);
    }
  }
  return hits;
}

export function scopedFiles<T extends Named & { projectId: string }>(
  files: T[],
  scope: CaseSelection
) {
  const allowed = new Set(scope.fileIds);
  return files.filter(
    f =>
      f.projectId === scope.projectId && (scope.wholeCase || allowed.has(f.id))
  );
}

export async function exportDocument(input: {
  question: string;
  intent: NonNullable<ReturnType<typeof documentIntent>>;
  files: LibraryFile[];
  projectId: string;
  previous?: Message;
  named?: boolean;
  selected?: boolean;
  quick?: boolean;
  api?: DiscoveryBridge;
  work: WorkBridge;
  active: () => boolean;
}): Promise<
  Pick<
    Message,
    | 'text'
    | 'workProducts'
    | 'sources'
    | 'contextProjectId'
    | 'transcriptSelection'
  >
> {
  const {
    question: q,
    intent,
    previous,
    quick,
    projectId,
    work,
    active,
  } = input;
  const caseId = quick ? undefined : projectId;
  let files = input.files;
  let scene: number | undefined;
  const filters = q.replace(
    /\b(?:do not|don't|don’t|never)\s+(?:omit|exclude|leave out)\b/gi,
    ''
  );
  if (
    /\b(?:except|exclude|excluding|redact(?:ions?|ed|ing)?|anonymi[sz]\w*|omit(?:ting)?|leave out)\b/i.test(
      filters
    )
  )
    return {
      text: 'This export includes the original text of every selected item. I haven’t created a filtered copy.',
    };
  if (intent.content === 'transcript') {
    const recordings = files.filter(f => recordingKind(f.name));
    if (input.named && recordings.length !== files.length)
      return {
        text: 'One of those files is not a recording. Which recordings should I transcribe?',
      };
    files = recordings;
    if (!input.named && recordings.length) {
      const hits =
        !quick && input.api
          ? await sceneMatch(q, recordings, input.api, active)
          : undefined;
      if (hits) {
        if (hits.size !== 1)
          return nameProblem(
            {
              error: 'I couldn’t identify just one video from the scene.',
              choices: hits.size
                ? [...hits.keys()]
                : recordings.filter(f => recordingKind(f.name) === 'video'),
            },
            caseId
          );
        files = [...hits.keys()];
        scene = hits.get(files[0]);
      } else {
        const last =
          previous?.contextProjectId === caseId
            ? previous?.transcriptSelection
            : undefined;
        const ids =
          last ??
          previous?.sources
            ?.filter(s => s.projectId === projectId)
            .map(s => ({ id: s.sourceId, sha256: s.sourceSha256 })) ??
          [];
        const available = new Map(recordings.map(f => [f.id, f]));
        const recent = [
          ...new Set(
            ids.flatMap(({ id, sha256 }) => {
              const f = available.get(id);
              return f && (!sha256 || sha256 === f.sha256) ? [f] : [];
            })
          ),
        ];
        const both = /\bboth\b/i.test(q);
        const all =
          /\b(?:all|each|every)\s+(?:(?:of )?the |my |selected |case |\d+ )*(?:videos?|audio files?|recordings?|transcript(?:ion)?s?|files?)\b/i.test(
            q
          );
        const video = /\b(?:videos?|footage)\b/i.test(q);
        const audio = /\b(?:audio(?: files?)?|calls?|voicemails?)\b/i.test(q);
        const pool = recordings.filter(
          f =>
            video === audio ||
            recordingKind(f.name) === (video ? 'video' : 'audio')
        );
        const matches = resolveRecordings(q, pool, {
          projectId,
          wholeCase: true,
          fileIds: [],
        });
        const relevant =
          all || (input.selected && /\bselected\b/i.test(q)) ? pool : matches;
        if (!relevant.length)
          return nameProblem(
            {
              error: 'No recording matched that description in this selection.',
              choices: pool,
            },
            caseId
          );
        const followUp =
          !all &&
          !input.selected &&
          !video &&
          !audio &&
          relevant.length === pool.length;
        if (followUp && last && last.length !== recent.length)
          return {
            text: 'The previous recording selection changed. Which recordings should I use now?',
          };
        const relevantSet = new Set(relevant);
        const reuse =
          !all &&
          !input.selected &&
          recent.length > 0 &&
          recent.every(f => relevantSet.has(f)) &&
          (!both || recent.length === 2);
        files = reuse ? recent : relevant;
        if (
          (both && files.length !== 2) ||
          (!all &&
            !both &&
            files.length > 1 &&
            !(reuse && last) &&
            !input.selected &&
            !/\b(?:transcripts|transcriptions|selected|the two|both videos)\b/i.test(
              q
            ))
        )
          return nameProblem(
            { error: 'Which recording do you mean?', choices: files },
            caseId
          );
      }
    }
    if (
      /\b(?:only (?:the )?(?:first|last)|between \d+|from \d+:\d+|excerpts? (?:only|from)|just (?:the )?(?:part|section))\b/i.test(
        q
      )
    )
      return {
        text: 'This export includes all indexed speech. Which full recording should I use?',
      };
  } else {
    files = [...files].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true })
    );
  }
  if (!files.length)
    return {
      text:
        intent.content === 'inventory'
          ? 'There are no files in this selection.'
          : 'No matching recording was found in this selection.',
    };
  if (!active()) return { text: '' };
  const result = await work.indexedDocument({
    ...intent,
    projectId,
    ...(quick ? { quick: true as const } : {}),
    files: files.map(({ id, name, sha256 }) => ({ id, name, sha256 })),
  });
  if (!result.ok) return { text: result.error };
  if (!active()) {
    await work.remove(projectId, result.value.work.id);
    return { text: '' };
  }
  const summary = result.value.files;
  const gaps = summary.some(f => f.gaps.length);
  const sources: CaseCitation[] =
    !quick && intent.content === 'transcript'
      ? files.slice(0, 40).map(f => ({
          projectId,
          sourceId: f.id,
          sourceName: f.name,
          sourceSha256: f.sha256,
          locator: 'File name',
          text: f.name,
          filenameMatch: true,
        }))
      : [];
  const lines = summary.slice(0, 40).map((entry, i) => {
    const f = files[i];
    return (
      '- ' +
      safe(f.name) +
      (scene === undefined
        ? entry.firstRange
          ? ' · first speech ' + entry.firstRange
          : ''
        : ' · scene at ' + recordingTime(scene)) +
      ' · ' +
      entry.segments +
      ' speech segment' +
      (entry.segments === 1 ? '' : 's') +
      (sources[i] ? ' [E:' + (i + 1) + ']' : '') +
      (entry.gaps.length
        ? ' — ' +
          entry.gaps.slice(0, 3).map(safe).join(', ') +
          (entry.gaps.length > 3
            ? ' and ' + (entry.gaps.length - 3) + ' more'
            : '')
        : '')
    );
  });
  return {
    contextProjectId: caseId,
    transcriptSelection:
      intent.content === 'transcript'
        ? files.map(({ id, sha256 }) => ({ id, sha256 }))
        : undefined,
    sources,
    text:
      intent.content === 'inventory'
        ? files.length + ' files in the inventory.'
        : [
            gaps
              ? 'The export contains excerpts. Breaks are marked in the document.'
              : '',
            lines.join('\n'),
            files.length > 40
              ? 'The document covers ' + files.length + ' recordings.'
              : '',
            gaps
              ? 'Retry the affected recordings in Files, then export again.'
              : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
    workProducts: [workProductRef(result.value.work)],
  };
}
