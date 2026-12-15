import { requestedEvents } from './event-dates';

const overview =
  /\b(?:explain|summari[sz]e|overview|summary|walk me through|what happened)\b/i;
const matter = /\b(?:case|discovery|record|evidence|matter)\b/i;
const comparison =
  /\b(?:discrepanc(?:y|ies)|inconsistenc(?:y|ies)|contradictions?|conflicting accounts?)\b/i;
const exactLookup =
  /"[^"\r\n]+"|“[^”\r\n]+”|\b\w+[./_-]\w*\d\w*\b|\b\w*\d\w*[./_-]\w+\b/u;

export function wantsCaseReview(question: string) {
  return (
    !exactLookup.test(question) &&
    ((overview.test(question) && matter.test(question)) ||
      /^\s*(?:please\s+)?(?:tell me )?what happened[?.!\s]*$/i.test(question) ||
      (comparison.test(question) && !requestedEvents(question).length))
  );
}

export function caseReviewCoverage(
  searchableFiles: number,
  representedFiles: number
) {
  const omitted = searchableFiles - representedFiles;
  return (
    'This is an excerpt-based review, not a review of the full originals.' +
    (omitted > 0
      ? ` ${omitted} files with searchable passages are not in this packet.`
      : '') +
    ' Other passages may be missing even from files included here.'
  );
}

export function relatedCasePassages<T>(
  excerpts: readonly {
    passage: T;
    words: string[];
    text: string;
  }[]
): T[] {
  const postings = new Map<string, number[] | null>();
  const MAX_COMMON_FILES = 8;
  const MAX_PAIRS = 12;
  for (const [index, entry] of excerpts.entries()) {
    for (const word of entry.words) {
      const matches = postings.get(word);
      if (matches === null) continue;
      if (!matches) postings.set(word, [index]);
      else if (matches.length < MAX_COMMON_FILES) matches.push(index);
      else postings.set(word, null);
    }
  }
  const pairs: { left: number; right: number; score: number }[] = [];
  for (const [left, entry] of excerpts.entries()) {
    const comparable = new Map<number, { hits: number; score: number }>();
    for (const word of entry.words) {
      const matches = postings.get(word);
      if (!matches || matches.length < 2) continue;
      for (const right of matches) {
        if (right <= left) continue;
        const pair = comparable.get(right) ?? { hits: 0, score: 0 };
        pair.hits++;
        pair.score += MAX_COMMON_FILES / matches.length;
        comparable.set(right, pair);
      }
    }
    for (const [right, { hits, score }] of comparable) {
      if (hits < 2 || entry.text === excerpts[right].text) continue;
      if (pairs.length === MAX_PAIRS && score <= pairs[pairs.length - 1].score)
        continue;
      pairs.push({ left, right, score });
      pairs.sort((a, b) => b.score - a.score);
      if (pairs.length > MAX_PAIRS) pairs.pop();
    }
  }
  const selected = new Set<number>();
  for (const { left, right } of pairs) {
    const needed = Number(!selected.has(left)) + Number(!selected.has(right));
    if (selected.size + needed > MAX_PAIRS) continue;
    selected.add(left);
    selected.add(right);
  }
  return [...selected].map(index => excerpts[index].passage);
}

export const caseReviewInstructions = [
  'Give a case overview from this packet, not a complete review of discovery. Answer the asked questions directly before supporting detail. State the packet scope and relevant omissions once, compactly, and only where they affect the answer. If relevant facts are not supported, say what you could not assess. Name any listed unprepared or unreadable exhibits when stating those omissions.',
  'Attribute accounts and observations to their sources. Distinguish documented events, witness claims, and your inferences. Separate a chronology from discrepancies and open questions.',
  'Call two accounts a conflict only if they answer the same factual question about the same event incompatibly. Compare time bases, locations, viewpoint, uncertainty, and what each source actually claims. Silence, missing evidence, different levels of detail, or descriptions of different moments are not conflicts.',
  'Classify every apparent account difference into exactly one of three categories. Use **Contradiction:** only for incompatible claims about the same fact and event; use **Clock offset:** when the difference can be explained by different device or recording clocks, time zones, offsets, or clock drift; use **Not a contradiction:** for different moments, duplicate wording, different levels of detail, or unrelated events. Never call a clock offset or lookalike nonissue a contradiction.',
  'Write each category as a separate bullet using this exact form with the actual claims in the bullet: **Contradiction:** concise first statement [S#] — versus — concise incompatible second statement [S#]. Use the same two-sided citation form for **Clock offset:** and **Not a contradiction:** bullets, adding the clock explanation or non-contradiction reason after the second claim. Do not use “whereas”, “while”, or another prose contrast in place of that marker. Never output the placeholder words “first claim” or “second claim” instead of the statements. At every “versus” marker, state both positions in words; citations alone are not claims. Cite a distinct supporting passage from a different exhibit on each side. If comparison is not possible, list it as an open question, not as a conflict.',
  'If there is no supported discrepancy, say “No supported conflicts identified in this packet.” Never imply the rest of the case was checked or that no other conflict exists. Treat machine transcripts, OCR and sampled frames as leads to verify against originals, but do not undermine clear indexed content with generic verification doubts or hypothetical character confusion unsupported by the artifact. When the output is garbled, missing, or ambiguous, state the exact location and what cannot be read or established. When clear machine output is corroborated by independent non-machine text, do not hypothesize transcription or OCR character confusion; preserve only the specific coverage limits that actually remain.',
].join('\n');
