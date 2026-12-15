import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { DiscoveryPassage } from '../../shared/ordin-discovery';
import {
  recordingCoverageLocator,
  recordingFrameSamplingText,
  recordingInspectionErrorLocator,
  type RecordingIssue,
  type RecordingOutcome,
  type RecordingPlan,
  type RecordingState,
} from '../../shared/ordin-recordings';
import { maiModel } from './mai';
import {
  legacyAudioSeconds,
  type RecordingStep,
  stepCount,
  timecode,
} from './recording-plan';
import { analyzeVoices, type Groups, speakerInput } from './speaker-groups';
import {
  checkedSpeech,
  overlapsSpeech,
  speechAnchors,
  speechSlice,
  staleSpeech,
} from './transcript-quality';

const directory = 'recording-index-v2';
export const coverageLocator = recordingCoverageLocator;
const blockSize = 32;
export const journalPath = (dir: string) => path.join(dir, directory);
export type Observation = {
  /** Number of stored passage parts when this speech window was recorded. */
  savedPassages?: number;
  kind: RecordingOutcome;
  passages: DiscoveryPassage[];
  model?: string;
  gap?: string;
  /** Audio trimmed after decoding from before the requested start. */
  aligned?: boolean;
  samples?: number;
  speechVerifiedWindow?: true;
  words?: { text: string; start: number; end: number; speaker?: number }[];
};
export type Result = {
  observation?: Observation;
  issue?: RecordingIssue;
  uncertain?: boolean;
};
export function resultPassages(result?: Result) {
  const issue = result?.issue;
  const observations = result?.observation?.speechVerifiedWindow
    ? checkedSpeech(result.observation.passages)
    : (result?.observation?.passages ?? []);
  if (!issue) return observations;
  return [
    ...observations,
    {
      locator:
        (issue.mode === 'audio' ? 'Audio ' : 'Frame sample ') +
        timecode(issue.start) +
        '–' +
        timecode(issue.start + issue.seconds) +
        ' · recording gap, track ' +
        issue.stream,
      text:
        'Recording gap. Do not treat this range as fully indexed. ' +
        issue.reason,
    },
  ];
}

export async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
export async function publish(dir: string, name: string, value: unknown) {
  const tmp = path.join(dir, '.' + randomUUID() + '.tmp');
  try {
    await writeFile(tmp, JSON.stringify(value), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    await rename(tmp, path.join(dir, name));
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}
const blockName = (i: number) =>
  'batch-' + String(i).padStart(12, '0') + '.json';
export const savedPlan = (dir: string) =>
  readJson<RecordingPlan>(path.join(dir, 'plan.json'));

export class Journal {
  private constructor(
    private readonly dir: string,
    private readonly blocks: Map<number, Record<number, Result>>
  ) {}
  static async open(dir: string) {
    const blocks = new Map<number, Record<number, Result>>();
    const names = await readdir(dir);
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      const match = /^batch-(\d+)\.json$/.exec(name);
      if (!match) continue;
      const block = await readJson<Record<number, Result>>(
        path.join(dir, name)
      );
      if (!block) continue;
      // Earlier versions marked visually similar samples as completed before
      // any provider saw them. Requeue only those placeholders on migration.
      for (const [index, result] of Object.entries(block)) {
        const observation = result.observation;
        // Old, unsegmented Whisper windows can contain a recognition
        // loop. Requeue that window only. New split reads have separate
        // locators and must not be invalidated when a witness repeats words.
        if (observation && staleSpeech(observation) && !result.issue) {
          delete block[Number(index)];
          continue;
        }
        if (
          observation?.kind === 'frame' &&
          !observation.model &&
          observation.passages[0]?.text.startsWith(
            'Static frame visually near-identical to the analyzed frame at '
          )
        )
          delete block[Number(index)];
      }
      blocks.set(Number(match[1]), block);
    }
    return new Journal(dir, blocks);
  }
  get(index: number) {
    return this.blocks.get(Math.floor(index / blockSize))?.[index];
  }
  *results() {
    for (const block of this.blocks.values()) yield* Object.values(block);
  }
  async set(index: number, result: Result) {
    if (
      result.observation?.kind === 'speech' &&
      result.observation.savedPassages === undefined
    )
      result = {
        ...result,
        observation: {
          ...result.observation,
          savedPassages: result.observation.passages.length,
        },
      };
    const b = Math.floor(index / blockSize);
    const block = { ...this.blocks.get(b), [index]: result };
    await publish(this.dir, blockName(b), block);
    this.blocks.set(b, block);
  }
}

export function intervalIssue(
  step: RecordingStep,
  reason: string
): RecordingIssue {
  const { mode, start, seconds, stream } = step;
  return { mode, start, seconds, stream, reason };
}
export class RecordingCoverage {
  readonly state: Omit<RecordingState, 'running' | 'file'>;
  readonly models = new Set<string>();
  constructor(plan: RecordingPlan, results: Iterable<Result>) {
    const chunkSeconds = plan.audioSeconds ?? legacyAudioSeconds;
    const sum = (kind: 'audio' | 'video') =>
      plan.tracks
        .filter(t => t.kind === kind)
        .reduce((n, t) => n + stepCount(t, chunkSeconds), 0);
    const audioTotal = sum('audio'),
      visualTotal = sum('video');
    this.state = {
      plan,
      audioTotal,
      visualTotal,
      total: audioTotal + visualTotal,
      done: 0,
      audioDone: 0,
      visualDone: 0,
      speech: 0,
      silence: 0,
      noSpeech: 0,
      issues: 0,
      pending: audioTotal + visualTotal,
    };
    for (const r of results) this.change(r, 1);
  }
  change(result: Result | undefined, sign: 1 | -1) {
    const s = this.state,
      observation = result?.observation;
    if (result) s.pending -= sign;
    if (result?.uncertain) s.uncertain = (s.uncertain ?? 0) + sign;
    if (observation) {
      s.done += sign;
      if (observation.kind === 'frame') s.visualDone += sign;
      else s.audioDone += sign;
      if (observation.kind === 'speech') s.speech += sign;
      if (observation.kind === 'silence') s.silence += sign;
      if (observation.kind === 'no-speech') s.noSpeech += sign;
      if (observation.model) this.models.add(observation.model);
    }
    if (result?.issue) {
      s.issues += sign;
      updateFirstIssue(s, result.issue, sign);
    }
  }
  passage(): DiscoveryPassage {
    const s = this.state,
      { plan } = s;
    const first = s.firstIssue;
    return {
      locator: coverageLocator,
      text: [
        `Recording coverage (clip elapsed time): ${plan.duration.toFixed(2)} seconds, ${s.done} of ${s.total} planned checks with saved results.`,
        s.audioTotal
          ? `Provider audio: ${s.audioDone} of ${s.audioTotal} intervals checked across ${plan.tracks.filter(t => t.kind === 'audio').length} tracks; ${s.speech} machine transcription, ${s.silence} digital silence in decoded samples, ${s.noSpeech} without a speech result. No speech result is not proof of silence.`
          : 'No audio track was reported.',
        plan.tracks
          .map(
            track =>
              'Track ' +
              track.index +
              ' (' +
              [
                track.kind,
                track.codec,
                track.channels && track.channels + ' channels',
                track.channelLayout,
                track.language,
              ]
                .filter(Boolean)
                .join(', ') +
              ') ' +
              timecode(track.start) +
              '–' +
              timecode(track.end)
          )
          .join('\n'),
        this.models.has('microsoft/mai-transcribe-2.5')
          ? 'Speaker numbers group voices within one recording track and part. They do not establish identity.'
          : s.audioTotal && plan.audioOverlap
            ? 'Adjacent speech intervals share up to ' +
              plan.audioOverlap +
              ' seconds of context. Repeated boundary words may refer to one utterance. Speaker identity is unverified.'
            : '',
        s.visualTotal
          ? `Visual: ${s.visualDone} of ${s.visualTotal} sampled frames across ${plan.tracks.filter(t => t.kind === 'video').length} tracks. ${recordingFrameSamplingText(plan)}`
          : 'No video track was reported.',
        s.issues
          ? `${s.issues} recording gaps remain.` +
            (first
              ? ` First gap: ${first.mode} track ${first.stream} at ${first.start.toFixed(3)} seconds: ${first.reason}`
              : '')
          : '',
        `${s.pending} planned checks have not run. Verify machine observations against the original.`,
        this.models.size
          ? 'Processing models: ' + [...this.models].join(', ') + '.'
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
}

function updateFirstIssue(
  state: Pick<RecordingState, 'firstIssue'>,
  issue: RecordingIssue,
  sign: 1 | -1
) {
  if (sign === 1) state.firstIssue ??= issue;
  else if (state.firstIssue === issue) state.firstIssue = undefined;
}

type Summary = {
  updatedAt: number;
  addedPassages: number;
  contentPassages?: number;
  recordingProgress?: { done: number; total: number };
  coverageNote?: string;
};
export const readRecordingSummary = (sourceDir: string) =>
  readJson<Summary>(path.join(journalPath(sourceDir), 'summary.json'));

export function recordingCoverageNote(
  state: Omit<RecordingState, 'running' | 'file'>
) {
  const parts: string[] = [];
  if (state.audioTotal)
    parts.push(
      `provider audio ${state.audioDone} of ${state.audioTotal} intervals checked`
    );
  if (state.visualTotal)
    parts.push(
      `provider visual ${state.visualDone} of ${state.visualTotal} sampled frames checked`
    );
  if (state.uncertain)
    parts.push(
      state.uncertain +
        ' provider requests with uncertain billing. Review before retrying'
    );
  if (state.pending)
    parts.push(`${state.pending} planned provider checks not run`);
  const failed = Math.max(0, state.total - state.done - state.pending);
  if (failed)
    parts.push(failed + (failed === 1 ? ' check failed' : ' checks failed'));
  if (state.issues > failed)
    parts.push(`${state.issues - failed} source issues to review`);
  return 'Recording index coverage: ' + parts.join('; ') + '.';
}
type VoiceCache = { key: string; groups: Groups };
const voiceFile = 'speaker-groups.json';
const pendingVoices = new Map<string, Promise<void>>();
export async function prepareVoices(
  dir: string,
  journal: Journal,
  signal: AbortSignal,
  open: () => Promise<{
    path: string;
    check: () => Promise<void>;
    close?: () => Promise<void>;
  }>
) {
  const running = pendingVoices.get(dir);
  if (running) return running;
  const run = async () => {
    const results = [...journal.results()];
    if (!results.some(r => r.observation?.model === maiModel)) return;
    const input = speakerInput(results.flatMap(resultPassages));
    if (!input.turns.length) return;
    const cached = await readJson<VoiceCache>(path.join(dir, voiceFile)).catch(
      () => undefined
    );
    if (cached?.key === input.key) return;
    signal.throwIfAborted();
    const original = await open();
    try {
      const groups = await analyzeVoices(original.path, input, signal);
      await original.check();
      signal.throwIfAborted();
      await publish(dir, voiceFile, { key: input.key, groups });
    } finally {
      await original.close?.();
    }
  };
  const work = run().finally(() => pendingVoices.delete(dir));
  pendingVoices.set(dir, work);
  return work;
}
export async function readRecordingIndexData(
  sourceDir: string,
  timed = false,
  interval?: { start: number; end: number }
) {
  const dir = journalPath(sourceDir),
    plan = await savedPlan(dir),
    inspectionError = await readJson<DiscoveryPassage & { recordedAt: number }>(
      path.join(dir, 'inspection-error.json')
    );
  if (!plan)
    return inspectionError?.locator === recordingInspectionErrorLocator
      ? {
          passages: [
            {
              locator: inspectionError.locator,
              text: inspectionError.text,
            },
          ],
        }
      : undefined;
  const journal = await Journal.open(dir);
  const coverage = new RecordingCoverage(plan, journal.results());
  const passages: DiscoveryPassage[] = [
    coverage.passage(),
    ...Array.from(journal.results()).flatMap(result => {
      const rows = resultPassages(result);
      const obs = result.observation;
      const words = obs?.words;
      if (interval && obs?.kind === 'speech' && words?.length)
        return rows.map(p => ({
          ...p,
          speechSlice: speechSlice(p, words, interval),
        }));
      if (
        timed &&
        obs?.kind === 'speech' &&
        obs.words?.length &&
        rows.length === 1 &&
        !rows[0].locator.includes('speech segment')
      ) {
        const text = rows[0].text
          .replace(/^Machine transcript \(verify against original\):\s*/i, '')
          .trim();
        return [{ ...rows[0], speechAnchors: speechAnchors(text, obs.words) }];
      }
      return rows;
    }),
  ];
  const estimates = await speakerEstimates(dir, passages);
  for (const p of passages) {
    const label = estimates.get(p.locator);
    if (!label) continue;
    // Project just the machine label. The journal, words and cue anchors
    // stay unchanged even if a newer calibration differs.
    p.text = p.text.replace(
      /^(Machine transcript \(verify against original\): )(Speaker \d+(?: \([^)]+\))?): /,
      (_, prefix, original) => {
        p.originalSpeaker = original;
        return prefix + label + ': ';
      }
    );
  }
  return {
    coverage: coverage.state,
    passages: interval
      ? passages.filter(p => overlapsSpeech(p.locator, interval))
      : passages,
  };
}
export async function readRecordingPassages(sourceDir: string) {
  return (await readRecordingIndexData(sourceDir))?.passages ?? [];
}

export async function speakerEstimates(
  dir: string,
  passages: DiscoveryPassage[]
) {
  const cache = await readJson<VoiceCache>(path.join(dir, voiceFile)).catch(
    () => undefined
  );
  const estimates = new Map<string, string>();
  if (cache?.groups && cache.key === speakerInput(passages).key) {
    for (const p of passages) {
      const track = /speech segment \d+ · recording index, track (\d+)$/.exec(
        p.locator
      )?.[1];
      const label =
        /^Machine transcript \(verify against original\): (Speaker \d+(?: \([^)]+\))?): /.exec(
          p.text
        )?.[1];
      const estimate = cache.groups['turn/' + p.locator];
      if (
        track &&
        label &&
        typeof estimate === 'string' &&
        /^Speaker \d+(?: \((?:part \d+|interval [\d:.]+)\))?$/.test(estimate) &&
        estimate.replace(/^Speaker \d+/, '') ===
          label.replace(/^Speaker \d+/, '')
      ) {
        estimates.set(p.locator, estimate);
        continue;
      }
      const voice = cache.groups[track + '/' + label];
      if (
        track &&
        label &&
        typeof voice === 'string' &&
        /^Speaker \d+(?: \((?:part \d+|interval [\d:.]+)\))?$/.test(voice)
      )
        p.suggestedVoice = voice;
    }
  }
  return estimates;
}
