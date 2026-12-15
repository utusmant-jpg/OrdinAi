import type { ResearchSource } from '@affine/electron/ordin-research';

/**
 * A plain-English search that names a case ("Tennessee v. Garner") lets the
 * provider rank other cases that only share a party's name. These checks run
 * on the device, keep the provider's order, and only label: a result is
 * marked when it shares a party name with a case named in the question and
 * nothing else with the question.
 */

// Words that name a kind of party rather than one party.
const genericParty = new Set([
  'state',
  'states',
  'united',
  'people',
  'commonwealth',
  'city',
  'county',
  'village',
  'township',
  'department',
  'board',
  'inc',
  'co',
  'corp',
  'company',
  'ohio',
  'america',
  'the',
  'of',
  'in',
  're',
  'ex',
  'rel',
]);
const stopWords = new Set([
  'about',
  'after',
  'against',
  'also',
  'any',
  'are',
  'because',
  'been',
  'before',
  'being',
  'between',
  'case',
  'cases',
  'court',
  'courts',
  'does',
  'from',
  'have',
  'into',
  'law',
  'other',
  'over',
  'should',
  'that',
  'their',
  'them',
  'there',
  'these',
  'this',
  'under',
  'what',
  'when',
  'where',
  'which',
  'while',
  'with',
  'would',
]);

const sentenceWords = new Set([
  'is',
  'in',
  'see',
  'under',
  'does',
  'did',
  'was',
  'and',
  'the',
  'whether',
  'cf',
  'compare',
  'after',
  'following',
  'like',
  'how',
  'why',
  'what',
  'when',
  'per',
  'apply',
  'applying',
  'distinguish',
]);
const caseName =
  /\b((?:[A-Z][\w.'&-]*\s+){0,3}[A-Z][\w.'&-]*)\s+v(?:s)?\.?\s+((?:[A-Z][\w.'&-]*\s*){1,4})/g;

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z][a-z'-]+/g) ?? [];
}
/** The distinctive party words of a case name, such as ["tennessee", "garner"]. */
function parties(side: string) {
  return words(side).filter(
    word => word.length >= 3 && !genericParty.has(word)
  );
}

export type NamedCase = {
  name: string;
  parties: string[];
  /** The distinctive party word on each side of the "v.", where there is one. */
  sides: [string | undefined, string | undefined];
};

/** Cases the question names, such as Tennessee v. Garner. */
export function namedCases(question: string): NamedCase[] {
  const found: NamedCase[] = [];
  for (const match of question.matchAll(caseName)) {
    // "Is State v. Smith…", "Under Graham v. Connor…": the case starts later.
    const left = match[1]
      .trim()
      .split(/\s+/)
      .filter(
        (_word, index, all) =>
          !all
            .slice(0, index + 1)
            .every(item => sentenceWords.has(item.toLowerCase()))
      )
      .join(' ');
    if (!left) continue;
    const right = match[2].trim().replace(/[\s,.;:]+$/, '');
    const sides: NamedCase['sides'] = [parties(left).at(-1), parties(right)[0]];
    const names = sides.filter((word): word is string => !!word);
    if (!names.length) continue;
    const name = left + ' v. ' + right;
    if (!found.some(item => item.name === name))
      found.push({ name, parties: names, sides });
  }
  return found;
}

/** The same word with plural and tense endings removed: forced → forc. */
function stem(word: string) {
  let base = word.replace(/'s$/, '');
  if (base.length > 4 && /[^s]s$/.test(base)) base = base.slice(0, -1);
  base = base.replace(/(?:ing|ed)$/, '');
  return base.length > 3 ? base.replace(/e$/, '') : base;
}
function hasWord(text: string, word: string) {
  return words(text).includes(word);
}

/**
 * Marks results that only share a party name with a case the question names,
 * and returns the named cases that no result is.
 */
export function checkNamedCases(question: string, sources: ResearchSource[]) {
  const named = namedCases(question);
  if (!named.length) return { missing: [] as string[] };
  const nameWords = new Set(named.flatMap(item => words(item.name)));
  const subject = new Set(
    words(question)
      .filter(
        word => word.length >= 4 && !stopWords.has(word) && !nameWords.has(word)
      )
      .map(stem)
  );
  // Each party on its own side: "Garner v. SL Tennessee" is not Tennessee v.
  // Garner.
  const isNamedCase = (source: ResearchSource, item: NamedCase) => {
    const [first, ...rest] = source.title.split(/\s+v(?:s)?\.?\s+/);
    const second = rest.join(' v. ');
    return (
      !!second &&
      (!item.sides[0] || hasWord(first, item.sides[0])) &&
      (!item.sides[1] || hasWord(second, item.sides[1]))
    );
  };
  for (const source of sources) {
    if (named.some(item => isNamedCase(source, item))) continue;
    const shared = named
      .flatMap(item => item.parties)
      .find(party => hasWord(source.title, party));
    if (!shared || !subject.size) continue;
    const body = [
      source.excerpt,
      source.holding,
      ...(source.topics ?? []),
      ...(source.keyCite?.headnotes ?? []),
    ]
      .filter(Boolean)
      .join(' ');
    if (!words(body).some(word => subject.has(stem(word))))
      source.nameOnly = shared[0].toUpperCase() + shared.slice(1);
  }
  return {
    missing: named
      .filter(item => !sources.some(source => isNamedCase(source, item)))
      .map(item => item.name),
  };
}

/** One sentence for counsel when a case named in the question is not listed. */
export function missingCasesNote(missing: string[], provider: string) {
  if (!missing.length) return '';
  const list =
    missing.length === 1
      ? missing[0]
      : missing.slice(0, -1).join(', ') + ' and ' + missing.at(-1);
  return (
    ' ' +
    list +
    (missing.length === 1
      ? ', named in your question, is'
      : ', named in your question, are') +
    ' not among them. To open ' +
    (missing.length === 1 ? 'it' : 'them') +
    ', search ' +
    provider +
    ' for ' +
    (missing.length === 1 ? 'its citation' : 'their citations') +
    '.'
  );
}
