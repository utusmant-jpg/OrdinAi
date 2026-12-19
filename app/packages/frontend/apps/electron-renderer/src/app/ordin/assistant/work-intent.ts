/**
 * Whether counsel asked Ordin to make or change something (a file, a deck, a
 * chart, a picture) rather than to answer a question. Work mode gives the
 * model the work tools and more time.
 */
const MAKE =
  /\b(?:make|create|draft|write|prepare|build|generate|produce|put together|design|draw|render|turn (?:this|it|that|the \w+) into|convert|export|lay out|mock up|show (?:me )?(?:a|an|the|all|every|each|on a|in a|as a|it as|this as|them)|visuali[sz]e|plot|chart|graph|map out|sketch|redo|revise|update|edit|change|add|fix|reformat|restyle|tidy|shorten|expand)\b/i;
const THING =
  /\b(?:docx?|word(?: file| document)?|memo(?:randum)?|motion|brief|letter|report|summary sheet|outline document|pleading|declaration|affidavit|notice|subpoena|exhibit list|index|binder|cover sheet|powerpoint|power point|pptx?|slides?|deck|presentation|keynote|spreadsheet|excel|xlsx|workbook|table|pdf|chart|graph|plot|timeline|time line|chronology chart|diagram|flow ?chart|map|route|distance|gallery|grid of|photos? of|pictures? of|images? of|faces?|mugshots?|infographic|poster|one-pager|handout|visual|picture|image|figure|illustration|drawing|scene|layout|org chart|relationship|network|storyboard)\b/i;
const FORMAT =
  /(?:\.(?:docx|pptx|xlsx)\b|\b(?:in|as|into) (?:a|an|one) (?:word(?: doc(?:ument)?| file)?|docx|pdf|power ?point|pptx|slide deck|deck|presentation|spreadsheet|excel(?: file| sheet)?|xlsx|workbook|chart|graph|timeline|diagram|picture|image|memo|one-pager|handout|table)\b|\bon (?:a )?map\b)/i;

// A still is a deliverable even when the request follows a question.
// Match a command with an image noun, not "is the driver still there?".
const STILL_REQUEST =
  /\b(?:show|display|give|grab|pull|extract|capture|take|save|export|make|create|send)\b(?:\s+(?:me|us|a|an|the|that|this|actual|original|exact|video|clear|single|first|last|next|full|cropped|high-resolution|\d+)){0,6}\s+(?:stills?|frames?|screenshots?|snapshots?)\b/i;

export function wantsWork(prompt: string, conversationHasWork = false) {
  const text = prompt.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (
    /\bgive (?:me |us )?(?:a |the )?(?:visual|graphic|chart|diagram)\b/i.test(
      text
    ) ||
    FORMAT.test(text)
  )
    return true;
  // A short chronological answer with a citation for each date can be
  // returned in the conversation. Explicit visual/file requests still win.
  if (
    /\btimeline\b/i.test(text) &&
    /\b(?:dates? in (?:chronological )?order|what dates?|when (?:was|were))\b/i.test(
      text
    ) &&
    !/\b(?:download|make a file|visual|picture|document|image|graph|pdf|word|chart|table|excel|spreadsheet|slides?)\b/i.test(
      text
    )
  )
    return false;
  // A question about what someone did ("Did the officer add anything to
  // the report?") is not a request, unless it asks Ordin to do something.
  const factQuestion =
    /^(?:did|does|do|was|were|is|are|has|have|had|who|when|where|why|which|whose)\b/i.test(
      text
    ) && !/\byou\b/i.test(text);
  for (const [index, clause] of text.split(/[.?!;]\s+/).entries()) {
    if (!STILL_REQUEST.test(clause)) continue;
    if (/\b(?:do not|don['’]?t|never)\b/i.test(clause)) continue;
    if (!factQuestion || index > 0) return true;
  }
  if (!factQuestion && MAKE.test(text) && THING.test(text)) return true;
  // A page cited as evidence is not an edit to a previous work product.
  if (
    /\b(?:timeline|chronology|sequence of events)\b/i.test(text) &&
    /\b(?:cite|citations?|sources?)\b/i.test(text) &&
    !/\b(?:slide|download|change|edit|revise|update|longer|shorter|add|replace|remove)\b/i.test(
      text
    )
  )
    return false;
  // "How far is the house from the scene?" needs the route tool.
  if (/\bhow (?:far|long (?:would|does|did) it take)\b/i.test(text))
    return true;
  // A follow-up about a file already made ("make slide 3 bigger").
  if (
    conversationHasWork &&
    /\b(?:slide|page|section|paragraph|heading|title|chart|picture|image|table|row|column|sheet|font|colou?r|bigger|smaller|shorter|longer|bold|move|swap|replace|remove|delete|again)\b/i.test(
      text
    )
  )
    return true;
  return false;
}

/**
 * Budgets for making something. A file (memo, deck, sheet) gets the most; a
 * picture in the reply a little. Past them Ordin delivers what it has.
 */
export const WORK_MAX_STEPS = 24;
export const WORK_MAX_TOOL_CALLS = 40;
export const WORK_TIME_BUDGET_MS = 8 * 60 * 1000;
export const PICTURE_MAX_STEPS = 12;
export const PICTURE_MAX_TOOL_CALLS = 16;
export const PICTURE_TIME_BUDGET_MS = 4 * 60 * 1000;

/** Counsel named a file or asked to save one, rather than to see something. */
export function wantsFile(prompt: string) {
  return /\b(?:word|docx?|document|memo(?:randum)?|motion|brief|letter|pleading|declaration|affidavit|power ?point|pptx?|slides?|deck|presentation|excel|xlsx|spreadsheet|workbook|pdf|file|save|export|print|download)\b/i.test(
    prompt
  );
}

// "Each person" is a request for speaker coverage, not a file-by-file pass.
export function wantsIndividualReadings(prompt: string) {
  return /\b(?:file[- ]by[- ]file|one (?:file )?at a time|exhaustive(?:ly)?|(?:all|each|every) (?:of )?(?:(?:the|these|my|our|individual|single|case|\d+) )*(?:files?|documents?|reports?|recordings?|videos?|audios?|exhibits?|clips?|body ?cams?|pdfs?)|(?:full|deep|in[- ]depth|complete|comprehensive) (?:analysis|review|audit))\b/i.test(
    prompt
  );
}
