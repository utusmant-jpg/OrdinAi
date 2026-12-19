/** Defaults for prose files, independent of the evidence and delivery checks. */
export function writingDefaults(request: string) {
  if (
    !/\b(?:docx?|word|documents?|memos?|memorand(?:um|a)|briefs?|motions?|pleadings?|declarations?|affidavits?|letters?|reports?|pdf)\b/i.test(
      request
    )
  )
    return '';
  const structure = /\b(?:letters?|client updates?)\b/i.test(request)
    ? 'For a letter, address the intended recipient. When counsel requests a client letter without names use “Dear Client,” unless a different greeting was requested. Use a direct salutation and two or three short paragraphs, usually under 150 words. Ask for exactly the items counsel specified. Use conditional phrasing if possession or authorship is unclear. Omit internal notes, headings, legal citations and background unless requested. Do not add deadlines, delivery channels, appointments, extra items or names absent from the request.'
    : /\b(?:motion|brief|pleading)s?\b/i.test(request)
      ? 'For advocacy, lead with requested relief, then procedural posture, material facts, governing test, application, strongest counterargument and requested disposition. Use only supplied caption and court requirements.'
      : /\b(?:affidavit|declaration)s?\b/i.test(request)
        ? 'For a declaration, use numbered paragraphs limited to the declarant’s personal knowledge. Never supply testimony, signatures or attestation details.'
        : 'For a memo, use a descriptive subject, a short answer up front, material facts, analysis organized by issue, and concrete next steps. Omit empty sections. In a factual memo, lead with the key finding, compare accounts once, distinguish an absent record from proof something never occurred, then identify what would resolve the uncertainty. This file is based on factual material only. Do not add statutes, legal opinions, authority markers, charges or legal conclusions from memory or earlier conversations.';
  return [
    'Drafting defaults for this file. Follow the requested format and applicable saved preferences over these defaults. Always respect the evidence and source restrictions.',
    structure,
    'Write in short, direct sentences with informative headings and one point per paragraph. Attribute disputed claims to the source. Distinguish allegations, inferences and recommendations. Put the record cite beside the supported proposition. Never invent a charge, identity, deadline, citation or procedural fact. Skip irrelevant identifiers, internal tags, filenames as headings, boilerplate and repeated summaries.',
    'Use readable 12-point body text, ordinary paragraphs and restrained headings. Keep a short memo to one page where feasible. Avoid tables for narrative prose. Review for unsupported assumptions and layout problems. Fix all reported issues together. If the same checks persist after two revisions, use deliver_work and identify any remaining concerns instead of repeatedly rewriting the document.',
  ].join(' ');
}

/** Explicit instructions to draft without relying on the matter. */
export function excludesCaseBackground(request: string) {
  return /\b(?:no|without|omit|exclude|skip|do not (?:include|use)|don['’]t (?:include|use))\s+(?:any |the )?(?:legal (?:analysis|research)(?:,? (?:and|or) |, ))?(?:case|matter|project) (?:background|context|facts|details|files|history)\b|\b(?:generic|blank) (?:client )?(?:letter|template)\b/i.test(
    request
  );
}

/** The prompt is the sole source of deadlines for a no-background letter. */
export function addsLetterDeadline(request: string, body: string) {
  if (!/\bletters?\b/i.test(request)) return false;
  const deadlines =
    /\b(?:within|in the next|no later than|by|before|not later than)\s+(?:(?:the |next )?(?:\d{1,3}|a|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|thirty)\s+(?:(?:business|calendar)\s+)?(?:days?|weeks?|months?|hours?)|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:,? \d{4})?|\d{1,4}[/-]\d{1,2}[/-]\d{1,4}|tomorrow|today)\b/gi;
  const extract = (s: string) =>
    s.toLowerCase().replace(/\s+/g, ' ').match(deadlines) ?? [];
  const allowed = new Set(extract(request));
  return extract(body).some(value => !allowed.has(value));
}
