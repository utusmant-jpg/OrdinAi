import { Modal } from '@affine/component/ui/modal';
import {
  recordingKind,
  type RecordingPreviewRequest,
  recordingPreviewSeconds,
  requiresRecordingPreview,
} from '@affine/electron/ordin-recordings';
import {
  neutralizeSystemMessage,
  type ResearchSource,
} from '@affine/electron/ordin-research';
import {
  ArrowRightSmallIcon,
  DoneIcon,
  ImageIcon,
  MicrophoneIcon,
  PageIcon,
  PlayIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { useDocumentDock } from '../document-dock';
import { fileKind } from '../file-kind';
import { sourceLocation } from '../sections/original-viewer';
import { useCitedFrame } from '../sections/sampled-frame';
import { plainLocator } from '../sections/source-label';
import { Still } from '../sections/visual-browser';
import { visualMoment, visualSeconds } from '../sections/visual-search';
import { isUnconfirmedSpeech } from '../speech-lead';
import type { CaseCitation, Message } from '../workspace-state';
import { discrepancyAssessments } from './discrepancies';
import { spokenOrWritten } from './evidence-locators';
import { ProposeDiscrepancyFinding } from './propose-discrepancy';
import { type ProposalContext, ProposeFinding } from './propose-finding';
import {
  caseCitationIssues,
  caseReviewIssues,
  citationGroup,
  compareCitedQuote,
  machineSource,
  quotedPhrases,
  quotesForCitation,
  quotesInOccurrenceSentence,
} from './quote-verification';

type Entry = {
  label: string;
  title: string;
  locator: string;
  text: string;
  url?: string;
  treatment?: string;
  treatmentStatus?: ResearchSource['treatmentStatus'];
  treatmentDepth?: ResearchSource['treatmentDepth'];
  bindingRank?: ResearchSource['bindingRank'];
  topics?: string[];
  holding?: string;
  pinpoints?: ResearchSource['pinpoints'];
  excerptKind?: ResearchSource['excerptKind'];
  source?: CaseCitation;
  authority?: ResearchSource;
};
const Citations = createContext<readonly Entry[]>([]);
const OpenCitation = createContext<
  (
    entry: Entry,
    trigger?: HTMLButtonElement,
    occurrence?: { text: string; start: number; end: number }
  ) => void
>(() => {});

function treatmentBadge(status: Entry['treatmentStatus']) {
  switch (status) {
    case 'good-law':
      return { tone: 'success' as const, text: 'Positive signal' };
    case 'caution':
      return { tone: 'warning' as const, text: 'Caution' };
    case 'negative':
      return { tone: 'danger' as const, text: 'Negative Treatment' };
    default:
      return { tone: 'warning' as const, text: 'Later history not checked' };
  }
}
function authorityPlainBadge(entry: Entry) {
  // A source's rank cannot establish its applicability or current validity.
  // Keep court weight in the details. A negative signal alone also cannot
  // establish that the specific proposition was overruled.
  if (entry.treatmentStatus === 'unverified' && entry.text) {
    if (entry.excerptKind === 'statute')
      return { tone: 'warning' as const, text: 'Check currency' };
    if (entry.excerptKind === 'opinion')
      return { tone: 'warning' as const, text: 'Check later history' };
    if (entry.treatment?.startsWith('Court record.'))
      return { tone: 'warning' as const, text: 'Docket entry' };
  }
  return treatmentBadge(entry.treatmentStatus);
}

function bindingRankLabel(rank: Entry['bindingRank']) {
  switch (rank) {
    case 'enacted-law':
      return 'Enacted law';
    case 'supreme-court':
      return 'U.S. Supreme Court authority';
    case 'selected-court':
      return 'Selected-court authority';
    case 'home-jurisdiction':
      return 'Home-jurisdiction authority';
    case 'persuasive-court':
      return 'Persuasive-court authority';
    default:
      return 'Court weight unverified';
  }
}
function treatmentDepthLabel(depth: Entry['treatmentDepth']) {
  return depth
    ? 'Depth ' +
        depth +
        '/4' +
        (depth === 4
          ? ' · examined'
          : depth === 3
            ? ' · discussed'
            : depth === 2
              ? ' · cited'
              : ' · mentioned')
    : '';
}

function citationLabels(text: string) {
  return [
    ...new Set(
      [...text.matchAll(citationGroup)].flatMap(group =>
        [
          ...group[0].matchAll(
            /(?:\b[SR][1-9]\d{0,2}\b|\bE:[A-Za-z0-9][A-Za-z0-9-]{0,100}\b|\bA:[A-Za-z0-9][A-Za-z0-9-]{1,100})/g
          ),
        ].map(match => match[0])
      )
    ),
  ];
}
function clockTimes(text: string) {
  return [
    ...text.matchAll(
      /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/g
    ),
  ].map(
    match =>
      Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  );
}
function clock(seconds: number) {
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const sec = String(whole % 60).padStart(2, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
}
/**
 * Where to look, as short as a lawyer would say it: "Page 2", "0:31" or
 * "0:14 to 0:18". The stored locator also records how the text was read;
 * that stays in the source details.
 */
export function shortWhere(locator: string) {
  const plain = plainLocator(locator);
  const page = /\bpages?\s+(\d+)(?:\s*[–-]\s*(\d+))?/i.exec(plain);
  if (page) return page[2] ? `Pages ${page[1]}–${page[2]}` : `Page ${page[1]}`;
  const times = clockTimes(plain);
  if (times.length > 1 && times[1] > times[0]) {
    if (times[1] - times[0] < 1) {
      const exact = (s: number) => clock(s) + (s % 1).toFixed(3).slice(1);
      return exact(times[0]) + ' to ' + exact(times[1]);
    }
    return clock(times[0]) + ' to ' + clock(times[1]);
  }
  if (times.length) return clock(times[0]);
  if (/^file name$/i.test(plain)) return '';
  const first = plain.split(/\s+·\s+/)[0];
  return first.length <= 28 ? first : '';
}
/** A file's name without its extension, for the small citation chip. */
function chipName(title: string) {
  return title.replace(/\.[A-Za-z0-9]{2,5}$/, '');
}
function KindIcon({ name, authority }: { name: string; authority?: boolean }) {
  if (authority) return <AuthorityGlyph />;
  const kind = evidenceKind(name);
  return kind === 'video' ? (
    <PlayIcon />
  ) : kind === 'audio' ? (
    <MicrophoneIcon />
  ) : kind === 'image' ? (
    <ImageIcon />
  ) : (
    <PageIcon />
  );
}
// What the wording comparison found, in everyday words.
function plainWording(result: string): {
  text: string;
  tone?: 'success' | 'warning';
} {
  switch (result) {
    case 'Exact wording match':
      return { text: 'Matches the file word for word', tone: 'success' };
    case 'Matches after normalizing whitespace':
      return { text: 'Matches the file', tone: 'success' };
    case 'Wording not found in cited passage':
      return {
        text: 'Differs from the file. Check the original.',
        tone: 'warning',
      };
    case 'No saved passage available for comparison':
      return { text: 'Nothing was saved to compare with', tone: 'warning' };
    default:
      return { text: result, tone: 'warning' };
  }
}

function requestedTimes(request: string | undefined) {
  if (!request) return [];
  const bare = [
    ...request.matchAll(
      /\b(?:at\s+)?(\d{1,4}(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b/gi
    ),
  ].map(match => Number(match[1]));
  return [...new Set([...clockTimes(request), ...bare])];
}
/**
 * A Westlaw topic path ("78 Civil Rights › 78III Federal Remedies in General
 * › 78k1376(2) Good faith and reasonableness…") as a short chip: the topic and
 * its most specific point, without key-number codes. The full path stays in
 * the tooltip and in the opened case.
 */
export function topicChips(topics: string[], limit = 3) {
  const plain = (part: string) =>
    part.replace(/^\d+[A-Z]*(?:k[\d.()]+)?[A-Z]*\s+/, '').trim();
  const seen = new Set<string>();
  const chips: { label: string; title: string }[] = [];
  for (const topic of topics) {
    const parts = topic
      .split(/\s*›\s*/)
      .map(plain)
      .filter(Boolean);
    if (!parts.length) continue;
    const label =
      parts.length > 1 ? parts[0] + ' › ' + parts[parts.length - 1] : parts[0];
    if (seen.has(label)) continue;
    seen.add(label);
    chips.push({ label, title: topic });
    if (chips.length >= limit) break;
  }
  return chips;
}

function locatorCoversTime(locator: string, target: number) {
  const times = clockTimes(locator);
  if (times.some(value => Math.abs(value - target) <= 0.51)) return true;
  return (
    times.length > 1 && target >= times[0] - 0.51 && target <= times[1] + 0.51
  );
}
function requestedFileMatch(request: string | undefined, entry: Entry) {
  if (!request || !entry.source) return false;
  const prompt = request.toLowerCase();
  const name = entry.title.toLowerCase();
  if (prompt.includes(name)) return true;
  const stem = name.replace(/\.[a-z\d]+$/i, '');
  if (
    /\.(?:mp4|mov|mkv|webm|avi|wav|mp3|m4a|png|jpe?g|webp|pdf)\b/i.test(
      prompt
    ) &&
    stem.length >= 4 &&
    prompt.includes(stem)
  )
    return true;
  const exhibitNumbers = [
    ...prompt.matchAll(/\b(?:exhibit|ex)\s*-?\s*(\d+)\b/g),
  ].map(match => match[1]);
  const normalizedName = name.replace(/[^a-z\d]/g, '');
  return exhibitNumbers.some(number =>
    normalizedName.includes('exhibit' + number)
  );
}
function preciseEvidenceEntries(
  entries: Entry[],
  replyText: string,
  displayRequest: string | undefined
) {
  const labels = new Set(citationLabels(replyText));
  let candidates = entries.filter(
    entry => entry.source && labels.has(entry.label)
  );
  const named = candidates.filter(entry =>
    requestedFileMatch(displayRequest, entry)
  );
  if (named.length) candidates = named;
  const times = requestedTimes(displayRequest);
  if (times.length) {
    // A clock time in the question is only a media constraint when some
    // candidate locator carries one; otherwise it is ordinary prose (a
    // meeting time in a document) and must not hide the citation.
    const timed = candidates.filter(entry =>
      times.some(target => locatorCoversTime(entry.locator, target))
    );
    if (timed.length) return timed.slice(0, 4);
    // When nothing covers the requested moment, timed entries are misleading
    // and drop out — but untimed document citations are not time-constrained
    // and still fall through to quote/citation selection.
    const untimed = candidates.filter(
      entry => clockTimes(entry.locator).length === 0
    );
    if (!untimed.length) return [];
    candidates = untimed;
  }
  // A visual result is a set of originals, not a single best passage. Keep
  // distinct timestamps, but collapse repeated citations of the same view.
  const visuals = candidates.filter(
    entry =>
      evidenceKind(entry.title) === 'image' ||
      (recordingKind(entry.title) === 'video' &&
        visualSeconds(entry.locator) !== undefined)
  );
  if (
    visuals.length &&
    (visuals.length === candidates.length ||
      /\b(?:photos?|images?|pictures?|frames?|stills?)\b/i.test(
        displayRequest ?? ''
      ))
  ) {
    const seen = new Set<string>();
    return visuals.filter(entry => {
      if (!entry.source) return false;
      const key = visualMoment(
        entry.source.sourceId,
        visualSeconds(entry.locator),
        entry.locator
      );
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const quoted = candidates.filter(
    entry => quotesForCitation(replyText, entry.label).length > 0
  );
  if (quoted.length) return quoted.slice(0, 4);
  const first = citationLabels(replyText)[0];
  const direct = first ? candidates.filter(entry => entry.label === first) : [];
  return (direct.length ? direct : []).slice(0, 4);
}

function evidenceKind(name: string) {
  if (/\.pdf$/i.test(name)) return 'pdf' as const;
  if (fileKind(name) === 'Image') return 'image' as const;
  return recordingKind(name);
}
function RegionOverlay({
  region,
}: {
  region: NonNullable<CaseCitation['visualRegion']>;
}) {
  return (
    <div
      aria-hidden="true"
      className="ordin-evidence-region"
      style={{
        left: region.x * 100 + '%',
        top: region.y * 100 + '%',
        width: region.width * 100 + '%',
        height: region.height * 100 + '%',
      }}
    />
  );
}
function normalizedRange(text: string, quote: string) {
  const starts: number[] = [],
    ends: number[] = [];
  let normalized = '',
    pendingSpace = false,
    index = 0;
  for (const char of text) {
    const first = index;
    index += char.length;
    if (/\s/u.test(char)) {
      pendingSpace = normalized.length > 0;
      continue;
    }
    if (pendingSpace) {
      normalized += ' ';
      starts.push(first);
      ends.push(first);
      pendingSpace = false;
    }
    const lower = char.toLowerCase();
    normalized += lower;
    starts.push(...Array.from({ length: lower.length }, () => first));
    ends.push(...Array.from({ length: lower.length }, () => index));
  }
  const wanted = quote.replace(/\s+/gu, ' ').trim().toLowerCase();
  if (!wanted) return;
  // Word-aligned only: a partial-word substring is not the quoted wording
  // (compareQuote rejects the same mismatch when verifying citations).
  const wordChar = /[\p{L}\p{N}]/u;
  for (
    let at = normalized.indexOf(wanted);
    at >= 0;
    at = normalized.indexOf(wanted, at + 1)
  ) {
    const before = at === 0 ? ' ' : normalized[at - 1];
    const afterIndex = at + wanted.length;
    const after =
      afterIndex >= normalized.length ? ' ' : normalized[afterIndex];
    if (wordChar.test(before) || wordChar.test(after)) continue;
    const start = starts[at];
    const end = ends[afterIndex - 1];
    return start === undefined || end === undefined
      ? undefined
      : { start, end };
  }
  return;
}

function HighlightedPassage({
  entry,
  replyText,
}: {
  entry: Entry;
  replyText?: string;
}) {
  // The citation's own quotes take priority: a longer quote belonging to
  // another citation must not win the highlight inside this passage.
  const own = replyText ? quotesForCitation(replyText, entry.label) : [];
  const others = replyText
    ? quotedPhrases(replyText).filter(phrase => !own.includes(phrase))
    : [];
  let range: { start: number; end: number } | undefined;
  for (const quote of [...new Set(own)].sort((a, b) => b.length - a.length)) {
    range = normalizedRange(entry.text, quote);
    if (range) break;
  }
  if (!range)
    for (const quote of [...new Set(others)].sort(
      (a, b) => b.length - a.length
    )) {
      range = normalizedRange(entry.text, quote);
      if (range) break;
    }
  // The machine-transcription provenance prefix is indexing metadata, not
  // spoken words: the expanded player shows the words themselves while the
  // source details keep full provenance.
  const display = entry.text.replace(
    /^\s*(?:Local )?Machine transcript \((?:verify against original|test)\):\s*/i,
    ''
  );
  const skipped = entry.text.length - display.length;
  const shift = (offset: number) => Math.max(0, offset - skipped);
  const displayRange = range
    ? { start: shift(range.start), end: shift(range.end) }
    : undefined;
  return (
    <blockquote className="ordin-evidence-passage">
      {displayRange ? display.slice(0, displayRange.start) : display}
      {displayRange && (
        <mark>{display.slice(displayRange.start, displayRange.end)}</mark>
      )}
      {displayRange && display.slice(displayRange.end)}
    </blockquote>
  );
}
function PdfEvidencePreview({
  projectId,
  fileId,
  page,
  title,
  region,
}: {
  projectId: string;
  fileId: string;
  page: number;
  title: string;
  region?: CaseCitation['visualRegion'];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [preview, setPreview] = useState<{
    width: number;
    height: number;
    rgba: Uint8Array;
  }>();
  useEffect(() => {
    let active = true;
    setPreview(undefined);
    const read = window.ordinDiscovery?.pdfPage;
    if (!read) return;
    void read(projectId, fileId, page)
      .then(result => {
        if (active && result.ok) setPreview(result.value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, fileId, page]);
  useEffect(() => {
    if (!preview || !canvas.current) return;
    const context = canvas.current.getContext('2d');
    if (!context || typeof ImageData === 'undefined') return;
    context.putImageData(
      new ImageData(
        new Uint8ClampedArray(preview.rgba),
        preview.width,
        preview.height
      ),
      0,
      0
    );
  }, [preview]);
  if (!preview) return null;
  return (
    <div className="ordin-evidence-visual">
      <canvas
        ref={canvas}
        width={preview.width}
        height={preview.height}
        aria-label={'PDF page preview: ' + title}
      />
      {region && <RegionOverlay region={region} />}
    </div>
  );
}

function hasClockTime(locator: string) {
  return /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/.test(
    locator
  );
}

function mediaClocks(locator: string) {
  return [
    ...locator.matchAll(
      /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/g
    ),
  ].map(
    match =>
      Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  );
}
function mediaEnd(locator: string, initial: number) {
  return mediaClocks(locator).find(value => value > initial + 0.001);
}
function mediaFragment(
  locator: string,
  initial: number,
  previewStart?: number
) {
  // Compatibility leases already start at zero. Seeking them to exactly zero
  // can move Chromium past the first frame; bounded playback enforces the end.
  if (previewStart !== undefined && initial === 0) return '';
  const end = mediaEnd(locator, previewStart ?? initial);
  return (
    '#t=' +
    initial.toFixed(Number.isInteger(initial * 1000) ? 3 : 6) +
    (end === undefined
      ? ''
      : ',' +
        (previewStart === undefined ? end : end - previewStart).toFixed(3))
  );
}
function useBoundedPlayback(
  element: HTMLMediaElement | null,
  start: number,
  end: number | undefined
) {
  useEffect(() => {
    if (!element || end === undefined || end <= start) return;
    let restarting = false;
    let frame = 0;
    const clampToStart = () => {
      if (Math.abs(element.currentTime - start) > 0.005)
        element.currentTime = start;
    };
    const clampToEnd = () => {
      if (Math.abs(element.currentTime - end) > 0.005)
        element.currentTime = end;
    };
    const enforce = () => {
      if (!element.paused && element.currentTime >= end - 0.025) {
        element.pause();
        clampToEnd();
      }
      frame = requestAnimationFrame(enforce);
    };
    const restart = () => {
      if (restarting || element.currentTime < end - 0.03) return;
      restarting = true;
      element.pause();
      clampToStart();
      const done = () => {
        restarting = false;
      };
      element.play().then(done, done);
    };
    const clampSeek = () => {
      if (restarting) return;
      if (element.currentTime < start - 0.05) clampToStart();
      else if (element.currentTime > end + 0.04) {
        element.pause();
        clampToEnd();
      }
    };
    const initialize = () => {
      if (
        element.currentTime < start - 0.005 ||
        element.currentTime > end + 0.04
      )
        element.currentTime = start;
    };
    element.addEventListener('loadedmetadata', initialize);
    element.addEventListener('play', restart);
    element.addEventListener('seeked', clampSeek);
    initialize();
    frame = requestAnimationFrame(enforce);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('loadedmetadata', initialize);
      element.removeEventListener('play', restart);
      element.removeEventListener('seeked', clampSeek);
    };
  }, [end, element, start]);
}

type CitationPreviewLease = {
  playing: boolean;
  close: () => void;
  evict: () => void;
};
// Citations share only part of the desktop preview pool so the original
// viewer and courtroom presentation retain room. Idle citation leases are
// least-recently-used; a lease whose media element is playing is protected.
const citationPreviewLeaseLimit = 4;
const citationPreviewLeases = new Map<string, CitationPreviewLease>();

function evictOldestIdleCitationLease() {
  for (const [id, lease] of citationPreviewLeases) {
    if (lease.playing) continue;
    citationPreviewLeases.delete(id);
    lease.evict();
    lease.close();
    return true;
  }
  return false;
}
function registerCitationPreviewLease(
  id: string,
  lease: Omit<CitationPreviewLease, 'playing'>
) {
  citationPreviewLeases.set(id, { ...lease, playing: false });
  while (citationPreviewLeases.size > citationPreviewLeaseLimit)
    if (!evictOldestIdleCitationLease()) break;
}
function releaseCitationPreviewLease(id: string) {
  const lease = citationPreviewLeases.get(id);
  if (!lease) return;
  citationPreviewLeases.delete(id);
  lease.close();
}
function setCitationPreviewLeasePlaying(id: string, playing: boolean) {
  const lease = citationPreviewLeases.get(id);
  if (!lease) return;
  lease.playing = playing;
  if (playing) {
    citationPreviewLeases.delete(id);
    citationPreviewLeases.set(id, lease);
  }
}
async function openCitationPreview(
  api: NonNullable<typeof window.ordinRecordings>,
  request: RecordingPreviewRequest
) {
  if (!api.openPreview)
    return { ok: false as const, error: 'Preview unavailable.' };
  const open = api.openPreview;
  const first = await open(request);
  if (
    first.ok ||
    !/close another recording preview/i.test(first.error) ||
    !evictOldestIdleCitationLease()
  )
    return first;
  return open(request);
}

let citationAudioContext: AudioContext | undefined;
function sharedCitationAudioContext() {
  if (!citationAudioContext || citationAudioContext.state === 'closed')
    citationAudioContext = new AudioContext();
  return citationAudioContext;
}
function useSynchronizedCitationAudio(
  element: HTMLMediaElement | null,
  exact: HTMLAudioElement | null,
  start: number,
  enabled: boolean
) {
  useEffect(() => {
    if (!enabled || !element || !exact) return;
    let silence: AudioContext,
      silentGain: GainNode,
      source: MediaElementAudioSourceNode;
    try {
      // Routing the original element into WebAudio removes its compressed
      // audio from the speakers. The exact citation WAV is the audible track.
      silence = sharedCitationAudioContext();
      silentGain = silence.createGain();
      silentGain.gain.value = 0;
      source = silence.createMediaElementSource(element);
      source.connect(silentGain);
      silentGain.connect(silence.destination);
    } catch {
      return;
    }
    const resumeSilenceGraph = () => void silence.resume().catch(() => {});
    const syncVolume = () => {
      exact.volume = element.volume;
      exact.muted = element.muted;
    };
    const offsetTime = () => Math.max(0, element.currentTime - start);
    const syncTime = () => {
      const target = offsetTime();
      if (Math.abs(exact.currentTime - target) > 0.035)
        exact.currentTime = target;
    };
    const playAudio = () => {
      syncTime();
      syncVolume();
      exact.playbackRate = element.playbackRate;
      void exact.play().catch(() => {});
    };
    const pauseAudio = () => exact.pause();
    const syncRate = () => {
      exact.playbackRate = element.playbackRate;
    };
    const correctDrift = () => {
      if (
        !element.paused &&
        !exact.paused &&
        Math.abs(element.currentTime - start - exact.currentTime) > 0.12
      )
        syncTime();
    };
    element.addEventListener('play', resumeSilenceGraph);
    element.addEventListener('play', playAudio);
    element.addEventListener('pause', pauseAudio);
    element.addEventListener('seeked', syncTime);
    element.addEventListener('ratechange', syncRate);
    element.addEventListener('timeupdate', correctDrift);
    element.addEventListener('volumechange', syncVolume);
    syncVolume();
    syncTime();
    return () => {
      element.removeEventListener('play', resumeSilenceGraph);
      element.removeEventListener('play', playAudio);
      element.removeEventListener('pause', pauseAudio);
      element.removeEventListener('seeked', syncTime);
      element.removeEventListener('ratechange', syncRate);
      element.removeEventListener('timeupdate', correctDrift);
      element.removeEventListener('volumechange', syncVolume);
      exact.pause();
      source.disconnect();
      silentGain.disconnect();
    };
  }, [element, enabled, exact, start]);
}

type InlineEvidenceProps = {
  entry: Entry;
  fileName: string;
  replyText?: string;
  openOriginal: () => void;
};
const recordingFile = (name: string) => !!recordingKind(name);
function InlineEvidence(props: InlineEvidenceProps) {
  const source = props.entry.source;
  if (!source) return null;
  return (
    <InlineEvidenceSource
      key={JSON.stringify([source.projectId, source.sourceId, source.locator])}
      {...props}
      source={source}
    />
  );
}
function InlineEvidenceSource({
  entry,
  fileName,
  replyText,
  openOriginal,
  source,
}: InlineEvidenceProps & { source: CaseCitation }) {
  const [mediaTime, setMediaTime] = useState<number>();
  const [previewLease, setPreviewLease] = useState<{
    url: string;
    id: string;
  }>();
  const [exactAudio, setExactAudio] = useState<{ url: string; id: string }>();
  const [exactAudioReady, setExactAudioReady] = useState(false);
  const [directAudioPresence, setDirectAudioPresence] = useState<
    'unknown' | 'audible' | 'silent' | 'unavailable'
  >('unknown');
  const [exactAudioFailed, setExactAudioFailed] = useState(false);
  const [playbackPreparationRequested, setPlaybackPreparationRequested] =
    useState(false);
  const [playAfterPreparation, setPlayAfterPreparation] = useState(false);
  const [compatibilityPreviewFailed, setCompatibilityPreviewFailed] =
    useState(false);
  const [mediaElement, setMediaElement] = useState<HTMLMediaElement | null>(
    null
  );
  const [exactAudioElement, setExactAudioElement] =
    useState<HTMLAudioElement | null>(null);
  const bindMediaElement = useCallback(
    (node: HTMLMediaElement | null) => setMediaElement(node),
    []
  );
  const bindExactAudioElement = useCallback(
    (node: HTMLAudioElement | null) => setExactAudioElement(node),
    []
  );
  const preparePlayback = useCallback(
    () => setPlaybackPreparationRequested(true),
    []
  );
  const playCitedMedia = useCallback(() => {
    setPlayAfterPreparation(true);
    setPlaybackPreparationRequested(true);
  }, []);
  const kind = evidenceKind(fileName);
  const location = sourceLocation(entry.locator);
  const trackText = /(?:recording (?:index|gap), |· )track (\d+)/i.exec(
    entry.locator
  )?.[1];
  const track = trackText === undefined ? undefined : Number(trackText);
  const url =
    '/original/' +
    encodeURIComponent(source.projectId) +
    '/' +
    encodeURIComponent(source.sourceId) +
    '?citation=' +
    encodeURIComponent(entry.label);
  const visual = source.visualRegion;
  const timed =
    (kind === 'audio' || kind === 'video') && hasClockTime(entry.locator);
  const compatibility =
    timed && (requiresRecordingPreview(fileName) || track !== undefined);
  const sample = useCitedFrame(
    source.projectId,
    source.sourceId,
    kind === 'video' && /^Frame at \d+:/i.test(entry.locator)
      ? location.seconds
      : undefined,
    track
  );
  const citationSeconds = sample.frame
    ? compatibility
      ? Math.floor(sample.frame.at * 1e6) / 1e6
      : sample.frame.seek
    : Number(location.seconds.toFixed(3));
  const sourceEndRaw = timed
    ? mediaEnd(entry.locator, citationSeconds)
    : undefined;
  const sourceEnd =
    sourceEndRaw === undefined ? undefined : Number(sourceEndRaw.toFixed(3));
  const previewEnd =
    sourceEnd === undefined
      ? undefined
      : Number(
          Math.min(
            sourceEnd,
            citationSeconds + recordingPreviewSeconds
          ).toFixed(3)
        );
  const playbackStart = compatibility ? 0 : citationSeconds;
  const playbackEnd =
    compatibility && previewEnd !== undefined
      ? previewEnd - citationSeconds
      : sourceEnd;
  useBoundedPlayback(
    mediaElement,
    playbackStart,
    timed ? playbackEnd : undefined
  );
  const directCitation =
    timed &&
    !compatibility &&
    sourceEnd !== undefined &&
    !!window.ordinRecordings?.openPreview;
  useEffect(() => {
    if (!directCitation) return;
    const api = window.ordinRecordings;
    if (!api?.playback) {
      setDirectAudioPresence('audible');
      return;
    }
    let active = true;
    setDirectAudioPresence('unknown');
    setExactAudioFailed(false);
    void api
      .playback(source.projectId, source.sourceId)
      .then(result => {
        if (!active) return;
        if (!result.ok) {
          setDirectAudioPresence('unavailable');
          return;
        }
        setDirectAudioPresence(
          result.value.tracks.some(track => track.kind === 'audio')
            ? 'audible'
            : 'silent'
        );
      })
      .catch(() => {
        if (active) setDirectAudioPresence('unavailable');
      });
    return () => {
      active = false;
    };
  }, [directCitation, source.projectId, source.sourceId]);
  const needsExactAudio = directCitation && directAudioPresence === 'audible';
  useEffect(() => {
    if (
      !needsExactAudio ||
      previewEnd === undefined ||
      !playbackPreparationRequested
    )
      return;
    const api = window.ordinRecordings;
    if (!api?.openPreview) return;
    let active = true;
    let lease: string | undefined;
    setExactAudio(undefined);
    setExactAudioReady(false);
    setExactAudioFailed(false);
    const exactUrl =
      url +
      '&preview=' +
      citationSeconds.toFixed(3) +
      '&end=' +
      previewEnd.toFixed(3) +
      '&audio=1';
    void openCitationPreview(api, {
      projectId: source.projectId,
      fileId: source.sourceId,
      start: citationSeconds,
      end: previewEnd,
      audioOnly: true,
      warm: true,
    })
      .then(opened => {
        if (!opened.ok) {
          if (active) {
            setExactAudioFailed(true);
            setPlaybackPreparationRequested(false);
            setPlayAfterPreparation(false);
          }
          return;
        }
        lease = opened.value;
        const id = opened.value;
        if (!active) {
          void api.closePreview?.(id).catch(() => {});
          return;
        }
        registerCitationPreviewLease(id, {
          close: () => void api.closePreview?.(id).catch(() => {}),
          evict: () => {
            if (!active) return;
            setExactAudio(undefined);
            setExactAudioReady(false);
            setExactAudioFailed(false);
            setPlaybackPreparationRequested(false);
            setPlayAfterPreparation(false);
          },
        });
        if (active) setExactAudio({ url: exactUrl + '&lease=' + id, id });
      })
      .catch(() => {
        if (active) {
          setExactAudioFailed(true);
          setPlaybackPreparationRequested(false);
          setPlayAfterPreparation(false);
        }
      });
    return () => {
      active = false;
      if (lease) releaseCitationPreviewLease(lease);
    };
  }, [
    citationSeconds,
    needsExactAudio,
    playbackPreparationRequested,
    source.projectId,
    source.sourceId,
    previewEnd,
    url,
  ]);
  useSynchronizedCitationAudio(
    mediaElement,
    exactAudioElement,
    playbackStart,
    needsExactAudio && exactAudio !== undefined
  );
  const citedMediaTime = compatibility ? 0 : citationSeconds;
  const regionAtCitedMoment =
    !timed ||
    (mediaTime !== undefined && Math.abs(mediaTime - citedMediaTime) <= 0.75);
  const clipEnd = timed ? sourceEnd : undefined;
  const clipSeconds =
    compatibility && clipEnd !== undefined
      ? Number(
          Math.min(recordingPreviewSeconds, clipEnd - citationSeconds).toFixed(
            3
          )
        )
      : undefined;
  const previewUrl =
    url +
    '&preview=' +
    citationSeconds.toFixed(sample.frame ? 6 : 3) +
    (track === undefined ? '' : '&track=' + track) +
    (clipSeconds === undefined ? '' : '&seconds=' + clipSeconds.toFixed(3)) +
    (previewEnd === undefined ? '' : '&end=' + previewEnd.toFixed(3));
  useEffect(() => {
    if (!compatibility || !playbackPreparationRequested) return;
    const api = window.ordinRecordings;
    if (!api?.openPreview || !api.closePreview) return;
    let active = true;
    let opened: string | undefined;
    setCompatibilityPreviewFailed(false);
    void openCitationPreview(api, {
      projectId: source.projectId,
      fileId: source.sourceId,
      start: citationSeconds,
      ...(track === undefined ? {} : { track }),
      ...(clipSeconds === undefined ? {} : { seconds: clipSeconds }),
      ...(previewEnd === undefined ? {} : { end: previewEnd }),
      warm: true,
    })
      .then(result => {
        if (!result.ok) {
          if (active) {
            setCompatibilityPreviewFailed(true);
            setPlaybackPreparationRequested(false);
            setPlayAfterPreparation(false);
          }
          return;
        }
        opened = result.value;
        const id = result.value;
        if (!active) {
          void api.closePreview?.(id).catch(() => {});
          return;
        }
        registerCitationPreviewLease(id, {
          close: () => void api.closePreview?.(id).catch(() => {}),
          evict: () => {
            if (!active) return;
            setPreviewLease(undefined);
            setPlaybackPreparationRequested(false);
            setPlayAfterPreparation(false);
          },
        });
        if (active) setPreviewLease({ url: previewUrl, id });
      })
      .catch(() => {
        if (active) {
          setCompatibilityPreviewFailed(true);
          setPlaybackPreparationRequested(false);
          setPlayAfterPreparation(false);
        }
      });
    return () => {
      active = false;
      if (opened) releaseCitationPreviewLease(opened);
    };
  }, [
    compatibility,
    clipSeconds,
    citationSeconds,
    playbackPreparationRequested,
    previewUrl,
    previewEnd,
    source.projectId,
    source.sourceId,
    track,
  ]);
  const mediaUrl = timed
    ? compatibility
      ? previewLease?.url === previewUrl
        ? previewUrl +
          '&lease=' +
          previewLease.id +
          mediaFragment(entry.locator, 0, citationSeconds)
        : undefined
      : directCitation
        ? directAudioPresence === 'silent'
          ? url + mediaFragment(entry.locator, citationSeconds)
          : needsExactAudio && exactAudio !== undefined && !exactAudioFailed
            ? url
            : undefined
        : url + mediaFragment(entry.locator, citationSeconds)
    : url;
  const playbackLeaseId = compatibility ? previewLease?.id : exactAudio?.id;
  useEffect(() => {
    if (!mediaElement || !playbackLeaseId) return;
    const id = playbackLeaseId;
    const playing = () => setCitationPreviewLeasePlaying(id, true);
    const idle = () => setCitationPreviewLeasePlaying(id, false);
    mediaElement.addEventListener('play', playing);
    mediaElement.addEventListener('pause', idle);
    mediaElement.addEventListener('ended', idle);
    if (!mediaElement.paused && !mediaElement.ended) playing();
    return () => {
      idle();
      mediaElement.removeEventListener('play', playing);
      mediaElement.removeEventListener('pause', idle);
      mediaElement.removeEventListener('ended', idle);
    };
  }, [mediaElement, playbackLeaseId]);
  useEffect(() => {
    if (!playAfterPreparation || !mediaElement) return;
    if (needsExactAudio && !exactAudioReady) return;
    setPlayAfterPreparation(false);
    if (playbackLeaseId) setCitationPreviewLeasePlaying(playbackLeaseId, true);
    try {
      void mediaElement.play().catch(() => {
        if (playbackLeaseId)
          setCitationPreviewLeasePlaying(playbackLeaseId, false);
      });
    } catch {
      if (playbackLeaseId)
        setCitationPreviewLeasePlaying(playbackLeaseId, false);
    }
  }, [
    exactAudioReady,
    mediaElement,
    needsExactAudio,
    playAfterPreparation,
    playbackLeaseId,
  ]);
  const exactPreparationMessage =
    directAudioPresence === 'unavailable'
      ? 'Citation audio could not be checked. Open the untouched original to review this evidence.'
      : exactAudioFailed
        ? 'Exact citation audio could not be prepared. Open the untouched original to review this evidence.'
        : directAudioPresence === 'unknown'
          ? 'Checking citation audio.'
          : 'Preparing exact citation audio.';
  const preparationFailed = compatibility
    ? compatibilityPreviewFailed
    : directAudioPresence === 'unavailable' || exactAudioFailed;
  const preparationControl = preparationFailed ? (
    <p className="ordin-source-info">
      {compatibility
        ? 'Compatibility preview could not be prepared. Open the untouched original to review this evidence.'
        : exactPreparationMessage}
    </p>
  ) : (
    <>
      <button
        type="button"
        className="o-btn"
        onClick={() => {
          sample.release();
          playCitedMedia();
        }}
        onFocus={preparePlayback}
      >
        {playbackPreparationRequested
          ? 'Preparing cited playback…'
          : 'Play cited media'}
      </button>
      {playbackPreparationRequested && (
        <p className="ordin-source-info">
          {compatibility
            ? 'Preparing compatibility preview.'
            : exactPreparationMessage}
        </p>
      )}
    </>
  );
  return (
    <figure
      className="ordin-inline-evidence"
      data-evidence-kind={kind ?? 'passage'}
    >
      <figcaption>
        <strong>{entry.title}</strong>
        <span data-tnum>
          {shortWhere(entry.locator) || plainLocator(entry.locator)}
        </span>
      </figcaption>
      {exactAudio && (
        <audio
          ref={bindExactAudioElement}
          preload="auto"
          src={exactAudio.url}
          data-citation-audio="exact"
          onCanPlay={() => setExactAudioReady(true)}
          onError={() => setExactAudioFailed(true)}
          hidden
        />
      )}
      {kind === 'image' && (
        <div className="ordin-evidence-visual">
          <img
            src={url}
            loading={source.filenameMatch ? 'lazy' : undefined}
            alt={'Cited original image: ' + fileName}
          />
          {visual && <RegionOverlay region={visual} />}
        </div>
      )}
      {sample.pending && <span role="status">Opening the cited frame…</span>}
      {sample.failed && (
        <p className="ordin-source-info">
          The exact frame could not be verified.
        </p>
      )}
      {sample.active && sample.frame && (
        <div className="ordin-evidence-visual">
          <img alt={'Cited frame from ' + fileName} src={sample.frame.src} />
          {visual && <RegionOverlay region={visual} />}
        </div>
      )}
      {kind === 'video' &&
        timed &&
        !sample.pending &&
        (!mediaUrl || sample.active) &&
        preparationControl}
      {kind === 'video' && timed && mediaUrl && !sample.active && (
        <div className="ordin-evidence-visual">
          <video
            ref={bindMediaElement}
            controls={!needsExactAudio || exactAudioReady}
            preload="metadata"
            src={mediaUrl}
            aria-label={'Cited video starting at ' + entry.locator}
            onLoadedMetadata={event =>
              setMediaTime(event.currentTarget.currentTime)
            }
            onSeeked={event => setMediaTime(event.currentTarget.currentTime)}
            onTimeUpdate={event =>
              setMediaTime(event.currentTarget.currentTime)
            }
          />
          {visual && regionAtCitedMoment && <RegionOverlay region={visual} />}
        </div>
      )}
      {kind === 'audio' && timed && !mediaUrl && preparationControl}
      {kind === 'audio' && timed && mediaUrl && (
        <audio
          ref={bindMediaElement}
          controls={!needsExactAudio || exactAudioReady}
          preload="metadata"
          src={mediaUrl}
          aria-label={'Cited audio starting at ' + entry.locator}
        />
      )}
      {kind === 'pdf' && (
        <PdfEvidencePreview
          projectId={source.projectId}
          fileId={source.sourceId}
          page={location.page}
          title={fileName}
          region={visual}
        />
      )}
      {visual && (
        <p className="ordin-source-info">
          {timed
            ? 'Machine-suggested region, shown only at the cited moment. Verify it in the untouched original.'
            : 'Machine-suggested region. Verify it in the untouched original.'}
        </p>
      )}
      <HighlightedPassage entry={entry} replyText={replyText} />
      <button type="button" className="o-btn" onClick={openOriginal}>
        {source.unconfirmedSpeech
          ? 'Listen to the untouched original'
          : 'Open the untouched original at this citation'}
      </button>
    </figure>
  );
}

type CitationCheck = { tone?: 'success' | 'warning' | 'danger'; text: string };
// A categorical label for the source list and hover card. It reports only
// what the existing quote comparison or excerpt provenance already says.
function citationCheck(entry: Entry, replyText?: string): CitationCheck {
  if (!entry.source) {
    if (entry.excerptKind === 'opinion') return { text: 'Opinion preview' };
    if (entry.excerptKind === 'statute') return { text: 'Statute text' };
    if (entry.excerptKind === 'search-snippet')
      return { tone: 'warning', text: 'Short excerpt only' };
    return entry.text
      ? { tone: 'warning', text: 'Preview, not checked' }
      : { tone: 'danger', text: 'No text was found' };
  }
  if (isUnconfirmedSpeech(entry.source))
    return { tone: 'warning', text: 'Listen to check the words' };
  const quotes = replyText ? quotesForCitation(replyText, entry.label) : [];
  if (!quotes.length) return { text: '' };
  const found = quotes.every(quote =>
    /^(?:Exact wording match|Matches after normalizing whitespace)$/.test(
      compareCitedQuote(quote, entry.source ?? entry)
    )
  );
  return found
    ? { tone: 'success', text: 'Quote matches the file' }
    : { tone: 'warning', text: 'Quote differs from the file' };
}
const CitationChecks = createContext<
  (entry: Entry) => CitationCheck | undefined
>(() => undefined);

function AuthorityGlyph() {
  return (
    <svg
      className="ordin-cite-glyph"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M6 1.5v8.5M3 10h6M2 3.5h8M2 3.5 .9 6.4a1.2 1.2 0 0 0 2.2 0L2 3.5Zm8 0L8.9 6.4a1.2 1.2 0 0 0 2.2 0L10 3.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CitationCard({
  id,
  entry,
  check,
  position,
  onEnter,
  onLeave,
}: {
  id: string;
  entry: Entry;
  check?: CitationCheck;
  position: { top: number; left: number; above: boolean };
  onEnter: () => void;
  onLeave: () => void;
}) {
  const provenance = entry.source
    ? machineSource(
        entry.locator,
        entry.text,
        entry.source.unconfirmedSpeech,
        entry.source.readingState
      )
    : undefined;
  const excerpt = spokenOrWritten(entry.text);
  return createPortal(
    <div
      id={id}
      role="tooltip"
      className="ordin-citation-card"
      data-kind={entry.source ? 'evidence' : 'authority'}
      data-above={position.above || undefined}
      style={{ top: position.top, left: position.left }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="ordin-citation-card-head">
        <span className="ordin-citation-card-kind">
          {entry.source ? 'From the case files' : 'Legal source'}
        </span>
        {check?.text && (
          <span className="o-pill" data-tone={check.tone}>
            {check.text}
          </span>
        )}
      </div>
      <div className="ordin-citation-card-title">{entry.title}</div>
      {entry.locator && (
        <div className="ordin-citation-card-locator" data-tnum>
          {entry.source
            ? shortWhere(entry.locator) || plainLocator(entry.locator)
            : plainLocator(entry.locator)}
        </div>
      )}
      {excerpt && (
        <blockquote className="ordin-citation-card-excerpt">
          {excerpt}
        </blockquote>
      )}
      {provenance && (
        <div className="ordin-citation-card-note">{provenance}</div>
      )}
      <div className="ordin-citation-card-foot">
        {entry.source
          ? isUnconfirmedSpeech(entry.source)
            ? 'Click to listen to the recording at this moment'
            : 'Click to open the file at this place'
          : 'Click to read more about this source'}
      </div>
    </div>,
    document.body
  );
}

function CitationChip({
  entry,
  part,
  onOpen,
}: {
  entry: Entry;
  part: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const check = useContext(CitationChecks)(entry);
  const cardId = useId();
  const [position, setPosition] = useState<{
    top: number;
    left: number;
    above: boolean;
  }>();
  const timer = useRef<number>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = (delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 340;
      const left = Math.min(
        Math.max(8, rect.left + rect.width / 2 - width / 2),
        window.innerWidth - width - 8
      );
      const above = rect.bottom + 240 > window.innerHeight;
      setPosition({
        left,
        above,
        top: above ? rect.top - 6 : rect.bottom + 6,
      });
    }, delay);
  };
  const hide = (delay = 120) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPosition(undefined), delay);
  };
  const bracketed = part.startsWith('[');
  const where = entry.source ? shortWhere(entry.locator) : '';
  const unconfirmed = !!entry.source && isUnconfirmedSpeech(entry.source);
  const authorityBadge =
    !entry.source &&
    (entry.treatmentStatus === 'negative' ||
      entry.treatmentStatus === 'caution')
      ? authorityPlainBadge(entry)
      : undefined;
  return (
    <>
      <button
        ref={button}
        className="ordin-inline-citation"
        type="button"
        data-kind={entry.source ? 'evidence' : 'authority'}
        data-check={check?.tone}
        aria-label={
          (unconfirmed ? 'Listen to citation ' : 'Open citation ') +
          entry.label +
          ': ' +
          entry.title
        }
        aria-describedby={position ? cardId : undefined}
        onMouseEnter={() => show(250)}
        onMouseLeave={() => hide()}
        onFocus={event => {
          if (event.currentTarget.matches(':focus-visible')) show(0);
        }}
        onBlur={() => hide(0)}
        onKeyDown={event => {
          if (event.key === 'Escape' && position) {
            event.stopPropagation();
            hide(0);
          }
        }}
        onClick={event => {
          hide(0);
          onOpen(event.currentTarget);
        }}
      >
        {bracketed && <span className="ordin-cite-punct">[</span>}
        <span className="ordin-cite-icon" aria-hidden="true">
          {check?.tone === 'warning' && entry.source ? (
            <WarningIcon />
          ) : (
            <KindIcon name={entry.title} authority={!entry.source} />
          )}
        </span>
        <span className="ordin-cite-name">
          {entry.source ? chipName(entry.title) : entry.title}
        </span>
        {where && (
          <span className="ordin-cite-where" data-tnum>
            {where}
          </span>
        )}
        {authorityBadge && (
          <span
            className="ordin-cite-treatment"
            data-tone={authorityBadge.tone}
            aria-hidden="true"
          >
            {authorityBadge.text}
          </span>
        )}
        {bracketed && <span className="ordin-cite-punct">]</span>}
      </button>
      {position && (
        <CitationCard
          id={cardId}
          entry={entry}
          check={check}
          position={position}
          onEnter={() => window.clearTimeout(timer.current)}
          onLeave={() => hide()}
        />
      )}
    </>
  );
}

export function CitationText({ text }: { text: string }) {
  const entries = useContext(Citations);
  const open = useContext(OpenCitation);
  if (!entries.length || !text.includes('[')) return text;
  let offset = 0;
  return text.split(citationGroup).map((group, groupIndex) => {
    const groupStart = offset;
    offset += group.length;
    if (
      !group.startsWith('[') ||
      !/^\[(?:[SR][1-9]\d{0,2}\b|E:[A-Za-z0-9][A-Za-z0-9-]{0,100}\b|A:[A-Za-z0-9][A-Za-z0-9-]{1,100})/.test(
        group
      )
    )
      return group;
    const tokens = group.match(
      /^\[((?:[SR][1-9]\d{0,2}|E:[A-Za-z0-9][A-Za-z0-9-]{0,100}|A:[A-Za-z0-9][A-Za-z0-9-]{1,100}))\]$/
    )
      ? [group]
      : group.split(
          /(\b[SR][1-9]\d{0,2}\b|\bE:[A-Za-z0-9][A-Za-z0-9-]{0,100}\b|\bA:[A-Za-z0-9][A-Za-z0-9-]{1,100})/g
        );
    let inner = 0;
    return (
      <span key={groupIndex}>
        {tokens.map((part, index) => {
          const partStart = groupStart + inner;
          inner += part.length;
          const id = part.replace(/^\[|\]$/g, '');
          if (
            !/^(?:[SR][1-9]\d{0,2}|E:[A-Za-z0-9][A-Za-z0-9-]{0,100}|A:[A-Za-z0-9][A-Za-z0-9-]{1,100})$/.test(
              id
            )
          )
            return /^[\s[\],;]+$/.test(part) ? (
              <span key={index} className="ordin-cite-punct">
                {part}
              </span>
            ) : (
              part
            );
          const entry = entries.find(item => item.label === id);
          if (entry)
            return (
              <CitationChip
                key={index}
                entry={entry}
                part={part}
                onOpen={trigger =>
                  open(entry, trigger, {
                    text,
                    start: partStart,
                    end: partStart + part.length,
                  })
                }
              />
            );
          return (
            <span
              key={index}
              className="ordin-citation-missing"
              title="No matching source in this reply"
            >
              {part} (source unavailable)
            </span>
          );
        })}
      </span>
    );
  });
}

export function CitationView({
  sources,
  authorities,
  researchSupport,
  worksheet,
  replyText,
  checkCaseCitations,
  checkCaseReview,
  displayEvidence,
  displayRequest,
  mediaInPane = false,
  autoShow = false,
  children,
}: {
  sources?: CaseCitation[];
  authorities?: ResearchSource[];
  researchSupport?: Message['researchSupport'];
  worksheet?: ProposalContext;
  replyText?: string;
  checkCaseCitations?: boolean;
  checkCaseReview?: boolean;
  displayEvidence?: boolean;
  displayRequest?: string;
  /** Recordings asked for in chat play in the side pane, not in the reply. */
  mediaInPane?: boolean;
  /** Open the first recording shown by this reply in the side pane now. */
  autoShow?: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<Entry>();
  const reviewTrigger = useRef<HTMLButtonElement>(undefined);
  const dock = useDocumentDock();
  const [openError, setOpenError] = useState('');
  const quotations = useMemo(
    () =>
      opened && replyText ? quotesForCitation(replyText, opened.label) : [],
    [opened, replyText]
  );
  // Research summaries paraphrase the rule. Show the saved supporting
  // passages for this authority separately from literal quotation checks.
  const support = opened?.authority
    ? researchSupport?.filter(
        claim =>
          opened.label === 'R' + claim.ref &&
          claim.quote.trim() &&
          opened.text
            .replace(/\s+/g, ' ')
            .includes(claim.quote.replace(/\s+/g, ' '))
      )
    : undefined;
  const provenance = opened?.source
    ? machineSource(
        opened.locator,
        opened.text,
        opened.source.unconfirmedSpeech,
        opened.source.readingState
      )
    : undefined;
  const issues =
    checkCaseCitations && replyText && sources?.length
      ? caseCitationIssues(replyText, sources.length)
      : undefined;
  const reviewIssues =
    checkCaseReview && replyText && sources?.length
      ? caseReviewIssues(replyText, sources)
      : undefined;
  const discrepancies = useMemo(
    () =>
      checkCaseReview && replyText && sources?.length
        ? discrepancyAssessments(replyText, sources)
        : [],
    [checkCaseReview, replyText, sources]
  );
  const entries = useMemo<Entry[]>(
    () => [
      ...(sources ?? []).map((s, i) => ({
        label: s.citationId
          ? 'E:' + s.citationId
          : replyText?.includes('[E:')
            ? 'E:' + (i + 1)
            : 'S' + (i + 1),
        source: s,
        title: s.sourceName,
        locator: s.locator,
        text: s.text,
      })),
      ...(authorities ?? []).map((s, i) => ({
        label: s.referenceId ? 'A:' + s.referenceId : 'R' + (i + 1),
        title: s.title,
        locator: [
          s.citation,
          s.court,
          s.date,
          s.publisher ? neutralizeSystemMessage(s.publisher) : undefined,
          s.edition,
          s.nameOnly
            ? 'Matches the name ' + s.nameOnly + ' only'
            : s.weight === 'controlling'
              ? 'Controlling candidate'
              : s.weight === 'persuasive'
                ? 'Persuasive candidate'
                : '',
          s.nameOnly
            ? ''
            : s.posture === 'adverse'
              ? 'Potentially adverse'
              : s.posture === 'supporting'
                ? 'Favorable language'
                : '',
        ]
          .filter(Boolean)
          .join(' · '),
        text: s.excerpt ?? '',
        url: s.url,
        treatment: s.treatment,
        treatmentStatus: s.treatmentStatus,
        treatmentDepth: s.treatmentDepth,
        bindingRank: s.bindingRank,
        topics: s.topics,
        holding: s.holding,
        pinpoints: s.pinpoints,
        excerptKind: s.excerptKind,
        authority: s,
      })),
    ],
    [sources, authorities, replyText]
  );
  const displayedEvidence = useMemo(
    () =>
      displayEvidence && replyText
        ? preciseEvidenceEntries(entries, replyText, displayRequest)
        : [],
    [displayEvidence, displayRequest, entries, replyText]
  );
  const review = useCallback((entry: Entry, trigger?: HTMLButtonElement) => {
    setOpenError('');
    reviewTrigger.current = trigger;
    setOpened(entry);
  }, []);
  const original = useCallback(
    (entry: Entry) => {
      const source = entry.source;
      return source && worksheet?.project.id === source.projectId
        ? worksheet.files.find(
            file =>
              file.id === source.sourceId &&
              (!source.sourceSha256 ||
                !file.sha256 ||
                source.sourceSha256 === file.sha256) &&
              file.projectId === source.projectId &&
              file.sourceStatus
          )
        : undefined;
    },
    [worksheet]
  );
  const open = useCallback(
    (
      entry: Entry,
      trigger?: HTMLButtonElement,
      occurrence?: { text: string; start: number; end: number }
    ) => {
      const file = original(entry);
      if (file && dock) {
        setOpened(undefined);
        if (entry.source?.filenameMatch && entry.locator === 'File name') {
          dock.openDocument(file, undefined, undefined, trigger);
          return;
        }
        dock.openDocument(
          file,
          entry.locator,
          {
            excerpt: entry.text,
            label: 'Citation ' + entry.label,
            provenance: machineSource(
              entry.locator,
              entry.text,
              entry.source?.unconfirmedSpeech,
              entry.source?.readingState
            ),
            wording: replyText
              ? quotesForCitation(replyText, entry.label).map(quote => ({
                  quote,
                  result: compareCitedQuote(quote, entry.source ?? entry),
                }))
              : undefined,
            pinpointQuotes: occurrence
              ? quotesInOccurrenceSentence(
                  occurrence.text,
                  occurrence.start,
                  occurrence.end
                )
              : undefined,
          },
          trigger
        );
      } else review(entry, trigger);
    },
    [dock, original, replyText, review]
  );
  // A recording counsel asked to see plays in the side pane, from the cited
  // moment, so the conversation stays readable.
  const showInPane = useCallback(
    (entry: Entry, trigger?: HTMLButtonElement) => {
      const file = original(entry);
      if (!file || !dock) return;
      dock.openDocument(
        file,
        entry.locator,
        {
          excerpt: entry.text,
          label: 'Citation ' + entry.label,
          autoplay: true,
        },
        trigger
      );
    },
    [dock, original]
  );
  // Local visual results carry no playback request. Render a still that opens
  // the original at the citation rather than auto-playing the first recording.
  const gallery =
    displayedEvidence.length > 0 &&
    displayedEvidence.every(
      entry =>
        evidenceKind(entry.title) === 'image' ||
        (recordingKind(entry.title) === 'video' &&
          visualSeconds(entry.locator) !== undefined)
    ) &&
    (displayedEvidence.length > 1 || (!displayRequest && mediaInPane));
  const autoShown = useRef(false);
  useEffect(() => {
    if (gallery || !autoShow || !mediaInPane || autoShown.current) return;
    const first = displayedEvidence.find(entry => {
      const file = original(entry);
      return file && recordingFile(file.name);
    });
    if (!first) return;
    autoShown.current = true;
    showInPane(first);
  }, [gallery, autoShow, mediaInPane, displayedEvidence, original, showInPane]);
  const openDiscrepancySource = useCallback(
    (source: CaseCitation, trigger?: HTMLButtonElement) => {
      const index = (sources ?? []).indexOf(source);
      const entry = index >= 0 ? entries[index] : undefined;
      if (entry) open(entry, trigger);
    },
    [entries, open, sources]
  );
  function openPublished() {
    const url = opened?.url;
    if (!url) return;
    if (!window.ordinResearch) {
      setOpenError('Open the displayed address in your browser.');
      return;
    }
    window.ordinResearch
      .openSource(url)
      .then(result => {
        if (!result.ok) setOpenError(result.error);
      })
      .catch(() => setOpenError('Could not open the published source.'));
  }
  const checks = useMemo(() => {
    const cache = new Map<Entry, CitationCheck>();
    return (entry: Entry) => {
      let check = cache.get(entry);
      if (!check) {
        check = citationCheck(entry, replyText);
        cache.set(entry, check);
      }
      return check;
    };
  }, [replyText]);
  const evidenceEntries = entries.filter(entry => entry.source);
  const authorityEntries = entries.filter(entry => !entry.source);
  // The answer usually cites a few of the excerpts Ordin read. Those come
  // first; the rest stay one step away so the list matches the answer.
  const citedLabels = useMemo(
    () => new Set(citationLabels(replyText ?? '')),
    [replyText]
  );
  const cited = entries.filter(entry => citedLabels.has(entry.label));
  const splitSources = cited.length > 0 && cited.length < entries.length;
  const shown = (list: Entry[]) =>
    splitSources ? list.filter(entry => citedLabels.has(entry.label)) : list;
  const others = splitSources
    ? entries.filter(entry => !citedLabels.has(entry.label))
    : [];
  const sourceCount = splitSources ? cited.length : entries.length;
  const sourceRow = (entry: Entry) => {
    const check = checks(entry);
    const where = entry.source
      ? shortWhere(entry.locator) || plainLocator(entry.locator)
      : plainLocator(entry.locator);
    const listen = !!entry.source && isUnconfirmedSpeech(entry.source);
    return (
      <div
        className="ordin-reply-source-row"
        key={entry.label}
        data-kind={entry.source ? 'evidence' : 'authority'}
      >
        <button
          type="button"
          className="ordin-reply-source-open"
          onClick={event => open(entry, event.currentTarget)}
        >
          <span className="ordin-source-marker" aria-hidden="true">
            <KindIcon name={entry.title} authority={!entry.source} />
          </span>
          <span className="ordin-reply-source-body">
            <span className="ordin-source-name">
              <strong className="o-visually-hidden">{entry.label}</strong>{' '}
              {entry.title}
            </span>{' '}
            <span className="ordin-source-locator" data-tnum>
              {where}
              {listen && ' · Audio transcript'}
            </span>
            {entry.text && (
              <span
                className="ordin-source-quote"
                aria-hidden="true"
                data-excerpt={spokenOrWritten(entry.text)}
              />
            )}
            {!!entry.topics?.length && (
              <span className="ordin-authority-topics">
                {topicChips(entry.topics).map(chip => (
                  <span key={chip.label} title={chip.title}>
                    {chip.label}
                  </span>
                ))}
              </span>
            )}
            {(check.text || !entry.source) && (
              <span className="oc-source-checks">
                {check.text && (
                  <span className="o-pill" data-tone={check.tone}>
                    {check.tone === 'success' ? (
                      <DoneIcon aria-hidden="true" />
                    ) : check.tone ? (
                      <WarningIcon aria-hidden="true" />
                    ) : null}
                    {check.text}
                  </span>
                )}
                {!entry.source && (
                  <span
                    className="o-pill"
                    data-tone={authorityPlainBadge(entry).tone}
                  >
                    {authorityPlainBadge(entry).text}
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="oc-source-go">
            {listen ? 'Listen' : 'Open'}
            <ArrowRightSmallIcon aria-hidden="true" />
          </span>
        </button>
        {entry.source && dock && original(entry) && (
          <button
            type="button"
            className="ordin-citation-review"
            aria-label={'Review citation ' + entry.label}
            title="See the saved words and check the quotes"
            onClick={event => review(entry, event.currentTarget)}
          >
            Details
          </button>
        )}
      </div>
    );
  };
  const note = (text: ReactNode) => (
    <p className="ordin-source-info oc-check-note">
      <WarningIcon aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
  return (
    <Citations.Provider value={entries}>
      <CitationChecks.Provider value={checks}>
        <OpenCitation.Provider value={open}>
          {!!reviewIssues?.speechConflicts &&
            note(
              <>
                {reviewIssues.speechConflicts === 1
                  ? 'One reported conflict cites unconfirmed speech.'
                  : reviewIssues.speechConflicts +
                    ' reported conflicts cite unconfirmed speech.'}{' '}
                These are leads, not supported discrepancies. Listen to the
                original.
              </>
            )}
          {children}
          {!!discrepancies.length && (
            <section
              className="ordin-discrepancy-review"
              aria-label="Discrepancy assessment"
            >
              <h3>Where the accounts differ</h3>
              {discrepancies.map((assessment, index) => {
                const first = assessment.first[0];
                const second = assessment.second[0];
                const title =
                  assessment.kind === 'contradiction'
                    ? 'Real factual or timeline contradiction'
                    : assessment.kind === 'clock-offset'
                      ? 'Clock offset, not a contradiction'
                      : 'Not a contradiction';
                return (
                  <article
                    key={index}
                    aria-label={title}
                    data-kind={assessment.kind}
                  >
                    <h4>{title}</h4>
                    {!!assessment.problems.length &&
                      note(
                        <>
                          Do not treat this as a verified discrepancy:{' '}
                          {assessment.problems.join('; ')}.
                        </>
                      )}
                    <div className="ordin-discrepancy-sides">
                      <section aria-label="First discrepancy citation">
                        <h5>First cited account</h5>
                        <p>{assessment.firstClaim}</p>
                        {first && (
                          <button
                            type="button"
                            className="o-btn"
                            data-size="sm"
                            onClick={event =>
                              openDiscrepancySource(first, event.currentTarget)
                            }
                          >
                            Open {first.sourceName} at{' '}
                            {plainLocator(first.locator)}
                          </button>
                        )}
                      </section>
                      <section aria-label="Second discrepancy citation">
                        <h5>Second cited account</h5>
                        <p>{assessment.secondClaim}</p>
                        {second && (
                          <button
                            type="button"
                            className="o-btn"
                            data-size="sm"
                            onClick={event =>
                              openDiscrepancySource(second, event.currentTarget)
                            }
                          >
                            Open {second.sourceName} at{' '}
                            {plainLocator(second.locator)}
                          </button>
                        )}
                      </section>
                    </div>
                    {assessment.kind !== 'contradiction' && (
                      <p>{assessment.text}</p>
                    )}
                    <div className="ordin-discrepancy-actions">
                      {assessment.promotable && worksheet && (
                        <ProposeDiscrepancyFinding
                          assessment={assessment}
                          context={worksheet}
                          openSource={openDiscrepancySource}
                        />
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          )}
          {gallery ? (
            <div
              className="ordin-evidence-gallery"
              aria-label="Cited originals"
              role="group"
            >
              {displayedEvidence.map(entry => {
                const file = original(entry);
                const source = entry.source;
                if (!file || !source) return null;
                const seconds = visualSeconds(entry.locator);
                const label =
                  file.name +
                  (seconds === undefined
                    ? ''
                    : ' · ' + plainLocator(entry.locator));
                return (
                  <button
                    key={entry.label}
                    type="button"
                    className="ord-vis-open ord-vis-cell"
                    aria-label={'Open original ' + label}
                    onClick={event => open(entry, event.currentTarget)}
                  >
                    <span className="ord-vis-thumb">
                      <Still
                        hit={{ file, source, seconds }}
                        alt={'Cited original image: ' + file.name}
                      />
                    </span>
                    <strong title={label}>
                      {file.name}
                      {seconds === undefined
                        ? ''
                        : ' · ' + shortWhere(entry.locator)}
                    </strong>
                  </button>
                );
              })}
            </div>
          ) : (
            displayedEvidence.map(entry => {
              const file = original(entry);
              if (!file) return null;
              if (mediaInPane && dock && recordingFile(file.name))
                return (
                  <p className="ordin-inline-evidence-pane" key={entry.label}>
                    <PlayIcon aria-hidden="true" />
                    <span>
                      Playing on the right: {file.name} ·{' '}
                      <span data-tnum>
                        {shortWhere(entry.locator) ||
                          plainLocator(entry.locator)}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="o-btn"
                      data-size="sm"
                      onClick={event => showInPane(entry, event.currentTarget)}
                    >
                      Play again
                    </button>
                  </p>
                );
              return (
                <InlineEvidence
                  key={entry.label}
                  entry={entry}
                  fileName={file.name}
                  replyText={replyText}
                  openOriginal={() => open(entry)}
                />
              );
            })
          )}
          {issues?.missing &&
            note(
              'This answer does not point to a place in the files. Check the details against the original files before you rely on it.'
            )}
          {!!issues?.unknown.length &&
            note(
              <>
                The answer refers to sources that Ordin did not read for it:{' '}
                {issues.unknown.join(', ')}.
              </>
            )}
          {!!reviewIssues?.unpaired &&
            note(
              <>
                {reviewIssues.unpaired === 1
                  ? 'One reported conflict lacks a different cited passage on each side.'
                  : reviewIssues.unpaired +
                    ' reported conflicts lack a different cited passage on each side.'}{' '}
                Do not treat these as supported discrepancies.
              </>
            )}
          {reviewIssues?.missingAssessment &&
            note(
              'This answer does not contain a separately cited discrepancy assessment.'
            )}
          {entries.length > 0 && (
            <details
              className="ordin-reply-sources"
              // A research reply is its list of authorities; show it at once
              // unless the reply already cites them inline.
              open={
                (evidenceEntries.length === 0 &&
                  authorityEntries.length > 0 &&
                  !/\[R\d+\]/.test(replyText ?? '')) ||
                undefined
              }
            >
              <summary>
                <span className="oc-sources-title">
                  {issues?.missing && !authorityEntries.length
                    ? 'What Ordin read'
                    : 'Sources'}{' '}
                  ({sourceCount})
                </span>
                <span className="oc-sources-hint" aria-hidden="true" />
              </summary>
              <div className="ordin-reply-source-list">
                {evidenceEntries.length > 0 && authorityEntries.length > 0 && (
                  <div className="ordin-reply-source-group" aria-hidden="true">
                    From the case files
                  </div>
                )}
                {shown(evidenceEntries).map(sourceRow)}
                {authorityEntries.length > 0 && evidenceEntries.length > 0 && (
                  <div className="ordin-reply-source-group" aria-hidden="true">
                    Legal authorities
                  </div>
                )}
                {shown(authorityEntries).map(sourceRow)}
                {others.length > 0 && (
                  <details className="oc-sources-more">
                    <summary>
                      Other text Ordin read but did not cite ({others.length})
                    </summary>
                    {others.map(sourceRow)}
                  </details>
                )}
              </div>
            </details>
          )}
          {opened && (
            <Modal
              open
              onOpenChange={v => !v && setOpened(undefined)}
              title="Source details"
              width={480}
              height="100dvh"
              animation="slideRight"
              contentWrapperClassName="ordin-inspector-drawer-wrapper"
              contentOptions={{
                className: 'ordin-inspector-drawer',
                style: { overflowY: 'auto' },
              }}
            >
              <div className="oc-cite">
                <header className="oc-cite-head">
                  <span className="ordin-source-marker" aria-hidden="true">
                    <KindIcon name={opened.title} authority={!opened.source} />
                  </span>
                  <div>
                    <h3 className="ordin-source-title">{opened.title}</h3>
                    <p className="ordin-source-info">
                      {opened.source
                        ? plainLocator(opened.locator)
                        : opened.locator}
                    </p>
                  </div>
                </header>
                {dock && original(opened) && (
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="primary"
                    onClick={() => open(opened, reviewTrigger.current)}
                  >
                    {opened.source && isUnconfirmedSpeech(opened.source)
                      ? 'Listen at this place'
                      : 'Open the file at this place'}
                  </button>
                )}
                {provenance && note(provenance)}
                {!!support?.length && (
                  <section
                    className="ordin-quotation-checks"
                    aria-label="Supporting passages from this source"
                  >
                    <h4>Supporting passages</h4>
                    <ul>
                      {support.map((claim, index) => (
                        <li key={index}>
                          <div>
                            <strong>{claim.text}</strong>
                          </div>
                          <q>{claim.quote}</q>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {(opened.text || opened.url) && (
                  <section className="oc-cite-section">
                    <h4>
                      {opened.source
                        ? 'What Ordin saved from the file'
                        : opened.excerptKind === 'opinion'
                          ? 'Opinion excerpt'
                          : opened.excerptKind === 'search-snippet'
                            ? 'Search result excerpt'
                            : opened.excerptKind === 'statute'
                              ? 'Statutory text from the published edition'
                              : opened.text
                                ? 'Saved preview'
                                : 'No source text was retrieved.'}
                    </h4>
                    {opened.text && (
                      <blockquote className="ordin-source-excerpt">
                        {opened.text}
                      </blockquote>
                    )}
                  </section>
                )}
                {quotations.length > 0 && (
                  <section
                    aria-label="Quotation wording checks"
                    className="ordin-quotation-checks"
                  >
                    <h4>Quotes in this answer</h4>
                    <ul>
                      {quotations.map(quote => {
                        const result = plainWording(
                          compareCitedQuote(quote, opened.source ?? opened)
                        );
                        return (
                          <li key={quote} data-tone={result.tone}>
                            <q>{quote}</q>
                            <span>
                              {result.tone === 'success' ? (
                                <DoneIcon aria-hidden="true" />
                              ) : (
                                <WarningIcon aria-hidden="true" />
                              )}
                              {result.text}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                {replyText && !support?.length && !quotations.length && (
                  <p className="ordin-source-info">
                    No quoted wording is linked to this citation in the reply.
                  </p>
                )}
                {opened.source && worksheet && (
                  <ProposeFinding
                    key={opened.label}
                    source={opened.source}
                    context={worksheet}
                  />
                )}
                {!opened.source && (
                  <p className="ordin-source-info">
                    <span
                      className="o-pill"
                      data-tone={authorityPlainBadge(opened).tone}
                    >
                      {authorityPlainBadge(opened).text}
                    </span>{' '}
                    {bindingRankLabel(opened.bindingRank)}
                    {opened.treatmentDepth
                      ? ' · ' + treatmentDepthLabel(opened.treatmentDepth)
                      : ''}
                  </p>
                )}
                {!!opened.topics?.length && (
                  <section className="oc-cite-section">
                    <h4>Headnote and topic leads</h4>
                    <ul className="ordin-authority-topic-list">
                      {opened.topics.map(topic => (
                        <li key={topic}>{topic}</li>
                      ))}
                    </ul>
                  </section>
                )}
                {opened.holding && (
                  <section className="oc-cite-section">
                    <h4>Extracted holding</h4>
                    <p>{opened.holding}</p>
                  </section>
                )}
                {!!opened.pinpoints?.length && (
                  <section className="oc-cite-section">
                    <h4>Extracted pinpoints</h4>
                    <ul>
                      {opened.pinpoints.map(pinpoint => (
                        <li key={pinpoint.label + pinpoint.text.slice(0, 24)}>
                          <strong>{pinpoint.label}</strong>
                          {pinpoint.part === 'unverified'
                            ? ' · opinion part unverified — '
                            : ' · ' + pinpoint.part.replace('_', ' ') + ' — '}
                          {pinpoint.text}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {opened.authority?.keyCite && (
                  <section className="oc-cite-section">
                    <h4>Citator and editorial details</h4>
                    <ul>
                      {opened.authority.keyCite.flag && (
                        <li>
                          Flag:{' '}
                          {neutralizeSystemMessage(
                            opened.authority.keyCite.flag
                          )}
                        </li>
                      )}
                      {opened.authority.keyCite.negativeTreatment && (
                        <li>{opened.authority.keyCite.negativeTreatment}</li>
                      )}
                      {opened.authority.keyCite.negativeTreatmentDetail && (
                        <li>
                          Most negative treatment:{' '}
                          {opened.authority.keyCite.negativeTreatmentDetail}
                        </li>
                      )}
                      {opened.authority.keyCite.depthOfTreatment?.map(depth => (
                        <li key={depth}>Depth of treatment: {depth}</li>
                      ))}
                      {opened.authority.keyCite.citingReferenceHighlights?.map(
                        reference => (
                          <li key={reference}>Citing reference: {reference}</li>
                        )
                      )}
                      {opened.authority.keyCite.history && (
                        <li>{opened.authority.keyCite.history}</li>
                      )}
                      {opened.authority.keyCite.citingReferences && (
                        <li>{opened.authority.keyCite.citingReferences}</li>
                      )}
                      {opened.authority.keyCite.headnotes?.map(headnote => (
                        <li key={headnote}>Headnote: {headnote}</li>
                      ))}
                      {opened.authority.keyCite.keyNumbers?.map(keyNumber => (
                        <li key={keyNumber}>Key Number: {keyNumber}</li>
                      ))}
                    </ul>
                  </section>
                )}
                {opened.treatment && (
                  <p>{neutralizeSystemMessage(opened.treatment)}</p>
                )}
                {opened.url && (
                  <>
                    <details className="ordin-citation-technical-details">
                      <summary>Web address</summary>
                      <p className="ordin-source-url">{opened.url}</p>
                    </details>
                    <button
                      type="button"
                      className="o-btn"
                      onClick={openPublished}
                    >
                      Open published source
                    </button>
                  </>
                )}
                {openError && <p role="alert">{openError}</p>}
              </div>
            </Modal>
          )}
        </OpenCitation.Provider>
      </CitationChecks.Provider>
    </Citations.Provider>
  );
}
