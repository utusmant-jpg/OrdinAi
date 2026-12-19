import type { DiscoveryPassage } from '@affine/electron/ordin-discovery';

export type TranscriptCue = {
  key: string;
  locator: string;
  start: number;
  end: number;
  text: string;
  originalText: string;
  track?: number;
  suggestedVoice?: string;
};
// A link refers to one counsel-reviewed passage, never a voiceprint or a
// speaker number from another file. Its revision pins the decision to the
// exact review the lawyer saw. The destination label is resolved on read.
export type SpeakerLink = {
  fileId: string;
  key: string;
  reviewedAt: number;
  confirmedAt: number;
};
export type SpeakerChange = {
  speaker?: string;
  link?: SpeakerLink;
  changedAt: number;
};
export type WorkingTranscriptCue = {
  labelTrackSpeaker?: true;
  originalSha256?: string;
  speakerLink?: SpeakerLink;
  speakerHistory?: SpeakerChange[];
  originalText: string;
  reviewedText: string;
  speaker?: string;
  translation?: string;
  review?: {
    reviewer: string;
    reviewedText: string;
    reviewedAt: number;
    simulated: true;
  };
  updatedAt: number;
};

function clocks(locator: string) {
  return [
    ...locator.matchAll(
      /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/g
    ),
  ].map(
    match =>
      Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  );
}
function transcriptText(text: string) {
  return text
    .replace(
      /^\s*(?:Local\s+)?Machine transcript \(verify against original\):\s*/i,
      ''
    )
    .trim();
}
export function transcriptCues(passages: DiscoveryPassage[]) {
  const cues: TranscriptCue[] = [];
  for (const passage of passages) {
    if (!/^\s*Audio\b/i.test(passage.locator)) continue;
    const times = clocks(passage.locator);
    if (!times.length) continue;
    const text = transcriptText(passage.text);
    if (!text) continue;
    const track = /recording (?:index|gap), track (\d+)/i.exec(
      passage.locator
    )?.[1];
    cues.push({
      key: passage.locator,
      locator: passage.locator,
      start: times[0],
      // Short responses can be under 200 ms. Never extend the saved
      // interval into the next speaker's turn for display or citation.
      end: times.length > 1 ? Math.max(times[0], times[1]) : times[0] + 5,
      text,
      originalText: passage.originalSpeaker
        ? passage.text.replace(
            /^(Machine transcript \(verify against original\): )Speaker \d+(?: \([^)]+\))?: /,
            (_, prefix) => prefix + passage.originalSpeaker + ': '
          )
        : passage.text,
      suggestedVoice: passage.suggestedVoice,
      ...(track === undefined ? {} : { track: Number(track) }),
    });
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

// A name previously assigned to a provider group must never migrate to
// additional turns when a local estimate splits or reorders speakers.
export function reviewedCues(
  passages: DiscoveryPassage[],
  project: string,
  file: string,
  sha: string | undefined,
  working?: Record<string, WorkingTranscriptCue>
) {
  const cues = transcriptCues(passages);
  if (!sha || !passages.some(p => p.originalSpeaker)) return cues;
  const edits = working ?? readWorkingTranscript(project, file);
  let pinned = cues.some(c => {
    const old = edits[c.key];
    return (
      old?.labelTrackSpeaker &&
      old.originalSha256 === sha &&
      old.originalText === c.originalText
    );
  });
  try {
    const saved = JSON.parse(
      localStorage.getItem('ordin-voice-groups/' + project + '/' + file) ||
        'null'
    );
    if (saved?.sha === sha && saved.history?.length && saved.estimated !== true)
      pinned = true;
  } catch {
    // Local decisions are optional when storage is unavailable.
  }
  if (pinned) for (const c of cues) c.text = transcriptText(c.originalText);
  return cues;
}

function storedLink(value?: SpeakerLink) {
  if (
    !value ||
    typeof value.fileId !== 'string' ||
    !value.fileId ||
    typeof value.key !== 'string' ||
    !value.key ||
    !Number.isFinite(value.reviewedAt) ||
    !Number.isFinite(value.confirmedAt)
  )
    return undefined;
  return {
    fileId: value.fileId,
    key: value.key,
    reviewedAt: value.reviewedAt,
    confirmedAt: value.confirmedAt,
  };
}

export const transcriptChanged = 'ordin-working-transcript-changed';
const storageKey = (projectId: string, fileId: string) =>
  'ordin-working-transcript/' + projectId + '/' + fileId;
export function readWorkingTranscript(
  projectId: string,
  fileId: string
): Record<string, WorkingTranscriptCue> {
  try {
    const raw = localStorage.getItem(storageKey(projectId, fileId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, WorkingTranscriptCue> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object') continue;
      const cue = value as Partial<WorkingTranscriptCue>;
      if (
        typeof cue.originalText === 'string' &&
        typeof cue.reviewedText === 'string' &&
        typeof cue.updatedAt === 'number'
      )
        result[key] = {
          ...(typeof cue.originalSha256 === 'string'
            ? { originalSha256: cue.originalSha256 }
            : {}),
          ...(cue.labelTrackSpeaker === true
            ? { labelTrackSpeaker: true as const }
            : {}),
          speakerLink: storedLink(cue.speakerLink),
          speakerHistory: Array.isArray(cue.speakerHistory)
            ? cue.speakerHistory
                .filter(change => change && Number.isFinite(change.changedAt))
                .map(change => ({
                  speaker:
                    typeof change.speaker === 'string'
                      ? change.speaker.slice(0, 120)
                      : undefined,
                  link: storedLink(change.link),
                  changedAt: change.changedAt,
                }))
            : [],
          originalText: cue.originalText,
          reviewedText: cue.reviewedText,
          ...(typeof cue.speaker === 'string' && cue.speaker
            ? { speaker: cue.speaker.slice(0, 120) }
            : {}),
          ...(typeof cue.translation === 'string' && cue.translation
            ? { translation: cue.translation.slice(0, 12000) }
            : {}),
          ...(cue.review &&
          typeof cue.review.reviewer === 'string' &&
          typeof cue.review.reviewedText === 'string' &&
          typeof cue.review.reviewedAt === 'number'
            ? {
                review: {
                  reviewer: cue.review.reviewer.slice(0, 120),
                  reviewedText: cue.review.reviewedText.slice(0, 12000),
                  reviewedAt: cue.review.reviewedAt,
                  simulated: true as const,
                },
              }
            : {}),
          updatedAt: cue.updatedAt,
        };
    }
    return result;
  } catch {
    return {};
  }
}
export function saveWorkingTranscriptCue(
  projectId: string,
  fileId: string,
  key: string,
  cue: WorkingTranscriptCue
) {
  const all = readWorkingTranscript(projectId, fileId);
  const prior = all[key];
  const history = [...(prior?.speakerHistory ?? [])];
  const speaker = cue.speaker?.trim().slice(0, 120) || undefined;
  const link = storedLink(cue.speakerLink);
  if (
    prior &&
    (prior.speaker !== speaker ||
      JSON.stringify(prior.speakerLink) !== JSON.stringify(link)) &&
    (prior.speaker || prior.speakerLink)
  ) {
    history.push({
      speaker: prior.speaker,
      link: prior.speakerLink,
      changedAt: cue.updatedAt,
    });
  }
  all[key] = {
    ...(speaker && cue.labelTrackSpeaker
      ? { labelTrackSpeaker: true as const }
      : {}),
    originalSha256: cue.originalSha256,
    speakerLink: link,
    speakerHistory: history,
    originalText: cue.originalText.slice(0, 12000),
    reviewedText: cue.reviewedText.slice(0, 12000),
    ...(cue.speaker?.trim()
      ? { speaker: cue.speaker.trim().slice(0, 120) }
      : {}),
    ...(cue.translation?.trim()
      ? { translation: cue.translation.trim().slice(0, 12000) }
      : {}),
    ...(cue.review && cue.translation?.trim() === cue.review.reviewedText.trim()
      ? {
          review: {
            reviewer: cue.review.reviewer.trim().slice(0, 120),
            reviewedText: cue.review.reviewedText.slice(0, 12000),
            reviewedAt: cue.review.reviewedAt,
            simulated: true as const,
          },
        }
      : {}),
    updatedAt: Math.max(cue.updatedAt, (prior?.updatedAt ?? 0) + 1),
  };
  localStorage.setItem(storageKey(projectId, fileId), JSON.stringify(all));
  window.dispatchEvent(
    new CustomEvent(transcriptChanged, { detail: { projectId, fileId } })
  );
  return all;
}

// A name is opt-in and scoped to this exact recording, channel and model
// part. It is a display alias, never a correction to the underlying evidence.
export function machineVoice(cue: TranscriptCue) {
  const match = /^(Speaker \d+(?: \((?:part \d+|interval [\d:.]+)\))?): /.exec(
    cue.text
  );
  if (
    !match ||
    cue.track === undefined ||
    !cue.locator.includes('speech segment')
  )
    return;
  return { id: cue.track + '/' + match[1], label: match[1], prefix: match[0] };
}
export function trackSpeakerNames(
  cues: TranscriptCue[],
  working: Record<string, WorkingTranscriptCue>,
  sha?: string
) {
  const names = new Map<string, { name: string; updatedAt: number }>();
  if (!sha) return names;
  for (const cue of cues) {
    const saved = working[cue.key];
    if (
      !saved?.labelTrackSpeaker ||
      !saved.speaker ||
      saved.originalSha256 !== sha ||
      cue.originalText !== saved.originalText
    )
      continue;
    const voice = machineVoice(cue);
    if (voice && (names.get(voice.id)?.updatedAt ?? -1) < saved.updatedAt)
      names.set(voice.id, { name: saved.speaker, updatedAt: saved.updatedAt });
  }
  return names;
}

export function counselSpeakers(
  project: string,
  file: string,
  sha: string | undefined,
  passages: DiscoveryPassage[],
  suggestions?: Map<string, string>
) {
  const result = new Map<string, string>();
  const working = sha ? readWorkingTranscript(project, file) : {};

  const cues = reviewedCues(passages, project, file, sha, working);
  const { names } = voiceDirectory(project, file, sha, cues, working);
  for (const cue of cues) {
    const prior = working[cue.key];
    const personal =
      sha &&
      !prior?.labelTrackSpeaker &&
      prior?.originalSha256 === sha &&
      prior.originalText === cue.originalText
        ? prior.speaker
        : undefined;
    const entry = names.get(machineVoice(cue)?.id ?? '');
    const name = personal || (entry?.manual ? entry.name : undefined);
    if (name) result.set(cue.locator, name);
    else if (entry?.auto) suggestions?.set(cue.locator, entry.name);
  }
  return result;
}

// Keep recording-wide decisions separate from individual wording corrections.
// Each mapping is anchored to the exact source and first indexed utterance.
type Decision = { anchor: string; group: string; name: string };
type Decisions = Record<string, Decision>;
export function voiceDirectory(
  project: string,
  file: string,
  sha: string | undefined,
  cues: TranscriptCue[],
  working: Record<string, WorkingTranscriptCue>
) {
  const key = 'ordin-voice-groups/' + project + '/' + file;
  const voices = new Map<
    string,
    {
      label: string;
      track: number;
      start: number;
      anchor: string;
      suggestion?: string;
    }
  >();
  for (const c of cues) {
    const v = machineVoice(c);
    if (v && c.track !== undefined && !voices.has(v.id))
      voices.set(v.id, {
        label: v.label,
        track: c.track,
        start: c.start,
        anchor: JSON.stringify([c.key, c.originalText]),
        suggestion: c.suggestedVoice,
      });
  }
  const legacy = trackSpeakerNames(cues, working, sha);
  let history: Decisions[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (sha && saved?.sha === sha && Array.isArray(saved.history))
      history = saved.history
        .filter((h: unknown) => h && typeof h === 'object')
        .slice(-31);
  } catch {
    /* Reading the original remains possible without local storage. */
  }
  const state = history.at(-1) ?? {};
  const valid = (id: string) => {
    const item = state[id];
    return item &&
      typeof item.name === 'string' &&
      typeof item.group === 'string' &&
      item.anchor === voices.get(id)?.anchor
      ? item
      : undefined;
  };
  const entries = [...voices].map(([id, v]) => {
    const item = valid(id);
    const root =
      item && valid(item.group) && voices.get(item.group)?.track === v.track
        ? item.group
        : id;
    const proposed = v.track + '/' + v.suggestion;
    const auto =
      !item &&
      !legacy.has(id) &&
      !legacy.has(proposed) &&
      !valid(proposed) &&
      voices.has(proposed);
    const group = auto ? proposed : root;
    const name =
      item?.name ||
      (!item && legacy.get(id)?.name) ||
      voices.get(group)?.label ||
      v.label;
    return { ...v, id, group, name, auto, manual: !!item || legacy.has(id) };
  });
  function save(next: Decisions[]) {
    if (!sha) return;
    localStorage.setItem(
      key,
      JSON.stringify({
        sha,
        history: next.slice(-31),
        estimated: cues.some(c => c.text !== transcriptText(c.originalText)),
      })
    );
    window.dispatchEvent(
      new CustomEvent(transcriptChanged, {
        detail: { projectId: project, fileId: file },
      })
    );
  }
  function change(
    id: string,
    action: 'rename' | 'merge' | 'separate',
    value = ''
  ) {
    const source = entries.find(e => e.id === id);
    const target =
      action === 'merge' ? entries.find(e => e.id === value) : source;
    if (!source || !target || source.track !== target.track) return;
    const name =
      action === 'rename'
        ? value
            .trim()
            .replace(/[\r\n]+/g, ' ')
            .slice(0, 120)
        : target.name;
    if (!name) return;
    const next = { ...state };
    // A suggested association has no authority to rename a third party.
    const members = entries.filter(
      e =>
        e.id === id ||
        (!e.auto &&
          ((!source.auto && e.group === source.group) ||
            (action === 'merge' && e.group === target.group)))
    );
    const rest = members.find(e => e.id !== id);
    for (const e of members) {
      const split = action === 'separate';
      const group = split
        ? e.id === id
          ? id
          : (rest?.id ?? e.id)
        : source.auto && action === 'rename'
          ? id
          : target.group;
      next[e.id] = {
        anchor: e.anchor,
        group,
        name: split ? (e.id === id ? e.label : source.name) : name,
      };
    }
    save([...history, next]);
  }
  return {
    entries,
    change,
    canUndo: !!history.length,
    undo: () => save(history.slice(0, -1)),
    names: new Map(entries.filter(e => e.manual || e.auto).map(e => [e.id, e])),
  };
}
