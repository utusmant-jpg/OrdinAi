// Authorize side effects from this turn only. Neither a saved preference to
// share evidence nor a model tool call is a request to process an original.
export function mediaPermissions(question: string) {
  const q = question
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const savedOnly =
    /\b(?:saved|existing|indexed|prepared|already (?:read|processed|transcribed)|on file|previously (?:saved|indexed))\b.{0,50}\b(?:only|exclusively|alone)\b|\b(?:only|solely|just|limit(?:ed)? to|stick to|exclusively)\b.{0,50}\b(?:existing|saved|indexed|prepared|already|transcripts?|frames?|samples?)\b|\b(?:indexed|saved|transcript|frames?|text|read)[ -]only\b/.test(
      q
    ) ||
    /\b(?:do not|dont|never|without|no|avoid|skip)\b[^.!?]{0,55}\b(?:new|fresh|extra|additional|originals?|process\w*|send\w*|upload\w*|re-?check\w*|inspect\w*|(?:re-?)?transcri\w*|re-?analy\w*|listen\w*|provider\w*)\b/.test(
      q
    );
  const noPlayer =
    /\b(?:do not|dont|never|without|no|avoid|skip)\b[^.!?]{0,55}\b(?:open\w*|(?:auto[ -]?|re)?play\w*|watch\w*|show\w*|display\w*|pull\w* up|start\w*|viewer|player)\b|\b(?:in chat only|answer in chat|read[ -]only)\b/.test(
      q
    );
  const command =
    /(?:^|[.?!,;]\s*|\b(?:then|and|please|can you|could you|would you|can u|ok|now|just|only)\s+)(?:play|replay|repeat|run|watch|listen to|open|pull up|bring up|jump to|skip to|take me to|show|display)\b/.test(
      q.trim()
    );
  // A question about an earlier recheck ("Did you recheck the audio?")
  // must not authorize another one. Require an instruction in this turn.
  const recheck =
    !savedOnly &&
    /(?:^|[.?!,;]\s*|\b(?:then|and|please|can you|could you|would you|can u|ok|now|just|only|go ahead and)\s+)(?:re-?check|re-?inspect|re-?analy[sz]e|re-?transcribe|look (?:again|closely)|listen again|zoom in|double[ -]check|(?:check|inspect|read|verify (?:against|using)) (?:the )?(?:original|actual)|(?:run|do|get|make) a (?:fresh|new) (?:transcription|inspection|analysis))\b/.test(
      q
    );
  // An exclusion must survive the fallback for an unspecified medium.
  const noAudio =
    /\b(?:no|not|without|dont|ignore|avoid|exclude|skip)\b[^.!?]{0,50}\b(?:audio|sound|speech|transcri\w*|voices?)\b|\b(?:visuals?|frames?|picture|image)[ -]only\b/.test(
      q
    );
  const noFrames =
    /\b(?:no|not|without|dont|ignore|avoid|exclude|skip)\b[^.!?]{0,50}\b(?:visuals?|frames?|pictures?|images?|stills?)\b|\b(?:sound|speech|audio)[ -]only\b/.test(
      q
    );
  const audio =
    !noAudio &&
    /\b(?:audio|sounds?|transcri\w*|speech|spoken|voices?|said|say|hear|heard|listen|words?)\b/.test(
      q
    );
  const visual =
    !noFrames &&
    /\b(?:frames?|visible|visual(?:ly)?|pictures?|images?|stills?|see|on screen|shown|look|zoom)\b/.test(
      q
    );
  return {
    savedOnly,
    recheck,
    noPlayer,
    player: command && !noPlayer,
    audio: recheck && !noAudio && (audio || !visual),
    frame: recheck && !noFrames && (visual || !audio),
  };
}
