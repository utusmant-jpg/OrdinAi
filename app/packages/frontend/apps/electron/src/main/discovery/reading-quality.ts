// Match a model's *whole response* or opening plan, not a quoted refusal
// within a transcript, exhibit or a court ruling.
export function unusableReading(value: string) {
  const text = value
    .replace(
      /^(?:Gemini )?(?:Sampled frame, )?machine observation \(verify against original\):\s*/i,
      ''
    )
    .trim();
  if (!text || /\[incomplete transcription\]/i.test(text)) return true;
  if (
    /^(?:given|due to|because of) (?:the )?(?:length|output|token|space) (?:constraints?|limits?|restrictions?)[,. ]+(?:I['’]ll|I will|I can|I must|I have to)\b/i.test(
      text
    )
  )
    return true;
  const words = text
    .split(/\n\s*(?:visible features|description|visual description)\s*:/i)[0]
    .replace(/^(?:transcription|visible text)\s*:\s*/i, '')
    .trim();
  if (
    /^(?:(?:i['’]m )?sorry[,!. ]+)?(?:i (?:can(?:not|['’]t)|am unable to)|i['’]m unable to|unable to) (?:provide|process|read|transcribe|comply|fulfill|assist|help|extract|output|complete|describe|analy[sz]e)\b[^\n]{0,500}$/i.test(
      words
    )
  )
    return true;
  // A tiny header followed by a description of dense index entries is not
  // a transcription. Require actual page/line references in the reading.
  return (
    words.length < 220 &&
    /\b(?:alphabetical index|index (?:page|headwords?|entries))\b/i.test(
      text
    ) &&
    /\b(?:columns?|headwords?|occurrence counts?|page:line)\b/i.test(text) &&
    !/\d+:\d+/.test(words)
  );
}
