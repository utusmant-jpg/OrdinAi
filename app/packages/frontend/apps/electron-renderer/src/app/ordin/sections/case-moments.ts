import {
  type CaseBrain,
  isReadingMismatch,
} from '@affine/electron/ordin-case-brain';
import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Case moments: entries of the case overview (timeline events, facts,
 * contradictions and open questions) that cite a time in one recording, so
 * the player can show where they happen and jump there.
 */
export type CaseMomentKind =
  | 'event'
  | 'contradiction'
  | 'fact'
  | 'question'
  | 'misread';
export type CaseMoment = {
  id: string;
  kind: CaseMomentKind;
  /** Clip elapsed seconds, the same clock the player and citations use. */
  at: number;
  end: number;
  text: string;
  /** For events: the time or date as the source states it. */
  when?: string;
};
export const caseMomentLabel: Record<CaseMomentKind, string> = {
  event: 'Timeline',
  contradiction: 'Conflict',
  fact: 'Fact',
  question: 'Open question',
  misread: 'Possible misread',
};

/** "Audio 00:07:00–00:08:00 · …" or "Frame at 00:01:05.5 · …" → seconds. */
export function momentInterval(locator: string) {
  const match =
    /^(?:Audio|Frame at) (?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)(?:[–-](?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?))?/i.exec(
      locator
    );
  if (!match) return undefined;
  const start =
    Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const end = match[6]
    ? Number(match[4] ?? 0) * 3600 + Number(match[5]) * 60 + Number(match[6])
    : start;
  return { start, end: Math.max(start, end) };
}

const order: Record<CaseMomentKind, number> = {
  contradiction: 0,
  event: 1,
  question: 2,
  fact: 3,
  misread: 4,
};

export function caseMomentsFor(brain: CaseBrain | undefined, fileId: string) {
  if (!brain) return [];
  const moments: CaseMoment[] = [];
  const seen = new Set<string>();
  const add = (
    kind: CaseMomentKind,
    entry: {
      id: string;
      text: string;
      when?: string;
      citations: CaseBrain['facts'][number]['citations'];
    }
  ) => {
    let first: { start: number; end: number } | undefined;
    for (const citation of entry.citations) {
      if (citation.sourceId !== fileId) continue;
      const interval = momentInterval(citation.locator);
      if (interval && (!first || interval.start < first.start))
        first = interval;
    }
    // The same line can be stored once per section; show it once.
    const key = entry.text.trim().toLocaleLowerCase();
    if (!first || seen.has(key)) return;
    seen.add(key);
    moments.push({
      id: kind + ':' + entry.id,
      kind,
      at: first.start,
      end: first.end,
      text: entry.text,
      when: entry.when,
    });
  };
  for (const entry of brain.contradictions)
    add(isReadingMismatch(entry) ? 'misread' : 'contradiction', entry);
  for (const entry of brain.timeline) add('event', entry);
  for (const entry of brain.questions) add('question', entry);
  for (const entry of brain.facts) add('fact', entry);
  return moments.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);
}

export type CaseMomentFilter = 'all' | CaseMomentKind;
/**
 * The moments a filter shows. "All" leaves out frame-to-frame misreads,
 * which have their own filter.
 */
export function momentsShown(
  moments: readonly CaseMoment[],
  filter: CaseMomentFilter
) {
  return moments.filter(m =>
    filter === 'all' ? m.kind !== 'misread' : m.kind === filter
  );
}

/** The moment to name when the pointer is at `at` seconds, if one is near. */
export function momentNear(
  moments: readonly CaseMoment[],
  at: number,
  reach: number
) {
  let best: CaseMoment | undefined;
  let distance = Infinity;
  for (const moment of moments) {
    const d =
      at < moment.at ? moment.at - at : at > moment.end ? at - moment.end : 0;
    if (
      d <= reach &&
      (d < distance ||
        (d === distance && best && order[moment.kind] < order[best.kind]))
    ) {
      best = moment;
      distance = d;
    }
  }
  return best;
}

/**
 * Seek-bar ticks: moments closer together than one bin share a tick, and a
 * tick shows a conflict when any moment in it is one.
 */
export function momentTicks(
  moments: readonly CaseMoment[],
  length: number,
  bins = 160
) {
  if (!length) return [];
  const ticks = new Map<number, { at: number; conflict: boolean }>();
  for (const moment of moments) {
    if (moment.at > length) continue;
    const bin = Math.min(bins - 1, Math.floor((moment.at / length) * bins));
    const tick = ticks.get(bin);
    if (tick) tick.conflict ||= moment.kind === 'contradiction';
    else
      ticks.set(bin, {
        at: moment.at,
        conflict: moment.kind === 'contradiction',
      });
  }
  return [...ticks.values()];
}

/** Moments for one recording, kept current while the case overview grows. */
export function useCaseMoments(projectId: string, fileId: string) {
  const [brain, setBrain] = useState<CaseBrain>();
  const revision = useRef(-1);
  useEffect(() => {
    const bridge = window.ordinCaseBrain;
    setBrain(undefined);
    revision.current = -1;
    if (!bridge || !projectId) return;
    let live = true;
    let generation = 0;
    const load = () => {
      const token = ++generation;
      bridge
        .get(projectId)
        .then(next => {
          if (live && token === generation && next?.projectId === projectId)
            setBrain(next);
        })
        .catch(() => {
          if (live && token === generation) revision.current = -1;
        });
    };
    load();
    const unsubscribe = bridge.onProgress(next => {
      if (!live || next?.projectId !== projectId) return;
      if (next.revision !== revision.current) {
        revision.current = next.revision;
        load();
      }
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [projectId]);
  return useMemo(() => caseMomentsFor(brain, fileId), [brain, fileId]);
}
