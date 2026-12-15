export const declinesDelegation = (text: string) =>
  /\b(?:do not|don['’]t|never|without|no|avoid|skip)\s+(?:(?:use|using|ask|asking|consult|consulting|involve|involving)\s+)?(?:(?:an?|any|other|another|the|additional)\s+)*(?:delegat\w*|agents?|bots?|specialists?)\b/i.test(
    text
  );

// Internal jobs never resolve a saved bot profile or a browser session.
export const deepTaskId = 'ordin-deep-analysis';
export function deepAssignment(input: string) {
  const prompt = input.trim();
  if (
    !prompt ||
    /^(?:remember|always|never)\b/i.test(prompt) ||
    declinesDelegation(prompt) ||
    /\b(?:no|without|skip|avoid|don't|don’t|do not|never)\s+(?:(?:use|run|using|any|the|in)\s+)*(?:sub[- ]?agents?|background|deep (?:review|analysis))\b/i.test(
      prompt
    )
  )
    return;
  const explicit =
    /^\/deep\b/i.test(prompt) ||
    /\b(?:sub[- ]?agents?|in (?:the )?background|parallel (?:review|analysis)|second (?:opinion|review))\b/i.test(
      prompt
    );
  const extensive =
    /\b(?:full|deep(?:er)?|in[- ]depth|comprehensive|exhaustive|thorough|detailed|complete)\s+(?:case |evidence |forensic |discovery |record |video |legal )*(?:analysis|review|investigation|comparison|breakdown|audit)\b|\b(?:analy[sz]e|review|compare|audit|cross[- ]?check)\b.{0,90}\b(?:every|all|entire|thoroughly|in depth|in detail|exhaustively)\b/i.test(
      prompt
    );
  const complex =
    [
      /\b(?:timeline|chronolog\w*)\b/i,
      /\b(?:compare|reconcile|cross[- ]?reference)\b/i,
      /\b(?:contradict\w*|discrepanc\w*|inconsisten\w*)\b/i,
      /\b(?:gaps|omissions|missing)\b/i,
    ].filter(r => r.test(prompt)).length >= 3;
  if (
    explicit ||
    ((extensive || complex) &&
      !/\b(?:short|brief|quick|one sentence)\b/i.test(prompt))
  )
    return { id: deepTaskId, prompt: prompt.replace(/^\/deep\s+/i, '') };
  return undefined;
}
