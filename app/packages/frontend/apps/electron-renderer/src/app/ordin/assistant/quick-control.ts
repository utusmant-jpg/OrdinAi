import { recordingKind } from '@affine/electron/ordin-recordings';

import type { DocumentDockActions } from '../document-dock';
import {
  matchingReplay,
  type PlaybackSelection,
  rangeError,
  recordingRange,
  replayError,
  replayRequest,
} from '../recording-range';
import type { Attachment, Thread } from '../workspace-state';
import { mediaPermissions } from './media-permissions';
import { quickLocatorNote } from './quick-attachment-context';

// Only the user's own turn can authorize a viewer action. The model can locate
// a passage in an answer, but never choose a path, a URL, or another thread.
export function quickSources(thread?: Thread) {
  if (!thread || thread.projectId || thread.botId || thread.contextThreadId)
    return [];
  const files = new Map<string, Attachment>();
  for (const message of thread.messages)
    if (message.role === 'user')
      for (const f of message.attachments) if (f.original) files.set(f.id, f);
  for (const f of thread.attachments) if (f.original) files.set(f.id, f);
  return [...files.values()];
}
function kind(file: Attachment) {
  return (
    recordingKind(file.name) ??
    (/\.pdf$/i.test(file.name)
      ? 'pdf'
      : /\.(?:png|webp|jpe?g)$/i.test(file.name)
        ? 'image'
        : /\.xls[xm]$/i.test(file.name)
          ? 'spreadsheet'
          : 'document')
  );
}
const media = (f: Attachment) => !!recordingKind(f.name);
const clock = /\b(?:(\d{1,4}):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)\b/;
function seconds(s: string) {
  const hms = clock.exec(s);
  if (hms)
    return Number(hms[1] || 0) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  const units = [
    ...s.matchAll(
      /\b(\d+(?:\.\d+)?)\s*(h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b/gi
    ),
  ];
  if (units.length)
    return units.reduce(
      (n, m) =>
        n +
        Number(m[1]) * ({ h: 3600, m: 60, s: 1 }[m[2][0].toLowerCase()] ?? 1),
      0
    );
  return undefined;
}
function targets(text: string, files: Attachment[], active?: string) {
  const named = files.filter(f => text.includes(f.name.toLowerCase()));
  if (named.length) return named;
  const types = new Set<string>();
  if (/\b(?:videos?|footage|clips?|frames?)\b/.test(text)) types.add('video');
  if (/\b(?:audio|mp3|sound)\b/.test(text)) types.add('audio');
  if (/\brecordings?\b/.test(text)) {
    types.add('audio');
    types.add('video');
  }
  if (/\b(?:pdfs?|page)\b/.test(text)) types.add('pdf');
  if (/\b(?:photos?|images?|pictures?)\b/.test(text)) types.add('image');
  if (/\b(?:excel|spreadsheets?|xlsx)\b/.test(text)) types.add('spreadsheet');
  if (/\b(?:word|docx|markdown|text file)\b/.test(text)) types.add('document');
  const selected = types.size
    ? files.filter(f => types.has(kind(f)))
    : /\b(?:play|pause|rewind|resume|seek|forward|skip|stop playing)\b/.test(
          text
        )
      ? files.filter(media)
      : files;
  if (
    /\b(?:both|all|files|attachments|videos|recordings|photos|images|pdfs)\b/.test(
      text
    ) ||
    types.size > 1
  )
    return selected;
  const index = /\b(first|second|third|fourth|last|latest)\b/.exec(text)?.[1];
  const hit = index
    ? selected[
        (
          { first: 0, second: 1, third: 2, fourth: 3 } as Record<string, number>
        )[index] ?? selected.length - 1
      ]
    : (selected.find(f => f.id === active) ?? selected.at(-1));
  return hit ? [hit] : [];
}
type Action = {
  files: Attachment[];
  close?: boolean;
  all?: boolean;
  at?: number;
  relative?: number;
  playback?: 'play' | 'pause';
  until?: number;
  error?: string;
  local: boolean;
};
export function viewerAction(
  prompt: string,
  files: Attachment[],
  active?: string,
  prior?: PlaybackSelection
): Action | undefined {
  if (!files.length || mediaPermissions(prompt).noPlayer) return;
  const replay = replayRequest(prompt);
  if (replay) {
    const matches = files.filter(
      f => f.original && media(f) && f.id === prior?.fileId
    );
    if (
      !prior ||
      prior.projectId ||
      !matchingReplay(replay, prior) ||
      matches.length !== 1
    )
      return { files: [], local: true, error: replayError };
    return {
      files: matches,
      local: true,
      at: prior.start,
      until: prior.end,
      playback: 'play',
    };
  }
  const text = prompt
    .trim()
    .toLowerCase()
    .replace(
      /^(?:(?:please|ok(?:ay)?|can you|could you|would you|can u|now)[, ]+)+/,
      ''
    );
  if (
    !/^(?:open|display|pull up|bring up|play|replay|show|pause|resume|stop playing|close|switch to|seek|go to|jump to|skip|rewind|fast forward|forward)\b/.test(
      text
    )
  )
    return;
  const close = text.startsWith('close');
  if (
    close &&
    !/\b(?:tabs?|viewer|panel|sidebar|file|video|audio|pdf)\b/.test(text) &&
    !files.some(f => text.includes(f.name.toLowerCase()))
  )
    return;
  const playback = /^(?:play|replay|resume)\b/.test(text)
    ? 'play'
    : /^(?:pause|stop playing)\b/.test(text)
      ? 'pause'
      : undefined;
  const range = playback === 'play' ? recordingRange(text) : undefined;
  if (range === 'invalid') return { files: [], local: true, error: rangeError };
  const at = range?.start ?? seconds(text);
  const page = /\bpage\s*(\d+)/.exec(text);
  const names = files.some(f => text.includes(f.name.toLowerCase()));
  const explicit =
    names ||
    /\b(?:video|footage|audio|recording|pdf|document|photo|file|image|tab|attachment|clip|frame|spreadsheet|word|excel|viewer|sidebar|panel|markdown)s?\b/.test(
      text
    );
  if (
    !explicit &&
    !page &&
    at === undefined &&
    !playback &&
    !/^(?:open|show)(?: me)? (?:it|that|both|them all)[.!? ]*$/.test(text)
  )
    return;
  if (
    /^show\b/.test(text) &&
    !names &&
    !page &&
    at === undefined &&
    /\b(?:transcript|list|summary|timeline|table|what|how|who|where|difference|analysis|diagram|comparison|contents|details|text)\b/.test(
      text
    )
  )
    return;
  const selected = targets(
    text,
    playback ? files.filter(media) : files,
    active
  );
  if (range && selected.length !== 1)
    return { files: [], local: true, error: replayError };
  if (!selected.length) return;
  const relative =
    /\b(?:rewind|back|backwards?|forward|skip)\b/.test(text) &&
    at !== undefined;
  // Consume only navigation vocabulary. A substantive request such as
  // “show me the video evidence of a red car” still needs an answer.
  let rest = text;
  for (const file of selected)
    rest = rest.replaceAll(file.name.toLowerCase(), ' ');
  rest = rest
    .replace(new RegExp(clock, 'g'), ' ')
    .replace(/\b(?:then|stop|until|through|between)\b|[–—-]/g, ' ')
    .replace(
      /\b\d+(?:\.\d+)?\s*(?:h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b/g,
      ' '
    )
    .replace(/\bpage\s*\d+\b/g, ' ')
    .replace(
      /\b(?:open|display|pull up|bring up|play|replay|show|pause|resume|stop playing|close|switch to|seek|go to|jump to|skip|rewind|fast forward|forward|backwards?|back|please|me|the|my|this|that|it|them|both|all|in|on|at|from|to|by|and|right|side|first|second|third|fourth|last|latest|video|footage|audio|recording|pdf|document|photo|file|image|tab|attachment|clip|frame|spreadsheet|word|excel|viewer|sidebar|panel|markdown)s?\b/g,
      ' '
    )
    .replace(/[\s,.!?]+/g, '');
  const local = rest.length === 0;
  if (close && !local) return;
  return {
    files: selected,
    local: !!range || local,
    close,
    all: close && /\b(?:all|sidebar|viewer|panel)\b/.test(text),
    at: page ? Number(page[1]) : relative ? undefined : at,
    relative: relative
      ? at * (/\b(?:rewind|back|backwards?)\b/.test(text) ? -1 : 1)
      : undefined,
    playback,
    until: range?.end,
  };
}
export function applyViewer(action: Action, dock: DocumentDockActions) {
  if (action.error) return action.error;
  if (action.close) {
    if (action.all) dock.closeQuick?.();
    else for (const file of action.files) dock.closeQuick?.(file.id);
    return action.all
      ? 'Closed the attachment tabs.'
      : 'Closed ' + action.files.map(f => f.name).join(', ') + '.';
  }
  for (const file of action.files) {
    const at =
      action.relative === undefined
        ? action.at
        : Math.max(0, (dock.activeQuickTime?.() ?? 0) + action.relative);
    if (media(file) && action.until !== undefined) {
      dock.openQuick?.(file, at, action.playback, action.until);
      continue;
    }
    dock.openQuick?.(
      file,
      media(file) || kind(file) === 'pdf' ? at : undefined,
      media(file) ? action.playback : undefined
    );
  }
  return (
    (action.playback === 'pause'
      ? 'Paused '
      : action.playback === 'play'
        ? 'Playing '
        : 'Opened ') +
    action.files.map(f => f.name).join(', ') +
    '.'
  );
}

// For a semantic request ("show me when..."), allow a jump only to a
// timestamp actually present in the saved frame or transcript locators.
export async function answerTarget(
  prompt: string,
  answer: string,
  files: Attachment[],
  active: string | undefined,
  signal: AbortSignal
) {
  if (mediaPermissions(prompt).noPlayer) return;
  if (
    !/^(?:(?:please|ok|can you|could you|now)[, ]+)*(?:show|open|jump|take me|play|pull up|find)\b/i.test(
      prompt.trim()
    ) ||
    !/\b(?:when|where|moment|frame|clip|scene|footage|timestamp|point in|part of)\b/i.test(
      prompt
    )
  )
    return;
  const available = files.filter(media);
  const named = available.filter(f =>
    answer.toLowerCase().includes(f.name.toLowerCase())
  );
  const matching = targets(
    prompt.toLowerCase(),
    named.length === 1 &&
      !available.some(f => prompt.toLowerCase().includes(f.name.toLowerCase()))
      ? named
      : available,
    active
  );
  const times = [...answer.matchAll(new RegExp(clock, 'g'))];
  if (!times.length) return;
  const locators = new Map<string, Set<number>>();
  for (const file of matching) {
    const note = await quickLocatorNote(file, signal);
    const found = new Set<number>();
    for (const line of note.split('\n')) {
      const value = seconds(line);
      if (value !== undefined) found.add(value);
    }
    locators.set(file.id, found);
  }
  for (const time of times) {
    const at = seconds(time[0]);
    if (at === undefined) continue;
    const candidates = matching.filter(f => locators.get(f.id)?.has(at));
    if (candidates.length === 1)
      return {
        files: candidates,
        local: false,
        at,
        playback: 'pause' as const,
      };
  }
  return undefined;
}
