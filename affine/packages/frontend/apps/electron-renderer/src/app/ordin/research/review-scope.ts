import type { ResearchSource } from "@affine/electron/ordin-research";

import {
  requestedAuthorities,
  requestedDates,
  requestedJurisdictions,
} from "../agents/research-scope";
import { requestedSections } from "../assistant/research-plan";

const opinionTerms = {
  plurality: /\bpluralit(?:y|ies)\b/i,
  concurrence: /\bconcurr(?:ing|ences?)\b/i,
  dissent: /\bdissent(?:ing|s)?\b/i,
};
type Part = keyof typeof opinionTerms;
const parts = Object.keys(opinionTerms) as Part[];

const normalize = (value: string) => value.toLowerCase().replace(/[.\s§]/g, "");
const statutes = (value: string) =>
  requestedSections(value.replace(/U\.S\. Code/gi, "U.S.C.")).map((s) => ({
    base: s.title + " U.S.C. § " + s.section,
    subsection: s.subsection,
  }));

export function reviewScope(question: string) {
  // Keep original tasks inside the reviewer packet. Only controlled labels
  // or ordinal numbers from this checklist can appear in the response.
  const questions = question
    .split(
      /\?\s+|\n+|;\s+|\s+and\s+(?=(?:how|what|when|why|where|who|can|does|would|which)\b)/i,
    )
    .map((s) => s.trim())
    .filter((s) => /[a-z]{3}/i.test(s));
  const sections = statutes(question);
  const reporters = requestedAuthorities(question);
  // Manually approved questions can mention parties with no reporter.
  // Never use a bare caption in a new query or return it as a citation.
  const captions =
    question.match(
      /\b(?:United States|[\p{L}’'-]+)\s+v(?:s)?\.\s+(?:United States|[\p{L}’'-]+)/giu,
    ) ?? [];
  const checks = [
    ...(captions.length > reporters.length
      ? captions.map((name, i) => ({
          label: "named case " + (i + 1),
          task:
            "Check that the retrieved decision itself is " +
            name +
            " using the caption or official heading. A reference in another opinion is insufficient.",
        }))
      : []),
    ...requestedJurisdictions(question).map((court) => ({
      label: court,
      task: "Relevant authority in " + court,
    })),
    ...requestedDates(question).map((date) => ({
      label: date,
      task: "Support within the requested timeframe " + date,
    })),
    ...(questions.length > 1
      ? questions.map((task, i) => ({ label: "question " + (i + 1), task }))
      : []),
    ...(/\b(?:compar(?:e|ing|ison)|contrast|distinguish|difference(?:s)? between)\b/i.test(
      question,
    )
      ? [
          {
            label: "the comparison",
            task: "A material basis of comparison for the requested authorities or issues",
          },
        ]
      : []),
  ].map((item, i) => ({ ...item, id: i + 1 }));
  return {
    authorities: [...new Set([...reporters, ...sections.map((s) => s.base)])],
    subsections: sections.filter((s) => s.subsection),
    checks,
    opinions: parts.filter((part) => opinionTerms[part].test(question)),
    contrary:
      /\b(?:contrary (?:cases?|authority|holdings?|decisions?|precedent)|adverse (?:authority|cases?|decisions?)|counterprecedent|opposing (?:cases?|authority))\b/i.test(
        question,
      ),
  };
}
type Scope = ReturnType<typeof reviewScope>;

// A citation inside another opinion cannot supply the requested authority.
// Compare complete locators, so 542 U.S. 6000 never matches 542 U.S. 600.
function sourceKeys(row: ResearchSource) {
  const header = row.citation || row.title;
  if (row.excerptKind === "statute")
    return statutes(header).map((s) => normalize(s.base));
  if (row.excerptKind !== "opinion") return [];
  if (!row.citation && /lookup link/i.test(row.title)) return [];
  return requestedAuthorities(header).map(normalize);
}

export function prioritize<T extends { row: ResearchSource }>(
  scope: Scope,
  list: T[],
) {
  if (!scope.authorities.length) return list;
  // Include at least one record from each decision before additional
  // opinions, preserving stable R numbers throughout prompt and display.
  const order = scope.authorities.map(normalize);
  const groups = order.map(() => [] as T[]);
  const other: T[] = [];
  for (const entry of list) {
    const keys = sourceKeys(entry.row);
    const index = order.findIndex((cite) => keys.includes(cite));
    (groups[index] ?? other).push(entry);
  }
  return [
    ...groups.flatMap((g) => g.slice(0, 1)),
    ...groups.flatMap((g) => g.slice(1)),
    ...other,
  ];
}

export function opinionLabel(text: string) {
  return parts.find((part) => opinionTerms[part].test(text));
}

export function requestedCitation(scope: Scope, row: ResearchSource) {
  const keys = sourceKeys(row);
  return scope.authorities.find((cite) => keys.includes(normalize(cite)));
}

// Use only an isolated opinion's own introduction, never a running head
// or a reference to a different judge inside the opinion.
export function separateAuthor(row: ResearchSource) {
  if (
    row.excerptKind !== "opinion" ||
    !/ · (Plurality|Concurring|Dissenting) opinion$/i.test(row.title)
  )
    return;
  return row.excerpt
    ?.match(
      /^(?:\[PDF page \d+\]\s*)?(?:\[…\]\s*)?(?:the )?((?:chief )?justice\s+[\p{L}’'-]{1,35})(?=,|\s+announced the judgment)/iu,
    )?.[1]
    .replace(/\s+/g, " ");
}

// Never infer coverage from the search results. Only support attached to a
// surviving, independently checked proposition counts toward the answer.
export function missingCoverage(
  scope: Scope,
  claims: { ref: number; text: string; pin?: string }[],
  rows: ResearchSource[],
  contrary: boolean,
  answered: number[][],
) {
  const covered = new Set(claims.flatMap((c) => sourceKeys(rows[c.ref - 1])));
  const missing = scope.authorities.filter(
    (key) => !covered.has(normalize(key)),
  );
  for (const { base, subsection } of scope.subsections) {
    const key = normalize(base);
    if (
      covered.has(key) &&
      !claims.some(
        (c) =>
          c.pin?.startsWith(subsection) &&
          sourceKeys(rows[c.ref - 1]).includes(key),
      )
    )
      missing.push(base + subsection);
  }
  for (const part of scope.opinions) {
    if (
      !claims.some(
        (c) =>
          opinionLabel(c.text) === part &&
          (!scope.authorities.length ||
            requestedCitation(scope, rows[c.ref - 1])),
      )
    )
      missing.push("the " + part + " opinion");
  }
  // Two concurrences in the same judgment can apply different tests.
  for (const [i, row] of rows.entries()) {
    const part = opinionLabel(row.title.split(" · ").at(-1) ?? "");
    const author = separateAuthor(row);
    if (
      !part ||
      !author ||
      !scope.opinions.includes(part) ||
      (scope.authorities.length && !requestedCitation(scope, row))
    )
      continue;
    if (
      claims.some((c) => opinionLabel(c.text) === part && c.ref !== i + 1) &&
      !claims.some((c) => c.ref === i + 1 && opinionLabel(c.text) === part)
    )
      missing.push(author + "’s " + part);
  }
  if (scope.contrary && !contrary) missing.push("contrary authority");
  for (const check of scope.checks) {
    const count = answered.filter((ids) => ids.includes(check.id)).length;
    if (count < (check.label === "the comparison" ? 2 : 1))
      missing.push(check.label);
  }
  if (missing.length)
    return (
      "I couldn’t verify " +
      new Intl.ListFormat("en", { type: "conjunction" }).format(missing) +
      " from these sources."
    );
  return;
}
