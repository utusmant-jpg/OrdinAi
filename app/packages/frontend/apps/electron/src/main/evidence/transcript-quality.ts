// Long runs of identical words or phrases are a Whisper failure mode in
// quiet or noisy recordings. This flags a second listen, never a language.
export function transcriptLoop(text: string, strictOnly = false) {
  const tokens =
    text
      .toLowerCase()
      .replace(
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu,
        ' $& '
      )
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  for (let span = 1; span <= 12; span++) {
    let run = 0;
    for (let i = span; i < tokens.length; i++) {
      run = tokens[i] === tokens[i - span] ? run + 1 : 0;
      if (run >= (span === 1 ? 9 : 5 * span)) return true;
    }
  }
  // Punctuation, filler and a dropped word between repeats defeat a
  // strict run test. Require four non-overlapping six-word matches in
  // a short window. Use this only to request another listen.
  if (strictOnly || tokens.length < 24) return false;
  const seen = new Map<string, number[]>();
  for (let i = 0; i + 6 <= tokens.length; i++) {
    const key = tokens.slice(i, i + 6).join(' ');
    const starts = seen.get(key) ?? [];
    if (starts.length && i - starts[starts.length - 1] < 6) continue;
    starts.push(i);
    if (starts.length === 4) {
      if (i - starts[0] <= 42) return true;
      starts.shift();
    }
    seen.set(key, starts);
  }
  return false;
}

// A few tokens pinned to the end of a long window are a reason to
// verify against a shorter clip, even when the words look plausible.
export function sparseTail(
  words: { start: number }[],
  begin: number,
  end: number
) {
  return (
    end - begin >= 45 &&
    words.length > 0 &&
    words.length <= 5 &&
    words.every(w => w.start >= begin + (end - begin) / 2 && w.start < end)
  );
}
function seconds(locator: string) {
  return [...locator.matchAll(/(\d+):(\d+):(\d+(?:\.\d+)?)/g)].map(
    ([, h, m, s]) => Number(h) * 3600 + Number(m) * 60 + Number(s)
  );
}
export function overlapsSpeech(
  locator: string,
  range: { start: number; end: number }
) {
  if (!locator.startsWith('Audio ')) return false;
  const [start, end] = seconds(locator);
  return start < range.end && end > range.start;
}

// Speech turns and requested cuts rarely line up. Project only whole timed
// words, and only if this turn maps back to the saved text without omissions.
// Do this before voice grouping, while speaker numbers still match the words.
export function speechSlice(
  passage: { locator: string; text: string },
  words: { text: string; start: number; end: number; speaker?: number }[],
  range: { start: number; end: number }
) {
  const [start, end] = seconds(passage.locator);
  if (
    (start >= range.start && end <= range.end) ||
    !overlapsSpeech(passage.locator, range)
  )
    return;
  const body = passage.text.replace(
    /^(?:(?:Local|Gemini) )?Machine transcript(?: \(verify against original\))?:\s*/i,
    ''
  );
  const speaker = /^Speaker (\d+|unassigned)(?: \([^)]+\))?:\s*/i.exec(body);
  const label = Number(speaker?.[1]);
  const tokens = body
    .slice(speaker?.[0].length ?? 0)
    .trim()
    .split(/\s+/u);
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const timed = words
    .filter(
      w =>
        w.start >= start - 0.0005 &&
        w.start < end - 0.0005 &&
        (!label || w.speaker === undefined || w.speaker === label)
    )
    .flatMap(w =>
      w.text
        .trim()
        .split(/\s+/u)
        .map(text => ({ text, start: w.start, end: w.end }))
    );
  if (
    !timed.length ||
    tokens.length !== timed.length ||
    timed.some(
      (w, i) =>
        !(w.end > w.start) ||
        w.end > end + 0.0005 ||
        norm(w.text) !== norm(tokens[i]) ||
        (i > 0 && (w.start < timed[i - 1].start || w.end < timed[i - 1].end))
    )
  )
    return null;
  const first = timed.findIndex(w => w.start >= range.start);
  const last = timed.findLastIndex(w => w.end <= range.end);
  if (first < 0 || last < first) return null;
  return {
    start: timed[first].start,
    end: timed[last].end,
    text: tokens.slice(first, last + 1).join(' '),
  };
}

export function staleSpeech(value: {
  kind: string;
  model?: string;
  speechVerifiedWindow?: true;
  words?: { start: number }[];
  passages: { text: string; locator: string }[];
}) {
  return (
    value.kind === 'speech' &&
    value.model === 'whisper-1' &&
    !value.speechVerifiedWindow &&
    value.passages.some(p => {
      if (p.locator.includes('speech segment')) return false;
      if (transcriptLoop(p.text)) return true;
      if (!value.words?.length || !p.text.startsWith('Machine transcript'))
        return false;
      const [start, end] = seconds(p.locator);
      return sparseTail(
        value.words.filter(w => w.start >= start && w.start < end),
        start,
        end
      );
    })
  );
}

// A provider sometimes returns one long paragraph plus word timings
// which omit words. Attach navigation hints only at unique, ordered
// three-word matches. The verbatim text and citation locators stay intact.
export function speechAnchors(
  text: string,
  words: { text: string; start: number }[]
) {
  const normalize = (s: string) =>
    s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const tokens = [...text.matchAll(/\S+/gu)];
  const values = tokens.map(t => normalize(t[0]));
  const keys = words.map(w => normalize(w.text));
  const positions = (list: string[]) => {
    const map = new Map<string, number>();
    for (let i = 0; i + 2 < list.length; i++) {
      const slice = list.slice(i, i + 3);
      if (slice.some(w => !w)) continue;
      const key = slice.join(' ');
      map.set(key, map.has(key) ? -1 : i);
    }
    return map;
  };
  const spoken = positions(keys);
  const anchors: { offset: number; seconds: number }[] = [];
  for (const [key, index] of positions(values)) {
    const i = spoken.get(key);
    if (index < 0 || i === undefined || i < 0) continue;
    const start = words[i].start;
    if (!Number.isFinite(start) || start < 0) continue;
    if (!index && i !== 0) continue;
    if (index && !/[.?!]$/.test(tokens[index - 1][0])) continue;
    if (start - (anchors.at(-1)?.seconds ?? -Infinity) < 10) continue;
    anchors.push({ offset: tokens[index].index, seconds: start });
  }
  return anchors;
}

// A split recheck may still return the same phrase over and over, even
// switching scripts. Keep the provider result in the journal for audit.
// Never expose these fragments as dialogue in search or transcript export.
export function checkedSpeech<T extends { locator: string; text: string }>(
  rows: T[]
) {
  const gap =
    'Whisper 1 could not reliably distinguish speech in this interval.';
  if (!rows.some(p => p.text.startsWith(gap))) return rows;
  const plain = rows.map(p =>
    p.text.startsWith('Machine transcript')
      ? p.text
          .slice(p.text.indexOf(':') + 1)
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]/gu, '')
      : ''
  );
  const looped = plain.map(s => {
    if (s.length < 18) return false;
    for (let n = 6; n <= Math.min(s.length / 2, 80); n++) {
      if (
        s.length >= n * 2.5 &&
        s
          .slice(0, n)
          .repeat(Math.ceil(s.length / n))
          .startsWith(s)
      )
        return true;
    }
    return false;
  });
  if (!looped.some(Boolean)) return rows;
  return rows.map((p, i) => {
    const token = plain[i];
    const fragment =
      token && token.length <= 8 && plain.filter(s => s === token).length >= 3;
    return looped[i] || fragment ? { ...p, text: gap } : p;
  });
}
