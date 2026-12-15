import type { DiscoveryBridge } from '@affine/electron/ordin-discovery';
import { isRecordingName } from '@affine/electron/ordin-recordings';

import {
  readWorkingTranscript,
  type SpeakerLink,
  type TranscriptCue,
  transcriptCues,
  type WorkingTranscriptCue,
} from './recording-transcript';

export type SpeakerReference = Omit<SpeakerLink, 'confirmedAt'> & {
  label: string;
  fileName: string;
  start: number;
  statement: string;
};

export function referenceKey(ref: Omit<SpeakerLink, 'confirmedAt'>) {
  return JSON.stringify([ref.fileId, ref.key, ref.reviewedAt]);
}

export function currentWording(
  saved: WorkingTranscriptCue | undefined,
  originalText: string,
  sha256?: string
) {
  return saved?.originalText === originalText &&
    (!saved.originalSha256 || saved.originalSha256 === sha256)
    ? saved
    : undefined;
}

// An exact self-introduction may rank a candidate, never assign a name.
// Do not rank incidental mentions, radio traffic or overlapping speech.
export function speakerHint(phrase: string, label: string) {
  const normalize = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const name = normalize(label);
  if (
    !name.includes(' ') ||
    /^(?:unknown|speaker|voice|person|unidentified)\b/.test(name) ||
    /\b(?:radio|dispatch|overlap\w*|crosstalk|inaudible)\b/i.test(phrase)
  )
    return false;
  const words = normalize(phrase) + ' ';
  return ['my name is ', 'i am ', 'this is '].some(prefix =>
    words.startsWith(prefix + name + ' ')
  );
}

// Precompute once per draft. Never conflate identical names across
// recordings, cross-talk, or time-overlapping tracks.
export function rankedSpeakers(
  directory: Map<string, SpeakerReference>,
  cues: TranscriptCue[],
  editing: string | undefined,
  draft: string
) {
  const current = cues.find(c => c.key === editing);
  const overlap =
    !current ||
    cues.some(
      c => c !== current && c.start < current.end && current.start < c.end
    );
  const choices = Array.from(directory, ([key, ref]) => ({
    key,
    ref,
    hint: !overlap && speakerHint(draft, ref.label),
  }));
  if (choices.filter(row => row.hint).length > 1)
    for (const row of choices) row.hint = false;
  return choices.sort(
    (a, b) =>
      Number(b.hint) - Number(a.hint) || a.ref.label.localeCompare(b.ref.label)
  );
}

/** Restrict references to current recordings in this matter. Validate the
 * live passage before showing any speaker name. Linked cues cannot become
 * source cues, so a mistaken assignment never propagates transitively. */
export async function speakerReferences(
  api: Pick<DiscoveryBridge, 'list' | 'read'>,
  projectId: string,
  fileId: string,
  only: Set<string> | undefined,
  signal: AbortSignal
) {
  const references = new Map<string, SpeakerReference>();
  const inventory = await api.list(projectId);
  if (!inventory?.ok) return references;
  for (const file of inventory.value) {
    if (signal.aborted) break;
    if (
      file.projectId !== projectId ||
      file.id === fileId ||
      file.sourceStatus === 'failed' ||
      !isRecordingName(file.name) ||
      (only && !only.has(file.id))
    )
      continue;
    const labels = readWorkingTranscript(projectId, file.id);
    if (!Object.values(labels).some(row => row.speaker && !row.speakerLink))
      continue;
    const result = await api.read(projectId, file.id).catch(() => undefined);
    if (
      !result?.ok ||
      result.value.id !== file.id ||
      result.value.sourceStatus === 'failed' ||
      result.value.projectId !== projectId
    )
      continue;
    for (const cue of transcriptCues(result.value.passages)) {
      const row = currentWording(
        labels[cue.key],
        cue.originalText,
        file.sha256
      );
      if (!row?.speaker || row.speakerLink) continue;
      const ref = {
        fileId: file.id,
        key: cue.key,
        reviewedAt: row.updatedAt,
        label: row.speaker,
        fileName: file.name,
        start: cue.start,
        statement: row.reviewedText,
      };
      references.set(referenceKey(ref), ref);
    }
  }
  return references;
}
