import type { CaseCitation } from '../workspace-state';

// Processing metadata belongs on the source, outside any quoted wording.
export function spokenOrWritten(text: string) {
  return text.replace(
    /^\s*(?:(?:Local )?Machine transcript|(?:Sampled frame,\s*)?Machine observation)\s*\((?:verify against original|test)\):\s*(?:Transcription:\s*)?/i,
    ''
  );
}

// A title is metadata. Strip it before testing the actual claims, never
// include it in the passage used to verify an event date or identifier.
export function withoutTitles(body: string, sources: CaseCitation[]) {
  let content = body;
  for (const source of sources) {
    const name = source.sourceName;
    if (!name) continue;
    const stem = name.replace(/\.[a-z\d]{1,8}$/i, '');
    // A bare number, code or date is not enough to identify a document.
    const titles = [name];
    if (
      stem !== name &&
      /\s/.test(stem) &&
      /\b\p{L}{3,}\b/u.test(stem) &&
      /\d/.test(stem) &&
      !/^(?:case|invoice|account|report|badge|receipt|identifier|code|number|plate|date|time)\s+\S+$/i.test(
        stem
      ) &&
      !/^(?:[a-z]+\.?\s+\d{1,2},?\s+\d{4})$/i.test(stem)
    )
      titles.push(stem);
    for (const title of titles) {
      const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      content = content.replace(
        new RegExp(
          '(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_]|\\.\\w)',
          'giu'
        ),
        ' '
      );
    }
  }
  return content;
}

const clock =
  /(?<![\d:])(?:(\d{1,4}):)?(\d{1,3}):([0-5]\d)(?:\.(\d{1,6}))?(?!\d|:\d|\.\d)/g;
function micros(m: readonly (string | undefined)[]) {
  return (
    ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1e6 +
    Number((m[4] ?? '').padEnd(6, '0'))
  );
}

const posture =
  /\b(?:stands?|stood|standing|seated|sits?|sat|sitting|kneels?|knelt|kneeling|crouch(?:es|ed|ing)?)\b/gi;
const person =
  /\b(?:woman|man|lady|male|female|girl|boy|adult|child|person|people|officer|detective|deputy|interviewer|presenter|witness|suspect|defendant)\b/gi;
function poses(text: string) {
  return [...text.matchAll(posture)].flatMap(m => {
    const before =
      text
        .slice(Math.max(0, m.index - 72), m.index)
        .split(/[;.!?]/)
        .at(-1) ?? '';
    const subject = [...before.matchAll(person)].at(-1)?.[0].toLowerCase();
    const word = m[0].toLowerCase();
    if (
      !subject &&
      !/^(?:standing|sitting|seated|kneeling|crouching)$/.test(word)
    )
      return [];
    if (
      !subject &&
      /^(?: order| water| room| rule| objection)\b/i.test(
        text.slice(m.index + word.length)
      )
    )
      return [];
    const kind = word.startsWith('st')
      ? 'stand'
      : word.startsWith('s')
        ? 'sit'
        : word.startsWith('k')
          ? 'kneel'
          : 'crouch';
    const qualified =
      /\b(?:not|isn['’]t|cannot|unclear|uncertain|whether|possibly|maybe|could be|might be|appears? to be)\b/i.test(
        before
      );
    return [{ subject, kind, qualified }];
  });
}

// The right image at the right offset does not establish everything a
// speaker says about it. Require visible posture in that specific sample.
export function supportedPosture(body: string, sources: CaseCitation[]) {
  const frames = sources.filter(s =>
    /^(?:Frame at|Image|Photo)\b/i.test(s.locator)
  );
  if (
    !frames.length &&
    (!sources.some(s => /^Audio\b/i.test(s.locator)) ||
      !/\b(?:visible|visually|frame|shows?|pictured|depicts?)\b/i.test(body))
  )
    return true;
  for (const clause of body.split(
    /;|\s+(?=(?:at |by )(?:exactly )?\d+:\d\d)/i
  )) {
    const claims = poses(clause);
    if (!claims.length) continue;
    const offsets = [...clause.matchAll(clock)];
    if (offsets.length > 1) return false;
    const candidates = frames.filter(s => {
      if (!offsets.length) return true;
      const location = [...s.locator.matchAll(clock)][0];
      if (!location) return false;
      return offsets[0][4]
        ? micros(location) === micros(offsets[0])
        : Math.floor(micros(location) / 1e6) ===
            Math.floor(micros(offsets[0]) / 1e6);
    });
    if (
      !candidates.some(s => {
        const visible = poses(spokenOrWritten(s.text));
        return claims.every(claim =>
          visible.some(
            v =>
              v.kind === claim.kind &&
              (!claim.subject || claim.subject === v.subject) &&
              !v.qualified &&
              !claim.qualified
          )
        );
      })
    )
      return false;
  }
  return true;
}

// MM:SS and HH:MM:SS are two representations of an elapsed offset.
// A whole second may be inside a speech interval or the displayed second
// of a precise frame. A fractional endpoint must match at full precision.
export function checkOffsets(body: string, sources: CaseCitation[]) {
  const intervals = sources
    .filter(s => /^(?:Audio|Frame|Video)\b/i.test(s.locator))
    .map(s => [...s.locator.matchAll(clock)].map(micros))
    .filter(times => times.length);
  let supported = true;
  const plain = body.replace(
    clock,
    (value, hour, minute, _second, fraction, pos) => {
      const after = body.slice(pos + value.length);
      const before = body.slice(0, pos);
      const iso = /\d{4}-\d\d-\d\dT$/.exec(before);
      if (iso) {
        const stamp = iso[0] + value + (after.startsWith('Z') ? 'Z' : '');
        if (!sources.some(s => s.text.includes(stamp))) supported = false;
        return ' ';
      }
      const wallTime = /^\s*(?:[ap]\.?m\.?\b|hrs?\b|hours\b|UTC\b|Z\b)/i.test(
        after
      );
      if (
        (!intervals.length && !hour && !fraction) ||
        (wallTime && !intervals.length)
      )
        return value;
      const literal = new RegExp(
        '(?<![\\d:])' + value.replace('.', '\\.') + '(?![\\d:]|\\.\\d)'
      );
      if (sources.some(s => literal.test(s.text))) return ' ';
      // A minute read from an on-screen clock can be written without
      // seconds. Never substitute it for the elapsed time of the frame.
      if (
        !hour &&
        !fraction &&
        Number(minute) < 24 &&
        /\b(?:displayed|overlay(?: reads)?|clock(?: reads)?|printed(?: time)?)\s*[:=]?\s*\**$/i.test(
          before
        ) &&
        sources.some(
          s =>
            s.locator.startsWith('Frame at ') &&
            new RegExp('(?<![\\d:])' + value + ':[0-5]\\d(?![\\d:])').test(
              s.text
            )
        )
      )
        return ' ';
      const stamp = micros([value, hour, minute, _second, fraction]);
      if (
        wallTime ||
        (hour && Number(minute) > 59) ||
        !intervals.some(([start, end = start]) =>
          fraction
            ? stamp === start || stamp === end
            : stamp >= Math.floor(start / 1e6) * 1e6 && stamp <= end
        )
      )
        supported = false;
      return ' ';
    }
  );
  // Preserve the date for calendar checks, but never parse the ISO time
  // separator as part of a hyphenated case number.
  return supported
    ? plain.replace(/(\d{4}-\d\d-\d\d)T (?=Z?\b|\s|$|[.,)])/g, '$1 ')
    : undefined;
}
