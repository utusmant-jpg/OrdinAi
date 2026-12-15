import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DiscoveryPassage } from '../../shared/ordin-discovery';
import {
  agentBinaryLimit,
  agentNoteLimit,
  agentRecordingLimit,
  type EvidenceSettings,
} from '../../shared/ordin-evidence';
import { type ProviderId, PROVIDERS } from '../../shared/ordin-models';
import {
  isRecordingName,
  type RecordingPlan,
} from '../../shared/ordin-recordings';
import { sourceFormat } from '../discovery/limits';
import {
  type PdfIndexBatch,
  PdfInputError,
  runPdfJob,
} from '../discovery/run-pdf-worker';
import { extractLocalFile } from '../discovery/run-worker';
import { unsafeFileName } from '../file-names';
import { ModelError } from '../models/model-error';
import { withUsage } from '../usage/meter';
import { FrameBatcher } from './frame-batcher';
import { dispatchEvidence, providerSlot } from './preparation-guard';
import {
  describeFrameBatch,
  processOriginalPassages,
  processRecordingStep,
} from './process';
import type { Observation } from './recording-journal';
import {
  denseRecordingPlan,
  probeRecording,
  recordingSteps,
  timecode,
} from './recording-plan';
import { processingSelection } from './settings';

const overLimit =
  'Attach up to 48 KB of extracted text per message. Use Import case files for longer sources.';

// Keep regular samples and a second, independent budget for changes. A noisy
// camera at the beginning must not consume the budget for the rest of a clip.
// Sample density tapers with duration, so coverage grows with the recording,
// without sending a model request for every frame of a lengthy camera export.
export function attachmentSteps(plan: RecordingPlan) {
  const tracks = plan.tracks.map(track => {
    if (track.kind !== 'video') return track;
    const duration = track.end - track.start;
    const frameSpacing = 5 * Math.max(1, Math.round(Math.sqrt(duration / 120)));
    const sceneChanges: number[] = [];
    let lastBucket = -1;
    for (const at of track.sceneChanges ?? []) {
      if (!Number.isFinite(at) || at < track.start || at >= track.end) continue;
      const bucket = Math.floor((at - track.start) / frameSpacing);
      if (bucket === lastBucket) continue;
      sceneChanges.push(at);
      lastBucket = bucket;
    }
    return { ...track, frameSpacing, sceneChanges };
  });
  const steps = [...recordingSteps({ ...plan, tracks })];
  // Include the final five-second interval even when the regular grid is
  // coarser, without asking FFmpeg for a frame past the end.
  for (const track of tracks) {
    if (track.kind !== 'video' || track.end - track.start <= 5) continue;
    const start =
      track.start + 5 * (Math.ceil((track.end - track.start) / 5) - 1);
    if (!steps.some(s => s.stream === track.index && s.start >= start - 0.001))
      steps.push({
        mode: 'frame',
        start,
        seconds: track.end - start,
        stream: track.index,
      });
  }
  return steps.sort((a, b) => a.start - b.start || a.stream - b.stream);
}
type Progress = (done: number, total: number, stage: string) => void;

function validateName(name: string) {
  if (
    typeof name !== 'string' ||
    name.length > 255 ||
    unsafeFileName(name) ||
    !path.extname(name)
  )
    throw new ModelError('Choose a valid attachment.');
  const recording = isRecordingName(name);
  const format = sourceFormat(name);
  const phone = format === 'container' && /\.(?:html?|ufdr)$/i.test(name);
  if (
    !recording &&
    !phone &&
    !['pdf', 'docx', 'spreadsheet', 'image', 'text'].includes(format)
  )
    throw new ModelError(
      'Unsupported attachment. Choose a PDF, Word or Excel file, phone export, photo, text or recording.'
    );
  return { recording, format, phone };
}

// The compatibility bridge still accepts only a small, in-memory payload.
// The desktop file picker stages originals on disk and calls readAttachmentPath.
export async function readAgentAttachment(
  name: string,
  bytes: Uint8Array,
  remaining: number,
  readSettings: () => EvidenceSettings,
  getKey: (provider: ProviderId) => string,
  signal: AbortSignal,
  transport: typeof fetch
) {
  const { recording } = validateName(name);
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.byteLength ||
    bytes.byteLength > (recording ? agentRecordingLimit : agentBinaryLimit)
  )
    throw new ModelError(
      'Attach a nonempty file of up to 40 MB, or 96 MB for recordings. Use Import case files for larger files.'
    );
  if (
    !Number.isSafeInteger(remaining) ||
    remaining <= 0 ||
    remaining > agentNoteLimit
  )
    throw new ModelError(overLimit);
  signal.throwIfAborted();
  const directory = await mkdtemp(path.join(tmpdir(), 'ordin-agent-'));
  const filename = path.join(
    directory,
    'source' + path.extname(name).toLowerCase()
  );
  try {
    await writeFile(filename, bytes, { flag: 'wx', mode: 0o600, signal });
    return await extractAttachment(
      name,
      filename,
      readSettings,
      getKey,
      signal,
      transport,
      undefined,
      remaining
    );
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Accept only a main-process staged original. The renderer supplies no path.
// Full notes are stored alongside that original. Prompt budgeting happens at
// query time so a later question can retrieve any passage, including the end.
export async function readAttachmentPath(
  name: string,
  filename: string,
  readSettings: () => EvidenceSettings,
  getKey: (provider: ProviderId) => string,
  signal: AbortSignal,
  transport: typeof fetch,
  progress?: Progress
) {
  const text = await extractAttachment(
    name,
    filename,
    readSettings,
    getKey,
    signal,
    transport,
    progress
  );
  if (sourceFormat(name) === 'text') return text;
  return text.replace(
    /^((?:Sampled frame, )?(?:Gemini )?[Mm]achine (?:observation|transcript)) \(verify against original\):/gm,
    '$1:'
  );
}

function render(passages: DiscoveryPassage[]) {
  if (!passages.length || passages.some(p => !p.text.trim()))
    throw new ModelError(
      'No readable content was returned. Try Import case files.'
    );
  return passages.map(p => p.locator + '\n' + p.text).join('\n\n');
}

async function extractAttachment(
  name: string,
  filename: string,
  readSettings: () => EvidenceSettings,
  getKey: (provider: ProviderId) => string,
  outer: AbortSignal,
  transport: typeof fetch,
  progress?: Progress,
  remaining = Infinity
) {
  const { recording, format, phone } = validateName(name);
  outer.throwIfAborted();
  const failed = new AbortController();
  const signal = AbortSignal.any([outer, failed.signal]);
  const legacy = Number.isFinite(remaining);
  let used = 0;
  function account(part: string) {
    signal.throwIfAborted();
    if (!part.trim() || part.includes('\0'))
      throw new ModelError(
        'No readable content was returned. Try Import case files.'
      );
    used += Buffer.byteLength(part) + (used ? 2 : 0);
    if (used > remaining) throw new ModelError(overLimit);
    return part;
  }
  // Each job has an ordered result slot. Stop all in-flight work for this
  // attachment on failure and await cleanup before its path can be removed.
  async function ordered(
    count: number,
    width: number,
    stage: string,
    read: (index: number) => Promise<string>
  ) {
    let next = 0,
      done = 0;
    const results: string[] = [];
    progress?.(0, count, stage);
    const run = async () => {
      try {
        while (next < count) {
          signal.throwIfAborted();
          const i = next++;
          results[i] = account(await read(i));
          progress?.(++done, count, stage);
        }
      } catch (error) {
        failed.abort(error);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(count, legacy ? 1 : width) }, run)
    );
    signal.throwIfAborted();
    return results.join('\n\n');
  }
  try {
    progress?.(0, 0, 'Checking file');
    const info = await stat(filename);
    if (!info.isFile() || !info.size)
      throw new ModelError('This file is empty.');
    if (format === 'text') {
      // Quick chat streams staged text via inspectQuickText. Only the
      // byte bridge and direct callers need the text as a single string.
      const text = await readFile(filename, { encoding: 'utf8', signal });
      if (!text.trim() || text.includes('\0') || text.includes('\uFFFD'))
        throw new ModelError('Choose a readable UTF-8 text file.');
      progress?.(1, 1, 'Reading text');
      return account(text);
    }
    if (phone || format === 'docx' || format === 'spreadsheet') {
      const stage = phone
        ? 'Reading messages'
        : format === 'docx'
          ? 'Reading document'
          : 'Reading worksheets';
      progress?.(0, 1, stage);
      const result = await extractLocalFile(format, filename, signal, !legacy);
      if (result.sourceStatus !== 'ready')
        throw new ModelError(
          'Could not read all the text in this document. Try Import case files.'
        );
      const header = phone
        ? 'Phone message records only. Attachments are listed by name.'
        : format === 'docx'
          ? 'Word document text only.'
          : 'Spreadsheet rows only.';
      const content = account(header + '\n\n' + render(result.passages));
      progress?.(1, 1, stage);
      return content;
    }
    const settings = readSettings();
    const request =
      (audio: boolean): typeof fetch =>
      (...args) => {
        const selected = processingSelection(settings, audio);
        return providerSlot(selected.provider, signal, () => {
          const live = processingSelection(readSettings(), audio);
          if (
            selected.provider !== live.provider ||
            selected.model !== live.model
          )
            throw new ModelError(
              'Evidence settings changed. Attach again to use the new model.'
            );
          return dispatchEvidence(transport, args, signal);
        });
      };
    if (!recording) {
      const pdf = format === 'pdf';
      const pages = pdf
        ? (
            await runPdfJob<PdfIndexBatch>(
              { kind: 'index', filename, first: 1, count: 1 },
              signal
            )
          ).pages
        : 1;
      // Match the actual page range accepted by processOriginalPassages.
      if (!Number.isSafeInteger(pages) || pages < 1 || pages > 10000)
        throw new ModelError(
          'This PDF needs 1–10,000 pages. Split it or use Import case files.'
        );
      return await ordered(
        pages,
        3,
        pdf ? 'Reading pages' : 'Reading image',
        async index =>
          render(
            await withUsage({ job: 'pictures' }, () =>
              processOriginalPassages(
                filename,
                name,
                {
                  projectId: '',
                  fileId: '',
                  mode: pdf ? 'pdf-page' : 'image',
                  page: index + 1,
                },
                () => settings,
                getKey,
                signal,
                request(false)
              )
            )
          )
      );
    }
    progress?.(0, 0, 'Checking tracks');
    const probe = await probeRecording(filename, signal);
    if (probe.tracks.some(t => t.kind === 'audio'))
      processingSelection(settings, true);
    if (probe.tracks.some(t => t.kind === 'video')) {
      processingSelection(settings, false);
      progress?.(0, 0, 'Detecting scene changes');
    }
    const plan = await denseRecordingPlan(filename, probe, signal);
    const steps = attachmentSteps(plan);
    if (!steps.length) throw new ModelError('No audio or video could be read.');
    const frames = steps.filter(s => s.mode === 'frame').length;
    const audio = steps.length - frames;
    const changes = steps.filter(s => s.frameKind === 'scene-change').length;
    const unavailable = plan.tracks.some(
      t => t.sceneScan?.status === 'unavailable'
    );
    const header = account(
      'Duration ' +
        timecode(plan.duration) +
        '. ' +
        (frames
          ? frames +
            ' sampled frames only. ' +
            (changes ? changes + ' at detected scene changes. ' : '') +
            (unavailable ? 'Scene detection incomplete. ' : '')
          : 'No video sampled. ') +
        (audio ? 'Machine transcription.' : 'No audio track.')
    );
    const batch =
      frames > 1 &&
      !legacy &&
      PROVIDERS[processingSelection(settings, false).provider].api !== 'gemini'
        ? new FrameBatcher<Observation>(
            (_key, group, abort) =>
              withUsage({ job: 'pictures' }, () =>
                describeFrameBatch(
                  filename,
                  name,
                  group,
                  () => settings,
                  getKey,
                  abort,
                  request(false)
                )
              ),
            4,
            20
          )
        : undefined;
    const stage = frames
      ? audio
        ? 'Reading frames and audio'
        : 'Reading frames'
      : 'Transcribing audio';
    const result = await ordered(steps.length, 4, stage, async i => {
      const step = steps[i];
      const single = () =>
        withUsage(
          { job: step.mode === 'audio' ? 'recordings' : 'pictures' },
          () =>
            processRecordingStep(
              filename,
              name,
              step,
              () => settings,
              getKey,
              signal,
              request(step.mode === 'audio')
            )
        );
      const observation = await (batch && step.mode === 'frame'
        ? batch.add(String(step.stream), step, signal, single)
        : single());
      if (observation.gap)
        throw new ModelError(
          'Audio could not be read continuously at ' +
            timecode(step.start) +
            '. Try Import case files.'
        );
      return (
        'Track ' +
        step.stream +
        ' at ' +
        timecode(step.start) +
        '\n\n' +
        render(observation.passages)
      );
    });
    return header + '\n\n' + result;
  } catch (error) {
    outer.throwIfAborted();
    if (error instanceof ModelError) throw error;
    if (error instanceof PdfInputError) throw new ModelError(error.message);
    throw new ModelError(
      'Could not read this attachment. Check that it opens or try Import case files.'
    );
  }
}
