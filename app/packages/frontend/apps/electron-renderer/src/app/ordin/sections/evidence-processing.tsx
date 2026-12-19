import { Button } from '@affine/component/ui/button';
import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import type { EvidenceSettings } from '@affine/electron/ordin-evidence';
import { isProviderId, providerName } from '@affine/electron/ordin-models';
import {
  recordingKind,
  type RecordingPlan,
} from '@affine/electron/ordin-recordings';
import { useEffect, useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';

type Method = 'audio' | 'frame' | 'image' | 'pdf-page';
const names: Record<Method, string> = {
  audio: 'Transcribe audio interval',
  frame: 'Inspect video frame',
  image: 'Read image',
  'pdf-page': 'Read PDF page',
};
export function EvidenceProcessing({
  file,
  onProcessed,
}: {
  file: LibraryFile;
  onProcessed: (latest: DiscoveryFile) => void;
}) {
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const mediaKind = recordingKind(file.name);
  const isVideo = mediaKind === 'video';
  const isAudio = mediaKind === 'audio';
  const isImage = ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
  const [method, setMethod] = useState<Method>(
    isVideo ? 'frame' : isAudio ? 'audio' : isImage ? 'image' : 'pdf-page'
  );
  const [start, setStart] = useState(0),
    [seconds, setSeconds] = useState(20),
    [page, setPage] = useState(1);
  const [plan, setPlan] = useState<RecordingPlan>();
  const [track, setTrack] = useState<number>();
  const [frames, setFrames] = useState(1);
  const [working, setWorking] = useState(false),
    [result, setResult] = useState('');
  const [settings, setSettings] = useState<EvidenceSettings>();
  const current = useRef<string | undefined>(undefined);
  const api = window.ordinEvidence;
  useEffect(() => {
    let active = true;
    setWorking(false);
    setResult('');
    setSettings(undefined);
    setPlan(undefined);
    setTrack(undefined);
    setFrames(1);
    if (mediaKind && file.projectId)
      void window.ordinRecordings
        ?.playback?.(file.projectId, file.id)
        .then(result => {
          if (active && result.ok) setPlan(result.value);
        })
        .catch(() => {});
    api
      ?.getSettings()
      .then(value => {
        if (active && value.ok) setSettings(value.value);
      })
      .catch(() => {});
    return () => {
      active = false;
      const id = current.current;
      current.current = undefined;
      if (id) api?.cancel(id).catch(() => {});
    };
  }, [api, file.id, file.projectId, mediaKind]);
  const selectedModel =
    method === 'audio'
      ? settings?.preferences.transcriptionModel
      : settings?.preferences.visualModel;
  const providerId = selectedModel?.split(':')[0] ?? '';
  const provider = isProviderId(providerId)
    ? providerName(providerId)
    : 'your AI provider';
  const cloud =
    !!settings?.connected &&
    settings.preferences.cloudEnabled &&
    (method === 'audio'
      ? settings.transcriptionModels.includes(
          settings.preferences.transcriptionModel
        )
      : settings.visualModels.includes(settings.preferences.visualModel));
  if (!file.projectId || (!isVideo && !isAudio && !isImage && ext !== 'pdf'))
    return null;
  const tracks =
    plan?.tracks.filter(
      t => t.kind === (method === 'audio' ? 'audio' : 'video')
    ) ?? [];
  const chosen = tracks.find(t => t.index === track) ?? tracks[0];
  const count = method === 'frame' ? frames : 1;
  const last = method === 'audio' ? start + seconds : start + count - 1;
  const invalid =
    method === 'pdf-page'
      ? !Number.isInteger(page) ||
        page < 1 ||
        page > (file.pdfCoverage?.pages ?? 10000)
        ? 'Enter an available page number.'
        : ''
      : method === 'image'
        ? ''
        : !Number.isFinite(start) || start < 0 || start > 86400
          ? 'Enter a start between 0 and 86400 seconds.'
          : method === 'frame' &&
              (!Number.isInteger(count) || count < 1 || count > 15)
            ? 'Choose 1 to 15 frames.'
            : method === 'audio' &&
                (!Number.isFinite(seconds) || seconds < 1 || seconds > 60)
              ? 'Enter a duration between 1 and 60 seconds.'
              : plan &&
                  (!chosen ||
                    start + 0.000001 < chosen.start ||
                    (method === 'audio'
                      ? start + 0.000001 >= chosen.end
                      : last + 0.000001 >= chosen.end))
                ? 'Choose an interval within the selected track.'
                : '';
  async function run() {
    if (!file.projectId || !api || current.current || !cloud || invalid) return;
    setWorking(true);
    setResult('');
    let saved = 0;
    let requestId = '';
    try {
      for (let i = 0; i < count; i++) {
        requestId = crypto.randomUUID();
        current.current = requestId;
        if (count > 1)
          setResult(
            'Reading frame ' +
              (i + 1) +
              ' of ' +
              count +
              ' · ' +
              saved +
              ' saved'
          );
        const out = await api.process({
          projectId: file.projectId,
          fileId: file.id,
          mode: method,
          start: start + i,
          seconds: method === 'frame' ? 1 : seconds,
          page,
          requestId,
          ...(chosen ? { track: chosen.index } : {}),
        });
        if (current.current !== requestId) return;
        if (
          !out.ok ||
          out.value.id !== file.id ||
          out.value.projectId !== file.projectId
        ) {
          setResult(
            (out.ok
              ? 'The response did not match the selected file.'
              : out.error) +
              (count > 1
                ? ' ' +
                  saved +
                  (saved === 1
                    ? ' frame saved. Resume at '
                    : ' frames saved. Resume at ') +
                  (start + i) +
                  ' s.'
                : '')
          );
          return;
        }
        onProcessed(out.value);
        saved++;
      }
      setResult(
        count === 1
          ? 'Observation saved to this exhibit.'
          : saved +
              ' frame observations saved. Check the original between samples.'
      );
    } catch {
      if (current.current === requestId)
        setResult(
          'Processing stopped. ' +
            saved +
            ' saved. Check the exhibit before retrying.'
        );
    } finally {
      if (current.current === requestId) {
        current.current = undefined;
        setWorking(false);
      }
    }
  }
  return (
    <section className="ordin-sec-group ordin-inspect">
      <h2>Inspect original</h2>
      <div className="ordin-sec-actions ordin-inspect-fields">
        {isVideo && (
          <label>
            Review method{' '}
            <select
              value={method}
              disabled={working}
              onChange={e => {
                setMethod(e.target.value as Method);
                setTrack(undefined);
              }}
            >
              <option value="frame">{names.frame}</option>
              <option value="audio">{names.audio}</option>
            </select>
          </label>
        )}
        {tracks.length > 1 && (
          <label>
            Source track{' '}
            <select
              disabled={working}
              value={chosen?.index}
              onChange={e => setTrack(Number(e.target.value))}
            >
              {tracks.map(t => (
                <option value={t.index} key={t.index}>
                  {[
                    'Track ' + t.index,
                    t.language,
                    t.codec,
                    t.channelLayout,
                    t.start + '–' + t.end + ' s',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </option>
              ))}
            </select>
          </label>
        )}
        {(isAudio || isVideo) && (
          <label>
            Start (seconds){' '}
            <input
              type="number"
              min="0"
              max="86400"
              disabled={working}
              value={Number.isFinite(start) ? start : ''}
              onChange={e => setStart(e.target.valueAsNumber)}
            />
          </label>
        )}
        {method === 'frame' && (
          <label>
            Frames (one per second){' '}
            <input
              type="number"
              disabled={working}
              min="1"
              max="15"
              value={Number.isFinite(frames) ? frames : ''}
              onChange={e => setFrames(e.target.valueAsNumber)}
            />
          </label>
        )}
        {method === 'audio' && (
          <label>
            Duration (seconds){' '}
            <input
              type="number"
              min="1"
              max="60"
              disabled={working}
              value={Number.isFinite(seconds) ? seconds : ''}
              onChange={e => setSeconds(e.target.valueAsNumber)}
            />
          </label>
        )}
        {ext === 'pdf' && (
          <label>
            Page number{' '}
            <input
              type="number"
              min="1"
              max="10000"
              disabled={working}
              value={Number.isFinite(page) ? page : ''}
              onChange={e => setPage(e.target.valueAsNumber)}
            />
          </label>
        )}
      </div>
      {invalid && (
        <p className="odi-helper" role="status">
          {invalid}
        </p>
      )}
      <p className="ordin-inspect-note" data-cloud={cloud || undefined}>
        {cloud
          ? 'The selected ' +
            (method === 'audio'
              ? 'audio interval'
              : method === 'frame'
                ? count > 1
                  ? count + ' frames'
                  : 'frame'
                : method === 'image'
                  ? 'image'
                  : 'page') +
            ' will be shared with ' +
            provider +
            '.'
          : 'Connect a provider and select the processing model in Settings → Evidence.'}
      </p>
      <div className="ordin-inspect-run">
        <Button
          variant="primary"
          onClick={() => {
            run().catch(() =>
              setResult('This exhibit could not be processed.')
            );
          }}
          disabled={working || !api || !cloud || !!invalid}
        >
          {working
            ? 'Processing…'
            : cloud
              ? names[method] + ' with ' + provider
              : names[method]}
        </Button>
        {working && (
          <Button
            onClick={() => {
              const id = current.current;
              if (id) api?.cancel(id).catch(() => {});
            }}
          >
            Stop processing
          </Button>
        )}
      </div>
      {result && <p role="status">{result}</p>}
    </section>
  );
}
