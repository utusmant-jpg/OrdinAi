import {
  criminalAppealsCourt,
  publicResearchCourts,
  stateAppellateCourts,
} from '@affine/electron/ordin-research';

import { federalCircuits } from './matter-jurisdiction';

/** Courts searched together in one public search. */
export const MAX_COURTS = 6;
const courts = publicResearchCourts as Record<string, string>;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/\bu\.?\s*s\.?\b/g, 'us')
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const ordinals = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
];

/** The names a lawyer may type for each court, normalized. */
const aliases: [string, string][] = Object.entries(courts).flatMap(
  ([id, label]) => {
    const names = new Set([normalize(label), id]);
    const plain = normalize(label.replace(/^U\.S\.\s+/, ''));
    names.add(plain);
    const circuit = /^U\.S\. (\w+) Circuit$/.exec(label)?.[1]?.toLowerCase();
    const number = circuit ? ordinals.indexOf(circuit) + 1 : 0;
    if (number) {
      names.add(number + ' circuit');
      names.add(number + ' cir');
      names.add(circuit + ' cir');
    }
    if (Object.hasOwn(stateAppellateCourts, id)) {
      // "ohio app", "ohio ct app", "ohio appeals court", "ohio appellate".
      const state = stateOf(id);
      if (state) {
        const plain = normalize(state);
        const suffixes = /criminal/i.test(label)
          ? ['crim app', 'ct crim app', 'criminal appeals']
          : /civil/i.test(label)
            ? ['civ app', 'ct civ app', 'civil appeals']
            : /commonwealth/i.test(label)
              ? ['commw ct', 'commonwealth']
              : [
                  'app',
                  'ct app',
                  'appeals',
                  'appeals court',
                  'appellate',
                  'appellate court',
                  'court of appeals',
                  'court of appeal',
                ];
        for (const suffix of suffixes) names.add(plain + ' ' + suffix);
      }
      return [...names].map(name => [name, id] as [string, string]);
    }
    // "Ohio" alone names the state's highest court.
    const state = /^(.+?) (?:Supreme|Court of)/.exec(label)?.[1];
    if (state && !label.startsWith('U.S.')) names.add(normalize(state));
    if (id === 'scotus') {
      names.add('supreme court of the united states');
      names.add('united states supreme court');
      names.add('scotus');
    }
    if (id === 'cadc') names.add('dc circuit');
    return [...names].map(name => [name, id] as [string, string]);
  }
);

/** The state an intermediate appellate court sits in. */
function stateOf(id: string) {
  const label = stateAppellateCourts[id] ?? '';
  return Object.keys(federalCircuits)
    .sort((a, b) => b.length - a.length)
    .find(name => label.startsWith(name + ' '));
}

/** A state's intermediate appellate court for criminal appeals, if any. */
export function stateAppealsCourt(state: string) {
  if (Object.hasOwn(criminalAppealsCourt, state))
    return criminalAppealsCourt[state] || undefined;
  return Object.keys(stateAppellateCourts).find(id => stateOf(id) === state);
}

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      previous = current;
    }
  }
  return row[b.length];
}

/**
 * The court a typed name means, forgiving small spelling mistakes:
 * "ohio suprme court", "6th cir" and "scotus" all resolve.
 */
export function resolveCourt(text: string): string | undefined {
  const typed = normalize(text);
  if (!typed) return undefined;
  const words = typed.split(' ').length;
  let best: { id: string; score: number } | undefined;
  for (const [name, id] of aliases) {
    if (name === typed) return id;
    // "kentuky suprme" is read against "kentucky supreme", the start of
    // "kentucky supreme court", as well as the whole name.
    const start = name.split(' ').slice(0, words).join(' ');
    const score = Math.min(
      distance(typed, name) / Math.max(name.length, 1),
      words > 1 && typed.length >= 6 && start !== name
        ? distance(typed, start) / Math.max(start.length, 1) + 0.01
        : 1
    );
    if (!best || score < best.score) best = { id, score };
  }
  return best && best.score <= 0.25 ? best.id : undefined;
}

/** A few courts whose names start like the typed text, for suggestions. */
export function suggestCourts(text: string, chosen: readonly string[]) {
  const typed = normalize(text);
  if (typed.length < 2) return [];
  const out: string[] = [];
  for (const [name, id] of aliases)
    if (
      (name.startsWith(typed) || name.includes(' ' + typed)) &&
      !chosen.includes(id) &&
      !out.includes(id)
    )
      out.push(id);
  const fixed = resolveCourt(text);
  if (fixed && !chosen.includes(fixed) && !out.includes(fixed))
    out.unshift(fixed);
  return out.slice(0, 4);
}

export function courtLabel(id: string) {
  return courts[id] ?? id;
}

/**
 * The courts to search for a matter: its state's highest court, the
 * state's intermediate court of appeals (where most criminal appeals are
 * decided), the U.S. Supreme Court, and the federal circuit that state sits
 * in. A circuit matter searches that circuit and the Supreme Court.
 */
export function defaultCourts(jurisdiction?: string): string[] {
  const text = jurisdiction?.trim();
  if (!text) return [];
  const out: string[] = [];
  const add = (id?: string) => {
    if (id && !out.includes(id)) out.push(id);
  };
  const state = Object.keys(federalCircuits).find(
    name => normalize(name) === normalize(text)
  );
  if (state) {
    add(resolveCourt(state));
    add(stateAppealsCourt(state));
    add('scotus');
    add(resolveCourt(federalCircuits[state]));
  } else if (!/^federal$/i.test(text)) add(resolveCourt(text));
  add('scotus');
  return out.slice(0, MAX_COURTS);
}

/** Space-separated CourtListener court ids, as its search takes them. */
export function validCourtList(value: string | undefined) {
  if (!value) return false;
  const ids = value.split(' ');
  return (
    ids.length <= MAX_COURTS &&
    new Set(ids).size === ids.length &&
    ids.every(id => Object.hasOwn(courts, id))
  );
}
