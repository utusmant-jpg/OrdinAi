import type {
  CaseBrain,
  CaseBrainFact,
  CaseBrainPerson,
} from '../../shared/ordin-case-brain';

// Retrieval cues only. Related words are useful for finding a passage to
// compare, never for deciding that two events, people or meanings are equal.
const concepts = [
  'vehicle car auto automobile sedan suv truck van minivan pickup',
  'drive drove driven driving motorist driver operator',
  'leave left leaving depart departed departure fled flee exited',
  'arrive arrived arrival reached entered approached',
  'residence home house apartment dwelling condo',
  'phone cellphone smartphone mobile handset cellular',
  'call calls called rang dialed phoned telephone',
  'dispatch dispatcher 911 emergency cad',
  'bodycam bodycamera bwc axon',
  'cctv surveillance camera footage video recording recorded',
  'police cop deputy officer trooper detective patrol',
  'permission permitted authorized consent consented agreed allowed approval',
  'withdraw withdrew withdrawn rescinded revoked revoke',
  'searched searching search inspected examined inspection looked',
  'arrest arrested custody custodial detained detention handcuffs handcuffed',
  'interview interviewed interrogation interrogated questioned questioning asked',
  'statement stated said testified testimony reported told described account',
  'right rights miranda warning warned',
  'lawyer attorney counsel representation',
  'witness eyewitness bystander observer',
  'identified identification recognize recognized named lineup',
  'saw see observed witnessed noticed watched visible',
  'payment paid benefit reward incentive promise promised deal leniency immunity',
  'refuse refused denied denial rejected declined disputed',
  'injuries injury hurt bruises bruising wounded trauma',
  'paramedic ambulance hospital ems medical treatment',
  'drunk intoxicated impairment impaired alcohol sobriety bac',
  'retrieve retrieved found recovered located seized collected',
  'fingerprint fingerprints latent prints',
  'lab laboratory forensic analysis testing results',
  'wrote written handwritten letter correspondence memo',
  'contradiction conflict inconsistent conflicting discrepancy disputed recanted',
  'missing unavailable omitted absent incomplete gap gaps',
];
const semantic = new Map<string, string[]>();
for (const [id, group] of concepts.entries()) {
  for (const word of group.split(' ')) {
    semantic.set(word, [...(semantic.get(word) ?? []), '@' + id]);
  }
}
const common = new Set(
  'the and for that with this from was were are has have had but his her its they them their there what when where which who whom how why did does into onto than then also been being about before after over under any all can could would should will may might shall she him you your our out per very just says case'.split(
    ' '
  )
);
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‐-―−]/gu, '-');
const phrase = (value: string) =>
  normalize(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const negative =
  /\b(?:no|not|never|without|denied|declined|refused|revoked|withdrew|cannot|\w+n['’]t)\b/i;

function features(input: string) {
  const value = normalize(input)
    .replace(/\bbody[- ](?:worn[- ])?cam(?:era)?\b/g, 'bodycam')
    .replace(/\b(?:cell|mobile) phone\b/g, 'cellphone')
    .replace(/\b9[- ]1[- ]1\b/g, '911');
  const terms = new Set<string>();
  // Whole identifiers outrank partial numeric matches. Keep the raw words
  // too, so a different ID needn't hide a contrary assertion.
  for (const [id] of value.matchAll(/[\p{L}\p{N}]+(?:[-./][\p{L}\p{N}]+)+/gu))
    if (/\d/.test(id)) terms.add('#' + id);
  for (const [, h, m, s, period] of value.matchAll(
    /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?\b/g
  )) {
    const hour = period
      ? (Number(h) % 12) + (period === 'p' ? 12 : 0)
      : Number(h);
    terms.add('#' + hour + ':' + m);
    if (s) terms.add('#' + hour + ':' + m + ':' + s);
  }
  for (const word of value.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if ((word.length > 2 || /\d/.test(word)) && !common.has(word))
      terms.add(word);
    for (const term of semantic.get(word) ?? []) terms.add(term);
  }
  return { terms, negative: negative.test(value) };
}

type Features = ReturnType<typeof features>;
type Query = Map<string, number>;
export function contextQuery(input: string, people: CaseBrainPerson[]) {
  const query: Query = new Map();
  for (const term of features(input).terms) {
    query.set(
      term,
      term.startsWith('#')
        ? 18
        : term.startsWith('@')
          ? 2.5
          : /\d{3}/.test(term)
            ? 7
            : 2
    );
  }
  const body = ' ' + phrase(input) + ' ';
  // Do not expand a shared nickname to several unrelated people.
  const aliases = new Map<string, CaseBrainPerson | null>();
  for (const person of people) {
    for (const name of [person.name, ...person.aliases]) {
      const key = phrase(name);
      if (key.length < 2 || !body.includes(' ' + key + ' ')) continue;
      if (!aliases.has(key)) aliases.set(key, person);
      else if (aliases.get(key) !== person) aliases.set(key, null);
    }
  }
  for (const person of new Set(aliases.values())) {
    if (!person) continue;
    for (const name of [person.name, ...person.aliases]) {
      for (const word of features(name).terms) {
        if (!word.startsWith('@'))
          query.set(word, Math.max(query.get(word) ?? 0, 5));
      }
    }
  }
  return query;
}
function similarity(query: Query, vector: Features) {
  let score = 0;
  for (const word of vector.terms) score += query.get(word) ?? 0;
  // Damp long passages that happen to match more words. Don't remove
  // negative accounts when the question is affirmative or vice versa.
  return score / Math.sqrt(8 + vector.terms.size);
}

export function contextScore(query: Query, value: string) {
  return query.size ? similarity(query, features(value)) : 0;
}

export function relevantPeople(
  people: CaseBrainPerson[],
  input: string,
  limit = 3200
) {
  const query = contextQuery(input, people);
  const body = ' ' + phrase(input) + ' ';
  const named = (name: string) => {
    const key = phrase(name);
    return key.length >= 2 && body.includes(' ' + key + ' ');
  };
  const ranked = people
    .map(person => {
      const names = [person.name, ...person.aliases];
      return {
        person,
        score:
          contextScore(query, names.join(' ')) + (names.some(named) ? 20 : 0),
      };
    })
    .sort((a, b) => b.score - a.score);
  const selected: CaseBrainPerson[] = [];
  for (const { person } of ranked) {
    if (limit < 32) break;
    const aliases = [...person.aliases]
      .sort(
        (a, b) =>
          Number(named(b)) - Number(named(a)) ||
          contextScore(query, b) - contextScore(query, a)
      )
      .slice(0, 4);
    const cost = Buffer.byteLength(person.name + aliases.join(', ')) + 36;
    if (cost > limit) continue;
    limit -= cost;
    selected.push({ ...person, aliases });
  }
  return selected;
}

type Evidence = {
  text: string;
  quote: string;
  vector: Features;
};
export type ContextCache = WeakMap<CaseBrainFact, Evidence>;

/** Sparse, local retrieval. Cache features only on the specific record, not
 * by file ID or text. Retired records drop out immediately on a supplement. */
export function relevantItems(
  brain: CaseBrain,
  input: string,
  cache: ContextCache
) {
  const query = contextQuery(input, brain.people);
  type Candidate = {
    entry: CaseBrainFact;
    text: string;
    score: number;
    negative: boolean;
    timeline: boolean;
  };
  const candidates: Candidate[] = [];
  const add = (entry: CaseBrainFact, when?: string) => {
    const source = entry.citations[0];
    if (!source || source.projectId !== brain.projectId) return;
    const text = when ? when + ': ' + entry.text : entry.text;
    let saved = cache.get(entry);
    if (!saved || saved.text !== text || saved.quote !== source.quote) {
      saved = {
        text,
        quote: source.quote,
        vector: features(text + ' ' + source.quote),
      };
      cache.set(entry, saved);
    }
    const score = similarity(query, saved.vector);
    if (score > 0)
      candidates.push({
        entry,
        text,
        score,
        negative: saved.vector.negative,
        timeline: !!when,
      });
  };
  for (const entry of brain.facts) add(entry);
  for (const entry of brain.timeline) add(entry, entry.when);
  candidates.sort((a, b) => b.score - a.score);
  // Reserve space for dissenting accounts and timelines, then spread
  // attention over exhibits before filling the remaining prompt by score.
  const priority = new Set<Candidate>();
  const represented = new Set<string>();
  for (const candidate of candidates) {
    const group = String(candidate.timeline) + ':' + String(candidate.negative);
    if (!represented.has(group)) {
      priority.add(candidate);
      represented.add(group);
    }
  }
  const sources = new Set<string>();
  for (const candidate of candidates) {
    const id = candidate.entry.citations[0].sourceId;
    if (!sources.has(id)) {
      priority.add(candidate);
      sources.add(id);
    }
  }
  const selected: { entry: CaseBrainFact; text: string; label: string }[] = [];
  // Share a bounded UTF-8 prompt envelope with the incoming batch.
  // Cost includes every quoted field and the K label/separators.
  let budget = Math.max(
    4000,
    Math.min(14000, 23000 - Buffer.byteLength(input))
  );
  const take = (candidate: Candidate) => {
    const { entry, text } = candidate;
    const source = entry.citations[0];
    const cost =
      Buffer.byteLength(
        text + source.quote + source.sourceName + source.locator
      ) + 28;
    if (cost > budget) return;
    budget -= cost;
    selected.push({ entry, text, label: 'K' + (selected.length + 1) });
  };
  for (const candidate of priority) {
    if (budget < 28) break;
    take(candidate);
  }
  for (const candidate of candidates) {
    if (budget < 28) break;
    if (!priority.has(candidate)) take(candidate);
  }
  return selected;
}
