import type { HearingExportItem } from '@affine/electron/ordin-discovery';
import { recordingPreviewSeconds } from '@affine/electron/ordin-recordings';
import { useEffect, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type { LibraryFile, WorkspaceState } from '../workspace-state';
import type { HearingExhibit } from './defense-record';
import {
  approvedMedia,
  approvedPage,
  presentationKind,
} from './presentation-rules';
import type { TranscriptCue } from './recording-transcript';

export type HearingPin = Pick<HearingExhibit, 'locator' | 'label'>;

export function appendHearingExhibits(
  state: WorkspaceState,
  projectId: string,
  exhibits: HearingExhibit[]
) {
  const project = state.projects.find(p => p.id === projectId);
  if (!project) return state;
  const current = project.hearingExhibits ?? [];
  const keys = new Set(current.map(item => item.id));
  const additions = exhibits.filter(e => {
    if (
      keys.has(e.id) ||
      !state.files.some(
        f =>
          f.projectId === projectId &&
          f.id === e.fileId &&
          f.sourceStatus &&
          (!f.sha256 || e.digest === f.sha256)
      )
    )
      return false;
    keys.add(e.id);
    return true;
  });
  if (!additions.length) return state;
  return {
    ...state,
    projects: state.projects.map(p =>
      p === project
        ? {
            ...p,
            hearingExhibits: [...current, ...additions],
            updatedAt: Date.now(),
          }
        : p
    ),
  };
}

export function hearingExportItem(
  exhibit: HearingExhibit,
  file?: LibraryFile
): HearingExportItem | undefined {
  if (!file || file.id !== exhibit.fileId || exhibit.status !== 'admitted')
    return;
  const kind = presentationKind(file.name);
  const base = {
    status: exhibit.status,
    fileId: exhibit.fileId,
    digest: exhibit.digest,
  } as const;
  if (kind === 'pdf') {
    const page = approvedPage(exhibit.locator);
    if (page) return { ...base, mode: 'page', page };
  } else if (kind) {
    const { approval } = approvedMedia(exhibit.locator, kind);
    if (
      approval &&
      (approval.mode === 'frame' ||
        approval.end - approval.start <= recordingPreviewSeconds)
    )
      return { ...base, ...approval };
  }
  return;
}

function time(ms: number) {
  const whole = Math.floor(ms / 1000);
  return (
    [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
      .map(n => String(n).padStart(2, '0'))
      .join(':') + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
  );
}

// Transcript timing identifies a whole passage. Never invent word boundaries.
// Coalesce overlapping context only on the same audio stream. Split long
// passages at the decoder's presentation limit, without dropping any tail.
export function hearingClips(
  cues: Pick<TranscriptCue, 'start' | 'end' | 'track'>[],
  duration: number,
  context: number,
  preferredTrack?: number
): HearingPin[] {
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(context) ||
    context < 0
  )
    return [];
  const ranges: { start: number; end: number; track?: number }[] = [];
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    if (
      !Number.isFinite(cue.start) ||
      !Number.isFinite(cue.end) ||
      cue.start < 0 ||
      cue.end <= cue.start ||
      cue.start >= duration
    )
      return [];
    const start = Math.max(0, Math.round((cue.start - context) * 1000));
    const end = Math.floor(Math.min(duration, cue.end + context) * 1000 + 1e-6);
    if (end <= start) return [];
    const track = cue.track ?? preferredTrack;
    const last = ranges.at(-1);
    if (last && last.track === track && last.end >= start)
      last.end = Math.max(last.end, end);
    else ranges.push({ start, end, track });
  }
  const pins: HearingPin[] = [];
  for (const { start, end, track } of ranges) {
    // Leave one millisecond for binary rounding on distant fractional times.
    const count = Math.ceil(
      (end - start) / (recordingPreviewSeconds * 1000 - 1)
    );
    for (let i = 0; i < count; ++i) {
      const at = (k: number) =>
        time(start + Math.round((k * (end - start)) / count));
      const locator =
        at(i) +
        '–' +
        at(i + 1) +
        (track === undefined ? '' : ' · recording index, track ' + track);
      pins.push({ locator, label: 'Transcript clip' });
    }
  }
  return pins;
}

export function useHearingPin(projectId: string, fileId: string) {
  const dock = useDocumentDock();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const save = dock?.addHearingExhibits;
  const pin = async (pins: HearingPin[]) => {
    if (!save || !pins.length || busy) return false;
    setNotice('');
    setBusy(true);
    try {
      const result = await window.ordinDiscovery?.originalDigest?.(
        projectId,
        fileId
      );
      if (!result?.ok || !/^[\da-f]{64}$/.test(result.value)) throw new Error();
      const now = Date.now();
      save(
        projectId,
        pins.map(item => ({
          ...item,
          id: fileId + '|' + item.locator,
          fileId,
          status: 'proposed',
          digest: result.value,
          pinnedAt: now,
          updatedAt: now,
        }))
      );
      setNotice('Saved to the hearing list in Review.');
      return true;
    } catch {
      setNotice('Unable to verify this original. Check the file in Files.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    available: !!save && !!window.ordinDiscovery?.originalDigest,
    pin,
    busy,
    notice,
  };
}

export function PinHearingPage({
  projectId,
  fileId,
  page,
}: {
  projectId: string;
  fileId: string;
  page: number;
}) {
  const { available, pin, busy, notice } = useHearingPin(projectId, fileId);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setShow(false), 4000);
    return () => clearTimeout(timer);
  }, [show]);
  if (!available) return null;
  return (
    <button
      className="o-btn"
      type="button"
      data-size="sm"
      title={show ? notice : 'Add this page to the hearing list in Review'}
      aria-label={show ? notice : 'Add page ' + page + ' to hearing list'}
      disabled={busy}
      onClick={() =>
        void pin([{ locator: 'Page ' + page, label: 'Document page' }]).then(
          () => setShow(true)
        )
      }
    >
      {busy
        ? 'Saving…'
        : show
          ? notice.startsWith('Saved')
            ? 'Saved'
            : 'Check file'
          : 'Add to hearing'}
    </button>
  );
}
