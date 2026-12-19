/**
 * Case tools have an evidence ledger, never a legal research ledger. These
 * signatures can reject an attempted shortcut, but can never verify a claim.
 * Chat can check citations against authorities supplied by the user.
 */
const namedAuthority = [
  // Full and short form reporter cites, including "575 U.S. at 357".
  /\b\d{1,4}\s+(?:u\.?\s*s\.?|s\.?\s*ct\.?|l\.?\s*ed\.?(?:\s*2d)?|f\.?(?:\s*(?:supp\.?|app['’]?x))?(?:\s*(?:2d|3d|4th))?|[anps]\.?\s*[ew]?\.?(?:\s*[23]d)?|so\.?(?:\s*[23]d)?|[a-z]{2,8}\.?(?:\s+st\.?)?\s+(?:2d|3d|4th|5th))\s*(?:at\s+)?\d{1,6}\b/i,
  /\b(?:19|20)\d\d(?:-[a-z]{2,20}-|\s+(?:wl|lexis)\s+)\d{1,}\b/i,
  /\b[\p{L}'’-]+\s+v(?:s)?\.\s+[\p{L}'’-]+|\b(?:state|people|commonwealth|united states) v\s+[a-z]/iu,
  /§+\s*\d|\b(?:\d+\s+)?(?:u\.?\s*s\.?\s*c\.?|c\.?\s*f\.?\s*r\.?|rev(?:ised)?\.?\s+code|[a-z.]+\s+code\s+(?:section|art\.?))\s*\d/i,
  /\b(?:fed\.?\s*r\.?\s*(?:civ\.?\s*p\.?|crim\.?\s*p\.?|evid\.?)|rule)\s*\d{1,4}\b/i,
  /\[\s*R\d+\s*\]|\b(?:id\.|supra|infra)\s+(?:at\s+)?\d+/i,
];
const legalConclusion = [
  /\b(?:law|amendment|constitution|statute|precedent|doctrine|case law|exclusionary rule)\s+(?:is|provides?|requires?|permits?|allows?|protects?|prohibits?|forbids?|bars?|mandates?|applies|compels?|establishes?|guarantees?|does|holds?)\b/i,
  /\b(?:supreme court|circuit|court)\s+(?:has |have )?(?:held|holds?|ruled|requires?|established|explained|decided)\b/i,
  /\b(?:violat(?:es?|ed)|under|pursuant to)\s+(?:the\s+)?(?:[a-z]+|\d+(?:st|nd|rd|th))\s+(?:amendment|law|statute|constitution)\b/i,
  /\b(?:suppression|exclusion|dismissal)\s+(?:is|was|would be|will be)\s+(?:not\s+)?(?:required|mandatory|warranted|automatic)\b/i,
  /\b(?:evidence|statements?)\s+(?:must|shall|should)\s+be\s+(?:suppressed|excluded)\b/i,
  /\b(?:is|was|were|are)\s+(?:unconstitutional|inadmissible|unlawful)\b/i,
];

const researchClaims = [
  /\b(?:research|review of (?:the )?(?:authorities|cases|opinions|case law|precedent)|legal search)\b.{0,55}\b(?:revealed|shows?|found|confirmed|identified|uncovered|located|yielded|established|verified|demonstrates?)\b/i,
  /\b(?:I|we)\s+(?:have\s+)?(?:researched|shepardized|keycited|verified|checked|reviewed|searched)\s+(?:the\s+)?(?:case law|authorities|citations?|pinpoints?|precedent|statutes?|legal databases?|reported decisions)\b/i,
  /\b(?:no|not any)\s+(?:[a-z]+\s+){0,3}(?:case law|authorit(?:y|ies)|precedent|decisions?|cases?|opinions?)\s+(?:(?:was|were|could be)\s+)?(?:exists?|directly|found|located|identified|on point)\b/i,
  /\b(?:citations?|quotations?|pinpoints?)\s+(?:(?:are|were|have been)\s+)?(?:drawn|taken|checked|verified)\b/i,
  /\b(?:remains?|still is)\s+good law\b/i,
];
export const needsResearch =
  'Attach or paste the relevant opinion, statute or research excerpt so I can analyze its wording and cite it.';
export const researchDraftTitle = 'Research memorandum — draft for review';

export function claimsResearch(text: string) {
  return researchClaims.some(pattern => pattern.test(text));
}

export function unsupportedLaw(text: string) {
  const clean = text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    // Headings in factual comparisons are often "what we hear vs. what
    // happened". Normalize that connective only, preserving any legal
    // assertions, party names and reporter cites elsewhere in the line.
    .replace(
      /\b(what (?:we |you |i )?(?:hear|heard|see|saw|can hear|can see|was said|was reported|is alleged|is claimed)) vs\. (?=what\b)/gi,
      '$1 versus '
    )
    .replace(
      /\b((?:caller['’]s )?(?:claims?|statements?|allegations?|reports?|audio|recording|transcript|observations?)) vs\. (?=(?:what\b|(?:verified |recorded |observed )?(?:facts?|evidence|observations?|reality|audio|video|recording)\b))/gi,
      '$1 versus '
    );
  return (
    claimsResearch(clean) ||
    namedAuthority.some(pattern => pattern.test(clean)) ||
    legalConclusion.some(pattern => pattern.test(clean))
  );
}

// Match only the matter identifiers in the evidence supplied for this turn.
// A reporter citation, a holding or a statement of law still requires support.
export function recordText(
  value: string,
  sources: readonly { text: string; sourceName?: string }[]
) {
  if (
    !sources.length ||
    /\b(?:held|holding|holds|pursuant|precedent|authority|under|requires?|ruled|establishes?)\b/i.test(
      value
    )
  )
    return value;
  const words = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\b(state|commonwealth|people) of [a-z]+(?=\s+vs?\b)/g, '$1')
      .replace(/\bvs\b/g, 'v')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return value.replace(
    /\b(?:19|20)\d\d-(?:cf|mm|ct|cv|cr|ca|cc|dr|sc|tr|fel)-\d+\b|\b(?:state|people|commonwealth|united states)(?: of [a-z]+)?\s+vs?\.?\s+[\p{L}'’-]+/giu,
    id => {
      const target = words(id);
      return sources.some(s =>
        [s.text, s.sourceName || ''].some(part =>
          (' ' + words(part) + ' ').includes(' ' + target + ' ')
        )
      )
        ? '[case identifier]'
        : id;
    }
  );
}
