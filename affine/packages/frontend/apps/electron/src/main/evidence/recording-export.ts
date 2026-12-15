import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import type { RecordingClipRequest } from '../../shared/ordin-recordings';
import { recordingKind } from '../../shared/ordin-recordings';
import { hashOriginal } from '../discovery/original';
import type { DiscoveryStore } from '../discovery/store';
import { mediaTool, webmVideo } from '../media-tool';
import { ModelError } from '../models/provider';
import { probeRecording, recordingInput, timecode } from './recording-plan';

const exec = promisify(execFile);
const maxClipSeconds = 120;

function cleanName(name: string) {
  return (
    name
      .replace(/\.[^.]+$/, '')
      .replace(/[^\p{L}\p{N}._ -]+/gu, '')
      .trim()
      .slice(0, 80) || 'recording'
  );
}

export async function exportRecordingClip(
  store: DiscoveryStore,
  request: RecordingClipRequest,
  directory: string
) {
  const start = request.start,
    end = request.end;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    end - start > maxClipSeconds
  )
    throw new ModelError('Choose a clip interval of up to 120 seconds.');
  let createdPath: string | undefined;
  try {
    return await store.withOriginal(
      request.projectId,
      request.fileId,
      async original => {
        await original.verify();
        const kind = recordingKind(original.file.name);
        if (!kind) throw new ModelError('Choose an audio or video recording.');
        const sha256 = original.sha256 ?? (await hashOriginal(original.handle));
        const plan = await probeRecording(original.path);
        if (start >= plan.duration)
          throw new ModelError('The clip starts after the recording.');
        if (end > plan.duration)
          throw new ModelError(
            `Clip out must be at or before ${plan.duration} seconds.`
          );
        const chosen =
          request.track === undefined
            ? undefined
            : plan.tracks.find(track => track.index === request.track);
        if (request.track !== undefined && !chosen)
          throw new ModelError('Recording track unavailable.');
        const from = (wanted: 'audio' | 'video') =>
          chosen?.kind === wanted
            ? chosen
            : plan.tracks.find(t => t.kind === wanted);
        const audio = from('audio'),
          video = from('video');
        if (chosen && (end <= chosen.start || start >= chosen.end))
          throw new ModelError(
            'The requested clip does not overlap the selected track. Choose an interval containing recorded samples.'
          );
        if (!audio && !video) throw new ModelError('No playable tracks.');
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const extension = video ? '.webm' : '.wav';
        const basename =
          cleanName(original.file.name) +
          '-' +
          timecode(start).replaceAll(':', '-') +
          '-' +
          timecode(end).replaceAll(':', '-') +
          '-' +
          randomUUID() +
          extension;
        const output = path.join(directory, basename);
        createdPath = output;
        const args = [
          '-nostdin',
          '-hide_banner',
          '-xerror',
          '-v',
          'error',
          ...recordingInput,
          '-ss',
          start.toFixed(6),
          '-i',
          original.path,
          '-t',
          (end - start).toFixed(6),
          ...(video
            ? [
                '-map',
                '0:' + video.index,
                ...webmVideo('clip', "scale=w='min(960,iw)':h=-2"),
              ]
            : []),
          ...(audio
            ? [
                '-map',
                '0:' + audio.index,
                '-c:a',
                video ? 'libopus' : 'pcm_s16le',
                ...(request.enhanceAudio
                  ? ['-af', 'highpass=f=100,lowpass=f=4000,volume=2']
                  : []),
                '-ar',
                '48000',
              ]
            : []),
          '-metadata',
          'ordin_original_sha256=' + sha256,
          '-metadata',
          'ordin_original_in=' + timecode(start),
          '-metadata',
          'ordin_original_out=' + timecode(end),
          output,
        ];
        await exec(mediaTool('ffmpeg'), args, {
          windowsHide: true,
          timeout: 60000,
          maxBuffer: 1024 * 1024,
        });
        // FFmpeg can successfully write a header-only WAV or WebM when
        // timestamps jump across the entire requested interval.
        let renderedSeconds: number | undefined;
        let decoded: { codec_type: string; nb_read_packets?: string }[];
        try {
          const { stdout } = await exec(
            mediaTool('ffprobe'),
            [
              '-v',
              'error',
              ...recordingInput,
              '-count_packets',
              '-show_entries',
              'format=duration:stream=codec_type,nb_read_packets',
              '-of',
              'json',
              output,
            ],
            { windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024 }
          );
          const metadata = JSON.parse(stdout);
          const duration = Number(metadata.format?.duration);
          if (Number.isFinite(duration)) renderedSeconds = duration;
          decoded = metadata.streams.filter(
            (stream: { nb_read_packets?: string }) =>
              Number(stream.nb_read_packets) > 0
          );
        } catch {
          decoded = [];
        }
        if (
          !decoded.length ||
          (chosen && !decoded.some(track => track.codec_type === chosen.kind))
        )
          throw new ModelError(
            'No recorded samples were decoded for this clip. Choose an interval containing recorded audio or video.'
          );
        // A WAV carries no packet timestamps. Missing samples would shift
        // later speech to the wrong elapsed time in the exported excerpt.
        if (
          !video &&
          (renderedSeconds === undefined ||
            Math.abs(renderedSeconds - (end - start)) >= 0.25)
        )
          throw new ModelError(
            'This clip contains missing audio or inconsistent timestamps. Export a shorter interval on either side of the gap.'
          );
        await original.verify();
        await original.checkLink();
        const reference = {
          exhibit: {
            id: original.file.id,
            name: original.file.name,
            projectId: original.file.projectId,
          },
          original: {
            sha256,
            integrity:
              'verified before and after local clip export; original not modified',
          },
          clip: {
            path: output,
            renderedSeconds,
            elapsedIn: timecode(start),
            elapsedOut: timecode(end),
            containerIn: timecode(plan.origin + start),
            containerOut: timecode(plan.origin + end),
            clockBasis:
              'container timestamps only; not represented as a device or wall clock',
            contextSeconds: request.contextSeconds ?? 0,
            sourceTracks: [audio, video].flatMap(track =>
              track
                ? [
                    {
                      index: track.index,
                      kind: track.kind,
                      codec: track.codec,
                      hasOutputPackets: decoded.some(
                        outputTrack => outputTrack.codec_type === track.kind
                      ),
                    },
                  ]
                : []
            ),
            ...(request.track === undefined ? {} : { track: request.track }),
          },
          derivative: {
            container: extension.slice(1),
            localOnly: true,
            role: request.enhanceAudio
              ? 'enhanced listening copy (simulated enhancement for review; not original speech)'
              : 'derivative excerpt',
            enhancement: request.enhanceAudio
              ? 'highpass 100 Hz, lowpass 4000 Hz, volume x2'
              : 'none',
            note: 'Derivative clip. The exhibit ID, clocks and digest identify the exact untouched source interval; this clip is not original evidence.',
          },
        };
        const referencePath = output + '.reference.json';
        await writeFile(referencePath, JSON.stringify(reference, null, 2), {
          mode: 0o600,
          flag: 'wx',
          flush: true,
        });
        return {
          path: output,
          referencePath,
          sha256,
        };
      }
    );
  } catch (error) {
    if (createdPath)
      await Promise.all(
        [createdPath, createdPath + '.reference.json'].map(file =>
          rm(file, { force: true }).catch(() => {})
        )
      );
    throw error;
  }
}
