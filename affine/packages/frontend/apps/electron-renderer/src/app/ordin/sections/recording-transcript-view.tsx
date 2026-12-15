import './recording-panels.css';

import type { DiscoveryPassage } from '@affine/electron/ordin-discovery';
import {
  ArrowDownSmallIcon,
  ArrowUpSmallIcon,
  CloseIcon,
  InformationIcon,
  MicrophoneIcon,
  SearchIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { EmptyState, Meter, SegTabs } from '../ui/kit';
import type { LibraryFile } from '../workspace-state';
import type { CaseMoment, CaseMomentFilter } from './case-moments';
import { momentsShown } from './case-moments';
import { CaseMoments } from './case-moments-view';
import { hearingClips, useHearingPin } from './hearing-selection';
import {
  plainClock,
  PlayerShortcuts,
  ToolSection,
  usePopover,
} from './media-transport';
import { RecordingAlignment } from './recording-alignment';
import { RecordingIndex } from './recording-index';
import {
  currentWording,
  rankedSpeakers,
  referenceKey,
  type SpeakerReference,
  speakerReferences,
} from './recording-speaker-links';
import {
  machineVoice,
  readWorkingTranscript,
  reviewedCues,
  saveWorkingTranscriptCue,
  transcriptChanged,
  type TranscriptCue,
  voiceDirectory,
  type WorkingTranscriptCue,
} from './recording-transcript';

/** The exact clock used in citations and saved transcripts. */
export function transcriptClock(seconds: number) {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const s = Math.floor(ms / 1000);
  return (
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map(n => String(n).padStart(2, '0'))
      .join(':') + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
  );
}

function activeCue(cues: TranscriptCue[], elapsed: number) {
  return cues.find(
    cue => elapsed >= cue.start - 0.2 && elapsed <= cue.end + 0.35
  );
}

/** Words the transcriber itself marks as hard to hear. */
const hardToHear =
  /[[(]\s*(?:inaudible|unclear|unintelligible|indiscernible|crosstalk|cross-talk|overlapping)[^\])]*[\])]/i;

/** How far along Ordin is in writing this recording down. */
type Listening = {
  done: number;
  total: number;
  running: boolean;
};

function marked(text: string, query: string): ReactNode {
  if (!query) return text;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  for (;;) {
    const at = lower.indexOf(query, from);
    if (at < 0) break;
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<mark key={at}>{text.slice(at, at + query.length)}</mark>);
    from = at + query.length;
  }
  if (!parts.length) return text;
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** Bring a line into view under the pinned find bar, inside its own pane. */
function reveal(row: HTMLElement | null, bar: HTMLElement | null) {
  if (!row || row.offsetParent === null) return;
  const scroller = row.closest<HTMLElement>('.rec-pane');
  if (!scroller?.scrollTo) {
    row.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  const pane = scroller.getBoundingClientRect();
  const line = row.getBoundingClientRect();
  const head = (bar?.getBoundingClientRect().height ?? 0) + 10;
  if (line.top >= pane.top + head && line.bottom <= pane.bottom - 12) return;
  scroller.scrollTo({
    top: scroller.scrollTop + line.top - pane.top - head,
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
  });
}

export function RecordingTranscript({
  projectId,
  fileId,
  fileName,
  originalSha256,
  elapsed,
  duration,
  mediaOrigin,
  preferredTrack,
  jump,
  clipExport = true,
  toolsHost,
  onOpenTools,
}: {
  projectId: string;
  fileId: string;
  /** Names the saved or copied transcript. */
  fileName?: string;
  originalSha256?: string;
  elapsed: number;
  duration?: number;
  mediaOrigin: number;
  preferredTrack?: number;
  jump: (seconds: number, continuePlaying?: boolean) => void;
  /** Offers "Save a clip" among the transcript's tools. */
  clipExport?: boolean;
  /**
   * Where the occasional tools (repeat a line, save a clip) are shown. Leave
   * it out to show them under the transcript; `null` waits for the place.
   */
  toolsHost?: HTMLElement | null;
  /** Opens the place where a recording can be written down. */
  onOpenTools?: () => void;
  /** Playback speed lives in the player's controls. */
  rate?: number;
  setRate?: (rate: number) => void;
}) {
  const [passages, setPassages] = useState<DiscoveryPassage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [listening, setListening] = useState<Listening | null>();
  const [working, setWorking] = useState<Record<string, WorkingTranscriptCue>>(
    () => readWorkingTranscript(projectId, fileId)
  );
  const [search, setSearch] = useState('');
  const [found, setFound] = useState(0);
  const [follow, setFollow] = useState(true);
  const [naming, setNaming] = useState(false);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState('');
  const hearing = useHearingPin(projectId, fileId);
  const [picks, setPicks] = useState<Set<string>>(new Set());
  const [context, setContext] = useState(3);
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [labelVoice, setLabelVoice] = useState(false);
  const [speakerChoice, setSpeakerChoice] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [directory, setDirectory] = useState(
    new Map<string, SpeakerReference>()
  );
  const labelsId = useId();
  const [lookingUp, setLookingUp] = useState(false);
  const [referenceRevision, refreshReferences] = useState(0);
  const [saveError, setSaveError] = useState('');
  const [translation, setTranslation] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [loop, setLoop] = useState(false);
  const [clipStatus, setClipStatus] = useState('');
  const [manualIn, setManualIn] = useState('0');
  const [manualOut, setManualOut] = useState<string>();
  const clipOut =
    manualOut ?? (duration === undefined ? '' : String(Math.min(10, duration)));
  const [enhanced, setEnhanced] = useState(false);
  const activeRef = useRef<HTMLLIElement>(null);
  const foundRef = useRef<HTMLLIElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const more = usePopover();
  const [reload, setReload] = useState(0);
  const heard = useRef<number | undefined>(undefined);
  useEffect(() => {
    setPicks(new Set());
    setPassages([]);
    setLoaded(false);
    setWorking(readWorkingTranscript(projectId, fileId));
  }, [projectId, fileId]);
  useEffect(() => {
    let live = true;
    const request = window.ordinDiscovery?.read?.(projectId, fileId);
    if (!request) {
      setLoaded(true);
      return;
    }
    void request
      .then(result => {
        if (
          live &&
          result.ok &&
          result.value.id === fileId &&
          result.value.projectId === projectId
        )
          setPassages(result.value.passages);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [projectId, fileId, reload]);
  // Ask how far the listening has got, and keep asking while it runs so new
  // lines appear without reopening the recording.
  useEffect(() => {
    let live = true;
    let timer = 0;
    const ask = async () => {
      const result = await window.ordinRecordings?.state?.(projectId, fileId);
      if (!live || !result) return;
      if (!result.ok) {
        setListening(null);
        return;
      }
      const state = result.value;
      if (
        state &&
        heard.current !== undefined &&
        heard.current !== state.audioDone
      )
        setReload(value => value + 1);
      heard.current = state?.audioDone;
      setListening(
        state
          ? {
              done: state.audioDone,
              total: state.audioTotal,
              running: !!state.running,
            }
          : null
      );
      if (state?.running) timer = window.setTimeout(run, 2500);
    };
    const run = () => {
      void ask().catch(() => {});
    };
    run();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [projectId, fileId]);
  const cues = useMemo(
    () => reviewedCues(passages, projectId, fileId, originalSha256, working),
    [passages, projectId, fileId, originalSha256, working]
  );
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (
        event as CustomEvent<{ projectId: string; fileId: string }>
      ).detail;
      if (detail?.projectId !== projectId) return;
      if (detail.fileId === fileId)
        setWorking(readWorkingTranscript(projectId, fileId));
      else refreshReferences(value => value + 1);
    };
    window.addEventListener(transcriptChanged, changed);
    return () => window.removeEventListener(transcriptChanged, changed);
  }, [projectId, fileId]);
  useEffect(() => {
    const controller = new AbortController();
    const linked = new Set(
      Object.values(working).flatMap(row =>
        row.speakerLink ? [row.speakerLink.fileId] : []
      )
    );
    setDirectory(new Map());
    setLookingUp(false);
    if (!window.ordinDiscovery?.list || (!editing && !linked.size)) return;
    setLookingUp(true);
    void speakerReferences(
      window.ordinDiscovery,
      projectId,
      fileId,
      editing ? undefined : linked,
      controller.signal
    )
      .then(options => {
        if (!controller.signal.aborted) setDirectory(options);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLookingUp(false);
      });
    return () => controller.abort();
  }, [projectId, fileId, editing, working, referenceRevision]);
  const linkedSpeaker = (row?: WorkingTranscriptCue) =>
    row?.speakerLink ? directory.get(referenceKey(row.speakerLink)) : undefined;
  const selected = directory.get(speakerChoice);
  const candidates = useMemo(
    () => rankedSpeakers(directory, cues, editing, draft),
    [directory, cues, editing, draft]
  );
  // Local labels are conveniences for counsel. They never assign an
  // identity to another passage automatically.
  const labels = useMemo(() => {
    const groups = new Map<string, number>();
    for (const cue of cues) {
      const label = currentWording(
        working[cue.key],
        cue.originalText,
        originalSha256
      )?.speaker;
      if (label) groups.set(label, (groups.get(label) ?? 0) + 1);
    }
    return [...groups];
  }, [cues, working, originalSha256]);
  const speakers = useMemo(
    () => voiceDirectory(projectId, fileId, originalSha256, cues, working),
    [projectId, fileId, cues, working, originalSha256]
  );
  const voiceNames = speakers.names;
  const [speakerError, setSpeakerError] = useState('');
  function editVoices(update: () => void) {
    try {
      update();
      setSpeakerError('');
    } catch {
      setSpeakerError(
        'Ordin could not save the speaker names on this computer.'
      );
    }
  }
  const active = activeCue(cues, elapsed);
  const query = search.trim().toLowerCase();
  useEffect(() => {
    if (follow && !query) reveal(activeRef.current, bar.current);
  }, [active?.key, follow, query]);
  useEffect(() => {
    if (loop && active && elapsed > active.end + 0.15) jump(active.start, true);
  }, [loop, active, elapsed, jump]);

  // What each line shows: who is speaking, the words, and whether to check it.
  const lines = cues.map(cue => {
    const reviewed = currentWording(
      working[cue.key],
      cue.originalText,
      originalSha256
    );
    const peer = linkedSpeaker(reviewed);
    const voice = machineVoice(cue);
    const entry = voice && voiceNames.get(voice.id);
    const own = !reviewed?.labelTrackSpeaker && reviewed?.speaker;
    const label =
      own ||
      (entry && entry.name !== voice?.label ? entry.name : voice?.label) ||
      '';
    const wording = reviewed?.reviewedText ?? cue.text;
    const text =
      voice && wording.startsWith(voice.prefix)
        ? wording.slice(voice.prefix.length)
        : wording;
    return {
      cue,
      reviewed,
      peer,
      voice,
      entry,
      label,
      // A machine guess that two voices are one person, not yet confirmed.
      guessed: !own && !!entry?.auto,
      text,
    };
  });
  const matches = query
    ? lines.filter(
        line =>
          line.text.toLowerCase().includes(query) ||
          line.cue.originalText.toLowerCase().includes(query) ||
          line.reviewed?.speaker?.toLowerCase().includes(query) ||
          line.entry?.name.toLowerCase().includes(query) ||
          line.peer?.label.toLowerCase().includes(query)
      )
    : [];
  const matchKeys = new Set(matches.map(line => line.cue.key));
  const foundAt = matches.length ? Math.min(found, matches.length - 1) : 0;
  const foundKey = matches[foundAt]?.cue.key;
  useEffect(() => {
    if (foundKey) reveal(foundRef.current, bar.current);
  }, [foundKey]);
  const step = (by: number) => {
    if (matches.length)
      setFound((foundAt + by + matches.length) % matches.length);
  };

  const chosen = useMemo(
    () => cues.filter(cue => picks.has(cue.key)),
    [picks, cues]
  );
  const pins = useMemo(
    () => hearingClips(chosen, duration ?? 0, context, preferredTrack),
    [chosen, duration, context, preferredTrack]
  );
  const pickMode = hearing.available && (picking || chosen.length > 0);
  const stopPicking = () => {
    setPicks(new Set());
    setPicking(false);
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const title = fileName ?? 'Recording';
  const written = () =>
    title +
    '\nTranscript written by Ordin from the recording. Check it against the recording.\n\n' +
    lines
      .map(
        line =>
          transcriptClock(line.cue.start) +
          ' – ' +
          transcriptClock(line.cue.end) +
          '  ' +
          (line.label
            ? (line.guessed ? 'Possibly ' : '') + line.label + ': '
            : '') +
          line.text +
          (line.reviewed ? '  [edited]' : '')
      )
      .join('\n') +
    '\n';
  const copy = async () => {
    await navigator.clipboard.writeText(written());
    setNotice('Transcript copied. You can paste it into a document.');
  };
  const save = async () => {
    const saved = await window.ordinDiscovery?.saveText?.(
      title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 135) + ' - transcript.txt',
      written()
    );
    if (!saved?.ok) throw new Error();
    if (saved.value) setNotice('Transcript saved.');
  };

  const exportClip = async (
    start: number,
    end: number,
    contextSeconds: number,
    track?: number
  ) => {
    if (!window.ordinRecordings?.exportClip) return;
    setClipStatus('Saving the clip…');
    const result = await window.ordinRecordings.exportClip({
      projectId,
      fileId,
      start,
      end,
      track,
      contextSeconds,
      enhanceAudio: enhanced,
    });
    setClipStatus(
      result.ok
        ? 'Clip saved, with a note of where it came from: ' + result.value.path
        : result.error
    );
  };
  const exportActive = () => {
    if (!active) return;
    const context = 5;
    exportClip(
      Math.max(0, active.start - context),
      Math.min(duration ?? active.end + context, active.end + context),
      context,
      active.track ?? preferredTrack
    ).catch(() => setClipStatus('Ordin could not save the clip.'));
  };
  const exportManual = () => {
    const start = Number(manualIn),
      end = Number(clipOut);
    if (
      !manualIn.trim() ||
      !clipOut.trim() ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      start < 0
    ) {
      setClipStatus(
        'Type a start and an end in seconds. The end must be after the start.'
      );
      return;
    }
    if (duration !== undefined && end > duration) {
      setClipStatus(
        `The clip must end at or before ${duration} seconds, where the recording ends.`
      );
      return;
    }
    exportClip(start, end, 0, preferredTrack).catch(() =>
      setClipStatus('Ordin could not save the clip.')
    );
  };

  // Opening a line for editing brings its form into view.
  const editForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (editing) editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editing]);
  const startEdit = (line: (typeof lines)[number]) => {
    const { cue, reviewed, entry, text } = line;
    setEditing(cue.key);
    setDraft(text);
    setSpeaker(reviewed?.speaker ?? (entry?.manual ? entry.name : ''));
    setLabelVoice(!!reviewed?.labelTrackSpeaker);
    setSpeakerChoice(
      reviewed?.speakerLink ? referenceKey(reviewed.speakerLink) : ''
    );
    setConfirmed(false);
    setSaveError('');
    setTranslation(reviewed?.translation ?? '');
    setReviewer(reviewed?.review?.reviewer ?? '');
  };

  const canName = !!originalSha256 && speakers.entries.length > 0;
  const unnamed = canName && speakers.entries.some(voice => !voice.manual);
  const canSave = !!window.ordinDiscovery?.saveText;
  const unfinished =
    !!listening && listening.total > 0 && listening.done < listening.total;
  const tones = new Map<string, number>();
  const toneOf = (label: string) => {
    if (!tones.has(label)) tones.set(label, tones.size % 5);
    return tones.get(label);
  };

  const tools = (
    <>
      {cues.length > 0 && (
        <div className="rec-tool rec-tool-switch">
          <label>
            <span className="rec-tool-title">Repeat the line being spoken</span>
            <span className="rec-tool-about">
              Plays the current line over and over until you turn this off.
              Useful for words that are hard to make out.
            </span>
            <input
              type="checkbox"
              role="switch"
              className="rec-toggle"
              checked={loop}
              onChange={event => setLoop(event.target.checked)}
            />
          </label>
        </div>
      )}
      {clipExport && window.ordinRecordings?.exportClip && (
        <ToolSection
          title="Save a clip"
          about="Save up to 120 seconds and a source note in Downloads → Ordin clips. Anyone with access to that folder can open the copy."
          open={toolsHost === undefined}
        >
          <div className="rec-clip-range">
            <label>
              Start, in seconds
              <input
                className="rec-field"
                inputMode="decimal"
                value={manualIn}
                onChange={event => setManualIn(event.target.value)}
              />
            </label>
            <label>
              End, in seconds
              <input
                className="rec-field"
                inputMode="decimal"
                value={clipOut}
                onChange={event => setManualOut(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="o-btn"
              onClick={() => {
                setManualIn(Math.max(0, elapsed - 5).toFixed(3));
                setManualOut(
                  String(
                    Math.min(
                      duration ?? Infinity,
                      Number((elapsed + 5).toFixed(3))
                    )
                  )
                );
              }}
            >
              Use 5 seconds around now
            </button>
          </div>
          <label className="rec-check-row">
            <input
              type="checkbox"
              checked={enhanced}
              onChange={event => setEnhanced(event.target.checked)}
            />
            <span>
              Make voices easier to hear in the clip
              <small>The recording itself is never changed.</small>
            </span>
          </label>
          <div className="rec-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={exportManual}
            >
              Save this clip
            </button>
            {active && (
              <button type="button" className="o-btn" onClick={exportActive}>
                Save the line being spoken
              </button>
            )}
          </div>
          {clipStatus && (
            <p className="rec-tool-status" role="status">
              {clipStatus}
            </p>
          )}
        </ToolSection>
      )}
    </>
  );

  return (
    <section
      className="rec-transcript"
      aria-label="Transcript"
      aria-busy={!loaded || undefined}
    >
      {cues.length > 0 && (
        <div
          className="rec-bar"
          role="group"
          aria-label="Transcript tools"
          ref={bar}
        >
          <div className="rec-find" role="search">
            <SearchIcon aria-hidden="true" />
            <input
              type="search"
              aria-label="Find in transcript"
              placeholder="Find in transcript"
              value={search}
              onChange={event => {
                setSearch(event.target.value);
                setFound(0);
              }}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  step(event.shiftKey ? -1 : 1);
                } else if (event.key === 'Escape' && search) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearch('');
                }
              }}
            />
            {query && (
              <>
                <span className="rec-find-count" role="status">
                  {matches.length
                    ? foundAt + 1 + ' of ' + matches.length
                    : 'Not found'}
                </span>
                <button
                  type="button"
                  aria-label="Previous match"
                  title="Previous match (Shift+Enter)"
                  disabled={matches.length < 2}
                  onClick={() => step(-1)}
                >
                  <ArrowUpSmallIcon aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Next match"
                  title="Next match (Enter)"
                  disabled={matches.length < 2}
                  onClick={() => step(1)}
                >
                  <ArrowDownSmallIcon aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Clear"
                  title="Clear"
                  onClick={() => setSearch('')}
                >
                  <CloseIcon aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          <div className="rec-bar-end">
            <label
              className="rec-follow"
              title="Keeps the line being spoken in view while the recording plays"
            >
              <input
                type="checkbox"
                role="switch"
                className="rec-toggle"
                checked={follow}
                onChange={event => setFollow(event.target.checked)}
              />
              Follow along
            </label>
            <div className="rec-pop-anchor">
              <button
                ref={more.anchor}
                type="button"
                className="o-btn"
                aria-haspopup="menu"
                aria-expanded={more.open}
                onClick={() => more.toggle(220, 280)}
              >
                More
                <ArrowDownSmallIcon aria-hidden="true" />
              </button>
              {more.open && (
                <div
                  ref={more.panel}
                  className="rec-pop rec-menu"
                  data-side="down"
                  data-align="end"
                  role="menu"
                  aria-label="More transcript actions"
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      more.dismiss();
                    }
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      more.dismiss();
                      copy().catch(() =>
                        setNotice('Ordin could not copy the transcript.')
                      );
                    }}
                  >
                    Copy transcript
                  </button>
                  {canSave && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        more.dismiss();
                        save().catch(() =>
                          setNotice('Ordin could not save the transcript.')
                        );
                      }}
                    >
                      Save transcript…
                    </button>
                  )}
                  {canName && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        more.dismiss(false);
                        setNaming(true);
                      }}
                    >
                      Name the speakers
                    </button>
                  )}
                  {hearing.available && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        more.dismiss(false);
                        setPicking(true);
                      }}
                    >
                      Choose lines for the hearing
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {notice && (
        <p className="rec-notice" role="status">
          {notice}
        </p>
      )}
      {hearing.notice && (
        <p role="status" className="rec-notice">
          {hearing.notice}
        </p>
      )}
      {loop && active && (
        <p className="rec-notice">
          Repeating this line.
          <button
            type="button"
            className="rec-link"
            onClick={() => setLoop(false)}
          >
            Stop repeating
          </button>
        </p>
      )}
      {naming && canName && (
        <div
          className="rec-card rec-names"
          role="group"
          aria-label="Name the speakers"
        >
          <div className="rec-card-head">
            <h3>Name the speakers</h3>
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={() => setNaming(false)}
            >
              Done
            </button>
          </div>
          <p className="rec-card-about">
            A name you give here is used on every line that voice speaks in this
            recording. A change you make to a single line still wins.
          </p>
          {speakers.entries.map(v => (
            <div className="rec-voice" key={v.id}>
              <button
                type="button"
                className="rec-voice-play"
                onClick={() => jump(v.start, true)}
                title="Play the first thing this voice says"
              >
                <MicrophoneIcon aria-hidden="true" />
                Hear {v.label}
                <small>sound track {v.track}</small>
              </button>
              <form
                key={JSON.stringify([v.id, v.name])}
                onSubmit={event => {
                  event.preventDefault();
                  const name = String(
                    new FormData(event.currentTarget).get('name') ?? ''
                  );
                  editVoices(() => speakers.change(v.id, 'rename', name));
                }}
              >
                <input
                  name="name"
                  className="rec-field"
                  aria-label={'Name for ' + v.label + ' on track ' + v.track}
                  defaultValue={v.name}
                  maxLength={120}
                  required
                />
                <button type="submit" className="o-btn">
                  Save name
                </button>
              </form>
              <div className="rec-voice-more">
                {speakers.entries.some(
                  t =>
                    t.track === v.track &&
                    t.group !== v.group &&
                    t.group === t.id
                ) && (
                  <select
                    className="rec-field"
                    aria-label={'Merge ' + v.label + ' on track ' + v.track}
                    value=""
                    onChange={e =>
                      editVoices(() =>
                        speakers.change(v.id, 'merge', e.target.value)
                      )
                    }
                  >
                    <option value="" disabled>
                      Same person as…
                    </option>
                    {speakers.entries
                      .filter(
                        t =>
                          t.track === v.track &&
                          t.group !== v.group &&
                          t.group === t.id
                      )
                      .map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name === t.label
                            ? t.name
                            : t.name + ' · ' + t.label}
                        </option>
                      ))}
                  </select>
                )}
                {v.auto && (
                  <button
                    type="button"
                    className="o-btn"
                    onClick={() =>
                      editVoices(() => speakers.change(v.id, 'merge', v.group))
                    }
                  >
                    Yes, same person
                  </button>
                )}
                {v.group !== v.id && (
                  <button
                    type="button"
                    className="o-btn"
                    onClick={() =>
                      editVoices(() => speakers.change(v.id, 'separate'))
                    }
                  >
                    {v.auto ? 'Not the same person' : 'Separate'}
                  </button>
                )}
              </div>
              {v.auto && (
                <p className="rec-check">
                  <WarningIcon aria-hidden="true" />
                  Ordin thinks this is the same voice as {v.name}. Listen and
                  confirm.
                </p>
              )}
            </div>
          ))}
          {speakers.canUndo && (
            <button
              type="button"
              className="rec-link"
              onClick={() => editVoices(speakers.undo)}
            >
              Undo last speaker change
            </button>
          )}
          {speakerError && <p role="status">{speakerError}</p>}
        </div>
      )}
      {pickMode && (
        <div
          className="rec-card rec-picks"
          role="group"
          aria-label="Hearing clips"
        >
          <div className="rec-card-head">
            <h3>
              {chosen.length
                ? chosen.length +
                  (chosen.length === 1 ? ' line chosen' : ' lines chosen')
                : 'Choose lines for the hearing'}
            </h3>
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={stopPicking}
            >
              Cancel
            </button>
          </div>
          {!chosen.length && (
            <p className="rec-card-about">
              Tick each line you want to play at the hearing.
            </p>
          )}
          {chosen.length > 0 && (
            <>
              <label className="rec-inline-field">
                Extra time before and after each line
                <select
                  className="rec-field"
                  value={context}
                  onChange={e => setContext(Number(e.target.value))}
                >
                  {[0, 3, 5, 10].map(n => (
                    <option key={n} value={n}>
                      {n ? n + ' seconds' : 'None'}
                    </option>
                  ))}
                </select>
              </label>
              <details className="rec-quiet">
                <summary>
                  {pins.length} {pins.length === 1 ? 'clip' : 'clips'} will be
                  added
                </summary>
                {pins.map(pin => (
                  <p key={pin.locator}>{pin.locator}</p>
                ))}
              </details>
              <div className="rec-actions">
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  disabled={!pins.length || hearing.busy}
                  onClick={() => {
                    hearing
                      .pin(pins)
                      .then(saved => {
                        if (saved) stopPicking();
                      })
                      .catch(() =>
                        setNotice('Could not add the selection to the hearing.')
                      );
                  }}
                >
                  {hearing.busy ? 'Checking the file…' : 'Add to hearing'}
                </button>
              </div>
              {!pins.length && (
                <p className="rec-card-about">
                  Play the recording for a moment first, so Ordin knows how long
                  it is.
                </p>
              )}
            </>
          )}
        </div>
      )}
      {cues.length > 0 && (
        <div className="rec-caution">
          <InformationIcon aria-hidden="true" />
          <p>
            Ordin wrote this by listening to the recording. Check any line you
            rely on against the recording.
            {unfinished && listening && (
              <>
                {' '}
                {listening.running
                  ? 'Ordin is still writing it down'
                  : 'Ordin has not finished writing it down'}{' '}
                — {listening.done} of {listening.total} parts done.
              </>
            )}
          </p>
          {unnamed && !naming && (
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={() => setNaming(true)}
            >
              Name the speakers
            </button>
          )}
        </div>
      )}
      {cues.length > 0 && unfinished && listening && (
        <Meter
          value={listening.done}
          max={listening.total}
          label="Parts of the recording written down"
        />
      )}
      {cues.length === 0 &&
        (!loaded ? (
          <p className="rec-wait">
            <span className="o-spinner" aria-hidden="true" />
            Opening the transcript…
          </p>
        ) : unfinished && listening ? (
          <div className="rec-progress">
            <h3>
              {listening.running
                ? 'Ordin is still writing down this recording'
                : 'Ordin has not finished writing down this recording'}
            </h3>
            <p>
              {listening.done} of {listening.total} parts done.
              {listening.running
                ? ' The words will appear here as they are ready.'
                : ' Open More tools to finish it.'}
            </p>
            <Meter
              value={listening.done}
              max={listening.total}
              label="Parts of the recording written down"
            />
            {!listening.running && onOpenTools && (
              <button type="button" className="o-btn" onClick={onOpenTools}>
                Open More tools
              </button>
            )}
          </div>
        ) : listening && listening.total > 0 ? (
          <EmptyState icon={<MicrophoneIcon />} title="No speech found">
            <p>
              Ordin listened to the whole recording and did not hear anyone
              speaking. Play it to check for yourself.
            </p>
          </EmptyState>
        ) : listening ? (
          <EmptyState icon={<MicrophoneIcon />} title="No sound to write down">
            <p>This recording has no sound, so there is no transcript.</p>
          </EmptyState>
        ) : (
          <EmptyState icon={<MicrophoneIcon />} title="No transcript yet">
            <p>Ordin has not written down this recording yet.</p>
            {onOpenTools && (
              <button type="button" className="o-btn" onClick={onOpenTools}>
                Open More tools
              </button>
            )}
          </EmptyState>
        ))}
      {cues.length > 0 && (
        <ol
          className="rec-lines"
          data-picking={pickMode || undefined}
          onMouseUp={event => {
            if (!hearing.available) return;
            const selection = window.getSelection();
            if (
              !selection?.rangeCount ||
              selection.isCollapsed ||
              !selection.toString().trim()
            )
              return;
            const range = selection.getRangeAt(0);
            const parent = event.currentTarget;
            if (
              !parent.contains(range.startContainer) ||
              !parent.contains(range.endContainer)
            )
              return;
            const next = new Set(picks);
            for (const el of parent.querySelectorAll<HTMLElement>(
              '.rec-words'
            )) {
              if (el.dataset.cue && range.intersectsNode(el))
                next.add(el.dataset.cue);
            }
            setPicks(next);
          }}
        >
          {lines.map(line => {
            const { cue, reviewed, peer, voice, label, guessed, text } = line;
            const isActive = active?.key === cue.key;
            const isFound = foundKey === cue.key;
            const at = plainClock(cue.start);
            const exact =
              transcriptClock(cue.start) +
              '–' +
              transcriptClock(cue.end) +
              (cue.track === undefined ? '' : ' · sound track ' + cue.track);
            const unclear = hardToHear.test(text);
            return (
              <li
                key={cue.key}
                ref={isFound ? foundRef : isActive ? activeRef : undefined}
                aria-current={isActive ? 'time' : undefined}
                className="rec-line"
                data-active={isActive || undefined}
                data-match={matchKeys.has(cue.key) || undefined}
                data-found={isFound || undefined}
                data-editing={editing === cue.key || undefined}
                onClick={event => {
                  if (
                    editing === cue.key ||
                    (event.target as HTMLElement).closest(
                      'button, input, select, textarea, label, summary, details, form, a'
                    ) ||
                    window.getSelection()?.toString()
                  )
                    return;
                  jump(cue.start, true);
                }}
              >
                <div className="rec-line-head">
                  {pickMode && (
                    <label
                      className="rec-pick"
                      title="Choose this line for the hearing"
                    >
                      <input
                        type="checkbox"
                        aria-label={'Select for hearing at ' + at}
                        checked={picks.has(cue.key)}
                        onChange={e => {
                          const next = new Set(picks);
                          if (e.target.checked) next.add(cue.key);
                          else next.delete(cue.key);
                          setPicks(next);
                        }}
                      />
                    </label>
                  )}
                  {label && (
                    <strong
                      className="rec-who"
                      data-tone={toneOf(label)}
                      title={
                        voice && label !== voice.label
                          ? 'Ordin’s own label: ' + voice.label
                          : undefined
                      }
                    >
                      {guessed ? 'Possibly ' + label : label}
                    </strong>
                  )}
                  <button
                    type="button"
                    className="rec-when"
                    title={'Play from here · ' + exact}
                    aria-label={'Play from ' + at}
                    onClick={() => jump(cue.start, true)}
                  >
                    {at}
                  </button>
                  {reviewed && <span className="rec-tag">Edited by you</span>}
                  <span className="rec-line-actions">
                    {isActive && (
                      <button
                        type="button"
                        className="rec-link"
                        aria-label="Replay this line"
                        title="Plays this line again, starting 5 seconds earlier"
                        onClick={() => jump(Math.max(0, cue.start - 5), true)}
                      >
                        Replay
                      </button>
                    )}
                    {editing !== cue.key && (
                      <button
                        type="button"
                        className="rec-link"
                        aria-label={'Edit the line at ' + at}
                        onClick={() => startEdit(line)}
                      >
                        Edit
                      </button>
                    )}
                  </span>
                </div>
                <p className="rec-words" data-cue={cue.key}>
                  {marked(text, query)}
                </p>
                {(unclear || guessed) && (
                  <p className="rec-check">
                    <WarningIcon aria-hidden="true" />
                    {unclear
                      ? 'Hard to hear. Check against the recording.'
                      : 'Ordin is not sure who is speaking. Check against the recording.'}
                  </p>
                )}
                {peer && (
                  <p className="rec-line-note">
                    You confirmed this is the same speaker as{' '}
                    <strong>{peer.label}</strong> in {peer.fileName} at{' '}
                    {plainClock(peer.start)}.
                  </p>
                )}
                {reviewed?.speakerLink && !peer && !lookingUp && (
                  <p className="rec-check">
                    <WarningIcon aria-hidden="true" />
                    The match to a speaker in another recording could not be
                    confirmed. Check that recording, or edit this line to remove
                    the match.
                  </p>
                )}
                {reviewed?.translation && (
                  <p className="rec-line-note">
                    <strong>Translation:</strong> {reviewed.translation}
                  </p>
                )}
                {reviewed?.translation &&
                  (reviewed.review ? (
                    <p className="rec-line-note" role="status">
                      Marked as reviewed by {reviewed.review.reviewer} on{' '}
                      {new Date(reviewed.review.reviewedAt).toLocaleString()}.
                      This is a simulated review: it is not a real interpreter’s
                      review and does not show the translation is accurate.
                    </p>
                  ) : (
                    <p className="rec-check" role="status">
                      <WarningIcon aria-hidden="true" />
                      This translation has not been reviewed. Changing the words
                      removes any earlier review.
                    </p>
                  ))}
                {reviewed && (
                  <details className="rec-quiet">
                    <summary>What Ordin first heard</summary>
                    <p>{reviewed.originalText}</p>
                  </details>
                )}
                {editing === cue.key && (
                  <form
                    className="rec-edit"
                    ref={editForm}
                    onSubmit={event => {
                      event.preventDefault();
                      if (speakerChoice && (!selected || !confirmed)) return;
                      const reviewedTranslation =
                        (
                          event.nativeEvent as SubmitEvent
                        ).submitter?.getAttribute('name') === 'review';
                      const now = Date.now();
                      try {
                        const next = saveWorkingTranscriptCue(
                          projectId,
                          fileId,
                          cue.key,
                          {
                            originalText: cue.originalText,
                            originalSha256,
                            reviewedText: draft.trim() || cue.text,
                            speaker: speaker.trim(),
                            labelTrackSpeaker:
                              voice && labelVoice && speaker.trim()
                                ? true
                                : undefined,
                            speakerLink:
                              selected && confirmed
                                ? {
                                    fileId: selected.fileId,
                                    key: selected.key,
                                    reviewedAt: selected.reviewedAt,
                                    confirmedAt: now,
                                  }
                                : undefined,
                            translation: translation.trim(),
                            review:
                              reviewedTranslation &&
                              translation.trim() &&
                              reviewer.trim()
                                ? {
                                    reviewer: reviewer.trim(),
                                    reviewedText: translation.trim(),
                                    reviewedAt: now,
                                    simulated: true,
                                  }
                                : reviewed?.review &&
                                    translation.trim() ===
                                      reviewed.translation?.trim()
                                  ? reviewed.review
                                  : undefined,
                            updatedAt: now,
                          }
                        );
                        setWorking(next);
                        setEditing(undefined);
                      } catch {
                        setSaveError(
                          'Ordin could not save this change. What you typed is still here.'
                        );
                      }
                    }}
                  >
                    <label>
                      What was said
                      <textarea
                        className="rec-field"
                        value={draft}
                        rows={3}
                        onChange={event => {
                          setDraft(event.target.value);
                          setConfirmed(false);
                        }}
                      />
                    </label>
                    <label>
                      Who is speaking
                      <input
                        className="rec-field"
                        list={labelsId}
                        maxLength={120}
                        placeholder="For example, Trooper Diaz"
                        value={speaker}
                        onChange={event => {
                          setSpeaker(event.target.value);
                          setConfirmed(false);
                        }}
                      />
                    </label>
                    {voice && originalSha256 && speaker.trim() && (
                      <label className="rec-check-row">
                        <input
                          type="checkbox"
                          checked={labelVoice}
                          onChange={event =>
                            setLabelVoice(event.target.checked)
                          }
                        />
                        <span>
                          Use this name for {voice.label} on this track
                        </span>
                      </label>
                    )}
                    <datalist id={labelsId}>
                      {labels.map(([name, count]) => (
                        <option key={name} value={name}>
                          {count} {count === 1 ? 'line' : 'lines'} here
                        </option>
                      ))}
                    </datalist>
                    {(directory.size > 0 || reviewed?.speakerLink) && (
                      <>
                        <label>
                          Same speaker in another recording
                          <select
                            className="rec-field"
                            value={speakerChoice}
                            onChange={event => {
                              setSpeakerChoice(event.target.value);
                              setConfirmed(false);
                            }}
                          >
                            <option value="">
                              {reviewed?.speakerLink
                                ? 'Remove the match'
                                : 'No match'}
                            </option>
                            {speakerChoice && !selected && (
                              <option value={speakerChoice} disabled>
                                {lookingUp
                                  ? 'Checking the other recording…'
                                  : 'The other recording is not available'}
                              </option>
                            )}
                            {candidates.map(({ key, ref, hint }) => (
                              <option key={key} value={key}>
                                {hint ? 'Possible match · ' : ''}
                                {ref.label} · {ref.fileName} ·{' '}
                                {plainClock(ref.start)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {selected && (
                          <div className="rec-edit-peer">
                            <small>
                              {selected.fileName} · {plainClock(selected.start)}
                            </small>
                            <p>{selected.statement}</p>
                            <label className="rec-check-row">
                              <input
                                type="checkbox"
                                checked={confirmed}
                                onChange={event =>
                                  setConfirmed(event.target.checked)
                                }
                              />
                              <span>I confirm this is the same speaker</span>
                            </label>
                          </div>
                        )}
                      </>
                    )}
                    {!!reviewed?.speakerHistory?.length && (
                      <details className="rec-quiet">
                        <summary>Earlier speaker choices</summary>
                        {reviewed.speakerHistory.map((change, i) => (
                          <p key={i}>
                            {new Date(change.changedAt).toLocaleString()} ·{' '}
                            {change.speaker}
                            {change.link &&
                              ' · ' +
                                (directory.get(referenceKey(change.link))
                                  ?.label ?? 'Earlier match') +
                                ' · ' +
                                change.link.key}
                          </p>
                        ))}
                      </details>
                    )}
                    <details className="rec-quiet" open={!!translation}>
                      <summary>Add a translation</summary>
                      <label>
                        Translation (not the original words)
                        <textarea
                          className="rec-field"
                          value={translation}
                          rows={3}
                          onChange={event => setTranslation(event.target.value)}
                        />
                      </label>
                      <label>
                        Reviewer’s name (simulated review)
                        <input
                          className="rec-field"
                          value={reviewer}
                          onChange={event => setReviewer(event.target.value)}
                        />
                      </label>
                      <button
                        type="submit"
                        name="review"
                        className="o-btn"
                        disabled={
                          !translation.trim() ||
                          !reviewer.trim() ||
                          (!!speakerChoice && (!selected || !confirmed))
                        }
                      >
                        Save and mark translation reviewed (simulated)
                      </button>
                    </details>
                    <p className="rec-edit-exact">
                      Exact time {exact}
                      {Math.abs(mediaOrigin) >= 0.1 &&
                        ' · file clock ' +
                          transcriptClock(mediaOrigin + cue.start)}
                    </p>
                    {saveError && <p role="alert">{saveError}</p>}
                    <div className="rec-actions">
                      <button
                        type="submit"
                        className="o-btn"
                        data-variant="primary"
                        disabled={!!speakerChoice && (!selected || !confirmed)}
                      >
                        Save changes
                      </button>
                      <button
                        type="button"
                        className="o-btn"
                        onClick={() => setEditing(undefined)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {cues.length > 0 && (
        <p className="rec-foot">
          Your edits are saved as your own working notes beside what Ordin first
          heard. The recording and Ordin’s first transcript never change.
        </p>
      )}
      {toolsHost === undefined ? (
        <div className="rec-tools">{tools}</div>
      ) : (
        toolsHost && createPortal(tools, toolsHost)
      )}
    </section>
  );
}

type PanelTab = 'transcript' | 'moments' | 'tools';

/**
 * Everything under the player: the transcript first, then the case's key
 * moments in this recording, then the tools that are only needed sometimes.
 */
export function RecordingPanels({
  projectId,
  file,
  kind,
  primary,
  elapsed,
  duration,
  clock,
  track,
  jump,
  moments,
  momentFilter,
  setMomentFilter,
  onProcessed,
}: {
  projectId: string;
  file: LibraryFile;
  kind: 'video' | 'audio';
  primary: RefObject<HTMLMediaElement | null>;
  elapsed: number;
  duration?: number;
  /** Where the file's own clock starts, when it does not start at zero. */
  clock: number;
  track?: number;
  jump: (seconds: number, continuePlaying?: boolean) => void;
  moments: readonly CaseMoment[];
  momentFilter: CaseMomentFilter;
  setMomentFilter: (filter: CaseMomentFilter) => void;
  onProcessed?: Parameters<typeof RecordingIndex>[0]['onProcessed'];
}) {
  const [chosen, setTab] = useState<PanelTab>('transcript');
  const [toolsOpened, setToolsOpened] = useState(false);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const id = useId();
  const tab = chosen === 'moments' && !moments.length ? 'transcript' : chosen;
  const open = (next: PanelTab) => {
    if (next === 'tools') setToolsOpened(true);
    setTab(next);
  };
  const offset = Math.abs(clock) >= 0.1;
  return (
    <>
      <SegTabs
        className="rec-tabs"
        label="Recording views"
        idPrefix={id}
        stretch
        value={tab}
        onChange={open}
        options={[
          { value: 'transcript', label: 'Transcript' },
          ...(moments.length
            ? [
                {
                  value: 'moments' as const,
                  label: 'Key moments',
                  count: momentsShown(moments, 'all').length,
                },
              ]
            : []),
          { value: 'tools', label: 'More tools' },
        ]}
      />
      <div
        className="rec-panel"
        role="tabpanel"
        id={id + '-panel'}
        aria-labelledby={id + '-tab-' + tab}
      >
        <div className="rec-pane" hidden={tab !== 'transcript'}>
          <RecordingTranscript
            key={JSON.stringify([projectId, file.id, file.sha256])}
            originalSha256={file.sha256}
            projectId={projectId}
            fileId={file.id}
            fileName={file.name}
            elapsed={elapsed}
            duration={duration}
            mediaOrigin={clock}
            preferredTrack={track}
            jump={jump}
            toolsHost={toolsHost}
            onOpenTools={() => open('tools')}
            clipExport={!!file.sourceStatus}
          />
        </div>
        {moments.length > 0 && (
          <div className="rec-pane" hidden={tab !== 'moments'}>
            <CaseMoments
              moments={moments}
              elapsed={elapsed}
              jump={jump}
              filter={momentFilter}
              setFilter={setMomentFilter}
            />
          </div>
        )}
        {toolsOpened && (
          <div className="rec-pane rec-tools" hidden={tab !== 'tools'}>
            <RecordingAlignment
              primary={primary}
              projectId={projectId}
              file={{ id: file.id }}
              elapsed={elapsed}
              jump={jump}
            />
            <div className="rec-tools-slot" ref={setToolsHost} />
            {offset && (
              <ToolSection
                title="Recording clock"
                about="This file keeps its own clock, which does not start at zero."
              >
                <p className="rec-tool-text">
                  The file’s own clock starts at{' '}
                  <strong>{transcriptClock(clock)}</strong> and now reads{' '}
                  <strong aria-label="Original container clock">
                    {transcriptClock(clock + elapsed)}
                  </strong>
                  . The player, the transcript and Ordin’s citations all count
                  from the start of the recording instead.
                </p>
              </ToolSection>
            )}
            <RecordingIndex
              embedded
              file={file}
              onProcessed={onProcessed ?? (() => {})}
            />
            <ToolSection
              title="Keyboard shortcuts"
              about="Control the player from the keyboard. Click the player first."
            >
              <PlayerShortcuts kind={kind} />
            </ToolSection>
          </div>
        )}
      </div>
    </>
  );
}
