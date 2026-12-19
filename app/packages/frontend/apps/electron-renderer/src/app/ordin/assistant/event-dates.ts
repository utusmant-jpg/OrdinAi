// Identify the operation a date belongs to before counting it. A clerk's
// receipt and a signature on the same day are still two requested events.
const events = {
  signature: /\b(?:sig(?:n(?:ed|ing)?|nature)|execut(?:e|ed|ion))\b/i,
  filing:
    /\b(?:filed|filing|file (?:(?:it|this|that|the|a|an)\b)|docketed|court clerk accepted)\b/i,
  service: /\b(?:serv(?:e|ed|ice|ing))\b/i,
  hearing: /\bhearings?\b/i,
  receipt: /\breceiv(?:ed?|ing)\b/i,
  delivery: /\bdeliver(?:y|ed)?\b/i,
  arrest: /\barrest(?:ed)?\b/i,
  interview: /\binterview(?:ed)?\b/i,
};
export type DateEvent = keyof typeof events;
export function mentionsEvent(line: string, role: DateEvent) {
  return events[role].test(line);
}
export function requestedEvents(question: string) {
  if (
    !/\b(?:what|which)\s+(?:calendar\s+)?(?:day|dates?)\b|\bwhen (?:did|was|were|is|are)\b|\b(?:dates? of|both dates|give (?:me )?the dates)\b/i.test(
      question
    )
  )
    return [];
  const roles = (Object.keys(events) as DateEvent[]).filter(role =>
    mentionsEvent(question, role)
  );
  // "When was the interview?" may call for a recording offset. A file
  // as a noun is also ambiguous. Do not force an unrelated calendar date.
  if (
    roles.length < 2 ||
    !/\b(?:dates?|day|sign(?:ed|ing)?|filed|filing|signature)\b/i.test(question)
  )
    return [];
  return roles;
}
