import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

import type { DiscoveryPassage } from '../../shared/ordin-discovery';
import { mediaTool } from '../media-tool';
import { recordingInput } from './recording-plan';

type Turn = {
  locator: string;
  start: number;
  end: number;
  label: string;
  text: string;
  track: number;
  part: string;
};
type Profile = {
  label: string;
  part: string;
  track: number;
  samples: number[][];
  anchors: Set<string>;
  visible: Map<string, number>;
  turns: Turn[];
};
const seconds = (s: string) =>
  s.split(':').reduce((v, x) => 60 * v + Number(x), 0);
export function speakerInput(rows: DiscoveryPassage[]) {
  const turns: Turn[] = [],
    frames: { at: number; text: string }[] = [];
  const hash = createHash('sha256').update('voice-v4.2');
  for (const { locator, text } of rows) {
    const t =
      /^Audio ([\d:.]+)–([\d:.]+), speech segment \d+ · recording index, track (\d+)$/.exec(
        locator
      );
    const s =
      t &&
      /^Machine transcript \(verify against original\): (Speaker \d+( \((?:part \d+|interval [\d:.]+)\))?): ([\s\S]+)/.exec(
        text
      );
    if (t && s)
      turns.push({
        locator,
        start: seconds(t[1]),
        end: seconds(t[2]),
        track: Number(t[3]),
        label: s[1],
        part: s[2] ?? '',
        text: s[3],
      });
    else {
      const f = /^Frame at ([\d:.]+) · recording index, track /.exec(locator);
      if (!f) continue;
      frames.push({ at: seconds(f[1]), text });
    }
    hash.update(JSON.stringify([locator, text]));
  }
  return {
    turns: turns.sort((a, b) => a.start - b.start),
    frames: frames.sort((a, b) => a.at - b.at),
    key: hash.digest('hex'),
  };
}
type Input = ReturnType<typeof speakerInput>;
export type Groups = Record<string, string>;

// Voiced 40 ms windows. Estimate fundamental period and short-lag spectral
// envelope locally. These are supporting signals only, never identity proof.
export function features(samples: Buffer) {
  const x = new Float64Array(320);
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i] = samples.readInt16LE(i * 2);
  for (let i = 0; i < x.length; i++) x[i] -= mean / x.length;
  function corr(lag: number) {
    let dot = 0,
      a = 0,
      b = 0;
    for (let i = 0; i < 200; i++) {
      const l = x[i],
        r = x[i + lag];
      dot += l * r;
      a += l * l;
      b += r * r;
    }
    return a > 200 * 80 ** 2 ? dot / (Math.sqrt(a * b) || 1) : 0;
  }
  let peak = 0.58,
    period = 0;
  for (let lag = 20; lag <= 114; lag++) {
    const c = corr(lag);
    if (c > peak && c > corr(lag - 1) && c >= corr(lag + 1)) {
      period = lag;
      peak = c + 0.06;
    }
  }
  if (period)
    return [
      Math.log(8000 / period),
      ...Array.from({ length: 12 }, (_, i) => corr(i + 1)),
    ];
  return undefined;
}

// Long quiet intervals can reset provider diarization within a single part.
// Keep one summary vector per usable turn. Never persist audio or vectors.
function median(rows: number[][]) {
  return rows[0].map((_, i) => {
    const col = rows.map(row => row[i]).sort((a, b) => a - b);
    const mid = Math.floor(col.length / 2);
    return (col[mid] + col[col.length - 1 - mid]) / 2;
  });
}
function sparseTrack(turns: Turn[]) {
  if (turns.length < 12) return false;
  let pauses = 0;
  for (let i = 1; i < turns.length; i++) {
    const gap = turns[i].start - turns[i - 1].end;
    if (gap < 0) return false;
    if (gap >= 2) pauses++;
  }
  return pauses >= ((turns.length - 1) * 2) / 3;
}

// Only split well separated, recurrent voices. Pitch alone, a single
// change of microphone, or a run of very short utterances is insufficient.
export function sparseGroups(
  turns: Turn[],
  vectors: Map<Turn, number[]>
): Groups {
  if (!sparseTrack(turns) || turns.some(t => t.track !== turns[0].track))
    return {};
  const pitch = (t: Turn) => vectors.get(t)?.[0] ?? NaN;
  const sorted = turns
    .filter(t => Number.isFinite(pitch(t)))
    .sort((a, b) => pitch(a) - pitch(b));
  const bands: Turn[][] = [];
  for (const t of sorted) {
    const prev = bands.at(-1);
    if (!prev || pitch(t) - pitch(prev[prev.length - 1]) > 0.08)
      bands.push([t]);
    else prev.push(t);
  }
  const clusters = bands.filter(b => b.length >= 5);
  if (
    clusters.length < 2 ||
    clusters.reduce((s, b) => s + b.length, 0) < turns.length * 0.9
  )
    return {};
  const mid = (turns[0].start + turns[turns.length - 1].end) / 2;
  const centers: number[][][] = [];
  let strongSeparation = true;
  const namesSeen = new Set<string>();
  for (const band of clusters) {
    if (
      pitch(band[Math.floor(0.9 * band.length)]) -
        pitch(band[Math.floor(0.1 * band.length)]) >
      0.16
    )
      return {};
    const halves = [
      band.filter(t => t.start < mid),
      band.filter(t => t.start >= mid),
    ];
    if (halves.some(h => h.length < 2)) return {};
    const pair = halves.map(h =>
      median(h.map(t => vectors.get(t)).filter(v => v !== undefined))
    );
    // A single-frequency tone has a cosine-shaped autocorrelation. A
    // repeated alert alternating two tones is not alternating speech.
    if (
      pair.some(([logHz, ...corr]) => {
        const omega = (2 * Math.PI * Math.exp(logHz)) / 8000;
        return corr.every(
          (v, i) => Math.abs(v - Math.cos((i + 1) * omega)) < 0.05
        );
      })
    )
      return {};
    // The pitch gap must repeat independently in both halves. Reject
    // indistinguishable spectral envelopes and conflicting introductions.
    const names = new Set(
      band.flatMap(t => {
        const who = intro.exec(t.text.trim())?.[1];
        return who ? [who] : [];
      })
    );
    if (names.size > 1) return {};
    for (const who of names) {
      if (namesSeen.has(who)) return {};
      namesSeen.add(who);
    }
    for (const other of centers) {
      for (const [i, a] of pair.entries()) {
        const b = other[i];
        const gap = Math.abs(a[0] - b[0]);
        const spectral = distance(a, b) - gap;
        if (gap < 0.14 || spectral < 0.012) return {};
        // Adding a new speaker requires stronger evidence than resolving
        // a mix-up among existing labels. Closer pitches need distinct
        // spectral profiles in both halves.
        if (gap < 0.2 || (gap < 0.3 && spectral < 0.06))
          strongSeparation = false;
      }
    }
    centers.push(pair);
  }
  const membership = new Map<Turn, number>();
  clusters.forEach((band, i) => band.forEach(t => membership.set(t, i)));
  const groups: Groups = {};
  // Labels have meaning only on their original track and provider part.
  // Allocate the strongest supported mapping first. Never reduce the
  // number of distinct speakers or use the same label for two clusters.
  const established = new Set<number>();
  const parts = new Map<string, Turn[]>();
  for (const t of turns) {
    const part = parts.get(t.part) ?? [];
    part.push(t);
    parts.set(t.part, part);
  }
  for (const [part, rows] of parts) {
    const votes = new Map<number, Map<string, number>>();
    const labels = new Set(rows.map(t => t.label));
    let changes = 0,
      prev: number | undefined;
    for (const t of rows) {
      const i = membership.get(t);
      if (i === undefined) continue;
      if (prev !== undefined && prev !== i) changes++;
      prev = i;
      const tally = votes.get(i) ?? new Map<string, number>();
      tally.set(t.label, (tally.get(t.label) ?? 0) + 1);
      votes.set(i, tally);
    }
    if (votes.size < labels.size || votes.size < 2 || changes < 4) continue;
    const calibrated = [...votes.keys()].every(i => established.has(i));
    if (votes.size > labels.size && !calibrated && !strongSeparation) continue;
    const assigned = new Map<number, string>();
    const used = new Set<string>();
    const ballot = [...votes].flatMap(([i, tally]) =>
      [...tally].map(([label, count]) => ({ i, label, count }))
    );
    for (const { i, label } of ballot.sort((a, b) => b.count - a.count)) {
      if (!assigned.has(i) && !used.has(label)) {
        assigned.set(i, label);
        used.add(label);
      }
    }
    let next = 1;
    for (const i of votes.keys())
      if (!assigned.has(i)) {
        while (used.has('Speaker ' + next + part)) next++;
        const label = 'Speaker ' + next + part;
        assigned.set(i, label);
        used.add(label);
      }
    if ([...labels].some(label => !used.has(label))) continue;
    for (const [i, tally] of votes) {
      if ([...tally.values()].reduce((a, b) => a + b, 0) >= 5)
        established.add(i);
    }
    for (const [index, t] of rows.entries()) {
      const next = rows[index + 1];
      let i = membership.get(t);
      // A model boundary sometimes cuts off just a question word or
      // article. Only continue an unfinished phrase into an adjacent,
      // acoustically supported turn. Do not join completed responses.
      if (
        i === undefined &&
        !vectors.has(t) &&
        next &&
        t.end - t.start < 0.6 &&
        next.start - t.end <= 0.03 &&
        /^[a-z]/.test(next.text) &&
        /^(?:what|when|where|why|how|who|which)(?: (?:is|are|was|were|did|do|the|a|an)){0,2}$/i.test(
          t.text.trim()
        )
      )
        i = membership.get(next);
      if (i === undefined) continue;
      const label = assigned.get(i);
      if (label && label !== t.label) groups['turn/' + t.locator] = label;
    }
  }
  return groups;
}
// One bounded-memory decode per track. Spread the sample budget across
// turns, avoiding overlaps, edges, and long monologues dominating the profile.
async function sample(
  path: string,
  track: number,
  profiles: Profile[],
  signal: AbortSignal,
  vectors?: Map<Turn, number[]>
) {
  const windows = profiles
    .flatMap(profile => {
      const eligible = profile.turns.filter(t => t.end - t.start > 0.45);
      return eligible
        .map((t, i) => ({
          turn: t,
          profile:
            i % Math.ceil(eligible.length / 48) === 0 ? profile : undefined,
          start: t.start + 0.08,
          end: Math.min(t.start + 4, t.end - 0.08),
        }))
        .filter(w => vectors || w.profile);
    })
    .sort((a, b) => a.start - b.start);
  if (!windows.length) return;
  const child = spawn(
    mediaTool('ffmpeg'),
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-xerror',
      '-copyts',
      '-start_at_zero',
      ...recordingInput,
      '-i',
      path,
      '-map',
      '0:' + track,
      '-vn',
      '-af',
      'aresample=8000:async=1:first_pts=0',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-t',
      String(windows.reduce((v, w) => Math.max(v, w.end), 0)),
      '-f',
      's16le',
      'pipe:1',
    ],
    {
      signal,
      windowsHide: true,
      timeout: 300000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }
  );
  let tail = Buffer.alloc(0),
    offset = 0,
    k = 0;
  let frames: number[][] = [];
  function finish() {
    if (vectors && frames.length >= 12)
      vectors.set(windows[k].turn, median(frames));
    frames = [];
    k++;
  }
  await new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.stdout.on('error', reject);
    child.stdout.on('data', (b: Buffer) => {
      const data = Buffer.concat([tail, b]);
      let i = 0;
      for (; i + 640 <= data.length; i += 640, offset += 320) {
        const at = offset / 8000;
        while (k < windows.length && windows[k].end < at + 0.04) finish();
        const w = windows[k];
        if (
          !w ||
          at < w.start ||
          windows[k + 1]?.start < at + 0.04 ||
          windows[k - 1]?.end > at
        )
          continue;
        const f = features(data.subarray(i, i + 640));
        if (f) {
          w.profile?.samples.push(f);
          if (vectors) frames.push(f);
        }
      }
      tail = data.subarray(i);
    });
    child.once('close', code =>
      code === 0 ? resolve() : reject(new Error('Voice sampling unavailable'))
    );
  });
  if (k < windows.length) finish();
}
function centroid(p: Profile) {
  if (p.samples.length < 14) return;
  return p.samples[0].map((_, i) => {
    const col = p.samples.map(s => s[i]).sort((a, b) => a - b);
    const mid = col.slice(
      Math.floor(col.length * 0.15),
      Math.ceil(col.length * 0.85)
    );
    return mid.reduce((a, b) => a + b, 0) / mid.length;
  });
}
function distance(a: number[], b: number[]) {
  return (
    Math.abs(a[0] - b[0]) +
    Math.sqrt(a.slice(1).reduce((v, x, i) => v + (x - b[i + 1]) ** 2, 0) / 12)
  );
}
const name = '([A-Z][a-z]+(?: [A-Z][a-z]+){1,2})';
const intro = new RegExp(
  "^(?:My name is|This is|I am|I[’']m) " + name + '[.,!]?$',
  'u'
);
// A person merely appearing in a frame is not evidence they spoke.
const visibleSpeaker =
  /\b(?:woman|man|person) (?:in|wearing) (?:a |the )?(?:light |dark )?(red|white|blue|gray|grey|black|green|pink) (?:t-?shirt|shirt|jacket)\b[^.;]{0,65}\b(?:appears to (?:be speaking|speak)|mouth open (?:as if speaking|mid-speech)|is speaking)\b/gi;
const caption = new RegExp(
  '(?:^|[.:] )(?:Active speaker|Speaker caption|Speaking): ' + name + '[.]?$',
  'u'
);
export function profilesFor({ turns, frames }: Input) {
  const profiles = new Map<string, Profile>();
  let i = 0;
  for (const t of turns) {
    const id = t.track + '/' + t.label;
    const p = profiles.get(id) ?? {
      track: t.track,
      part: t.part,
      label: t.label,
      anchors: new Set<string>(),
      visible: new Map<string, number>(),
      turns: [] as Turn[],
      samples: [],
    };
    p.turns.push(t);
    profiles.set(id, p);
    const who = intro.exec(t.text.trim())?.[1];
    if (who) p.anchors.add(who);
    while (i < frames.length && frames[i].at < t.start) i++;
    for (let j = i; j < frames.length && frames[j].at < t.end; j++) {
      const f = frames[j],
        label = caption.exec(f.text)?.[1];
      const clues = [...f.text.matchAll(visibleSpeaker)];
      if (!label && !clues.length) continue;
      if (
        turns.some(
          other => other !== t && other.start <= f.at && other.end > f.at
        )
      )
        continue;
      if (label) p.anchors.add(label);
      if (clues.length === 1) {
        const color = clues[0][1].toLowerCase().replace('grey', 'gray');
        p.visible.set(color, (p.visible.get(color) ?? 0) + 1);
      }
    }
  }
  return [...profiles.values()];
}
export function reconcile(profiles: Profile[]): Groups {
  const groups: Groups = {};
  const centers = profiles.map(centroid);
  const nearest = profiles.map((a, i) =>
    profiles
      .flatMap((b, j) => {
        if (i === j || a.track !== b.track || !centers[i] || !centers[j])
          return [];
        return [{ j, d: distance(centers[i], centers[j]) }];
      })
      .sort((a, b) => a.d - b.d)
  );
  const unambiguous = (i: number, j: number) => {
    const list = nearest[i].filter(
      x => profiles[x.j].part === profiles[j].part
    );
    return list[0]?.j === j && (!list[1] || list[1].d >= list[0].d + 0.055);
  };
  const clusters = profiles.map((_, i) => [i]);
  // Require mutual, unambiguous matches. Never build transitive chains
  // through similar voices or use a matching local speaker number as proof.
  for (const [i, a] of profiles.entries()) {
    for (const { j, d } of nearest[i]) {
      if (d > 0.16) break;
      if (i >= j || clusters[i] === clusters[j]) continue;
      const b = profiles[j];
      if (new Set([...a.anchors, ...b.anchors]).size > 1) continue;
      const together = [...a.turns, ...b.turns].sort(
        (x, y) => x.start - y.start
      );
      let continuous = false,
        conflict = false;
      for (let k = 1; k < together.length; k++) {
        const x = together[k - 1],
          y = together[k];
        if (x.label === y.label) continue;
        if (x.end > y.start || (x.text.endsWith('?') && y.start - x.end < 2))
          conflict = true;
        if (
          y.start - x.end < 0.45 &&
          /[,-]$/.test(x.text) &&
          /^[a-z]/.test(y.text)
        )
          continuous = true;
      }
      // Across a provider reset, compare the *boundary* before looking for
      // the nearest recording-wide average. An uninterrupted clause with
      // essentially no pause is stronger evidence than similar average pitch.
      const end = a.turns[a.turns.length - 1],
        start = b.turns[0];
      const bridge =
        a.part !== b.part &&
        start.start >= end.end &&
        start.start - end.end <= 0.03 &&
        /[,-]$/.test(end.text) &&
        /^(?:and|but|because|or|so|that|which|when|where|then)\b/.test(
          start.text
        ) &&
        a.samples.length >= 100 &&
        b.samples.length >= 100 &&
        !profiles.some(
          p =>
            p !== a &&
            p !== b &&
            p.track === a.track &&
            p.turns.some(t => t.start <= start.start && t.end >= end.end)
        );
      if (!bridge && (!unambiguous(i, j) || !unambiguous(j, i))) continue;
      const named = a.anchors.size && b.anchors.size;
      const visible = (p: Profile) =>
        [...p.visible].filter(([, hits]) => hits >= 2).map(([color]) => color);
      const av = visible(a),
        bv = visible(b);
      const visual = av.length === 1 && bv.length === 1 && av[0] === bv[0];
      if (av.length && bv.length && !visual) continue;
      if (
        conflict ||
        (!bridge &&
          !named &&
          !(
            (visual || (continuous && a.part !== b.part)) &&
            d < 0.1 &&
            a.samples.length >= 60 &&
            b.samples.length >= 60
          ))
      )
        continue;
      const joined = [...clusters[i], ...clusters[j]].sort((x, y) => x - y);
      // Require direct acoustic agreement with every member across parts.
      if (
        joined.length > 2 &&
        (new Set(joined.map(k => profiles[k].part)).size !== joined.length ||
          new Set(joined.flatMap(k => [...profiles[k].anchors])).size > 1 ||
          joined.some(x =>
            joined.some(
              y =>
                x !== y &&
                (!centers[x] ||
                  !centers[y] ||
                  !unambiguous(x, y) ||
                  distance(centers[x], centers[y]) > 0.1)
            )
          ))
      )
        continue;
      for (const k of joined) {
        clusters[k] = joined;
        if (k !== joined[0])
          groups[a.track + '/' + profiles[k].label] = profiles[joined[0]].label;
      }
    }
  }
  return groups;
}
export async function analyzeVoices(
  path: string,
  input: Input,
  signal: AbortSignal
) {
  const profiles = profilesFor(input);
  const perTurn: Groups = {};
  for (const track of new Set(profiles.map(p => p.track))) {
    const same = profiles.filter(p => p.track === track);
    const turns = input.turns.filter(t => t.track === track);
    const vectors = sparseTrack(turns) ? new Map<Turn, number[]>() : undefined;
    if (same.length > 1 || vectors)
      await sample(path, track, same, signal, vectors);
    if (vectors && !same.some(p => p.visible.size))
      Object.assign(perTurn, sparseGroups(turns, vectors));
  }
  return { ...reconcile(profiles), ...perTurn };
}
