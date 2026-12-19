// Match whole turns only. A greeting followed by a question still needs the
// normal evidence path. Do not infer intent from the length of a message.
export function socialReply(text: string): string | undefined {
  if (text.length > 100) return;
  const line = text
    .toLowerCase()
    .trim()
    .replace(/[.!?,…\s👋]+$/u, '')
    .replace(/\s+/g, ' ');
  if (
    /^(?:hi|hey|hello|good (?:morning|afternoon|evening))(?:,? (?:there|bro|ordin|everyone))?$/.test(
      line
    ) ||
    /^👋[.!\s]*$/u.test(text.trim())
  )
    return 'Hi! How can I help?';
  if (
    /^(?:i (?:just|only) (?:said|meant)|(?:i was )?just saying) (?:hi|hello|hey)(?:,? (?:bro|there|man))?$/.test(
      line
    )
  )
    return 'Got it. Hi!';
  if (
    /^(?:thanks|thank you|thx)(?:,? (?:bro|ordin|so much|a lot))?$/.test(line)
  )
    return 'You’re welcome!';
  if (/^(?:bye|goodbye|see you later)$/.test(line)) return 'Take care!';
  return;
}

// Remove only a standalone model aside at the end. Never delete a sentence
// about an evidentiary gap, a quotation, an actual marker or a user prompt.
const citationAside =
  /^(?:(?:there (?:were|are) no factual (?:statements|claims|assertions)(?: about the case)?(?: in (?:that|this) (?:reply|response|answer))?|(?:this|that) (?:reply|response|answer) (?:contains|makes) no factual (?:claims|statements)(?: about the case)?),? so )?(?:there (?:are|were) no |no )(?:\[S#\] )?(?:case |source )?citations?(?: to add| (?:are |were )?(?:needed|required|necessary|applicable))?\.?$/i;

// Older clients appended this paragraph to otherwise complete answers.
// Hide only the exact generated suffix, leaving stored chats untouched.
const oldFooter =
  /^I withheld details because the source readings are uncertain or disagree\. Check the original before relying on them((?: \[(?:E:|S)\d+\]){0,4})\.$/;

export function cleanCitationAside(text: string) {
  const end = text.trimEnd();
  const start = end.lastIndexOf('\n') + 1;
  if (end.length - start > 260) return text;
  const footer = oldFooter.exec(end.slice(start));
  if (footer) {
    const rest = end.slice(0, start).trimEnd();
    if (!rest)
      return (
        'I can’t confirm that detail' +
        (footer[1] ? ' from' + footer[1] : '') +
        '.'
      );
    if (
      end.slice(0, start).endsWith('\n\n') &&
      rest.split(/^\s*(?:```|~~~)/m).length % 2 !== 0
    )
      return rest;
  }
  if (!start) return text;
  const last = end
    .slice(start)
    .trim()
    .replace(/^[*_]+|[*_]+$/g, '')
    .replace(/^\((.*)\)\.?$/, '$1')
    .replace(/^note:\s*/i, '');
  if (!citationAside.test(last)) return text;
  const body = end.slice(0, start).trimEnd();
  if (!body || body.split(/^\s*(?:```|~~~)/m).length % 2 === 0) return text;
  return body;
}

// This exception is deliberately narrow. In particular a factual reply is
// never excused just because the model says citations were unnecessary.
export function isConversationalReply(text: string) {
  const body = cleanCitationAside(text).trim();
  if (body.length > 160) return false;
  return (
    /^(?:(?:hi|hey|hello)(?: there)?[!., ]*)?(?:how (?:can|may) i help(?: you)?(?: today)?\?|what (?:can i help you with|would you like to (?:do|work on|start with))\?|(?:which|what) (?:file|document|recording|witness|incident|report|page)(?: are you referring to| do you mean| should i (?:review|check|open|summarize))\?)$/i.test(
      body
    ) ||
    /^(?:hi|hello|hey|got it[.! ]+hi|you['’]re welcome|take care|no problem|happy to help|of course|glad to help)[.! ]*$/i.test(
      body
    )
  );
}
