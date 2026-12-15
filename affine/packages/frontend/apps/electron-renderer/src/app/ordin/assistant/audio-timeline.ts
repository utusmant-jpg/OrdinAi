import { recordingKind } from '@affine/electron/ordin-recordings';

// Quick chat retains the processed attachment in the thread, not a case file.
// Render from the original timed turns even after an intervening model answer.
export function transcriptTarget<T extends { name: string }>(
  prompt: string,
  files: readonly T[]
) {
  const recordings = files.filter(f => recordingKind(f.name));
  const named = recordings.filter(f =>
    prompt.toLowerCase().includes(f.name.toLowerCase())
  );
  const wantsAudio = /\baudio\b/i.test(prompt);
  const wantsVideo = /\bvideo\b/i.test(prompt);
  const target = named.length
    ? named
    : wantsAudio === wantsVideo
      ? recordings
      : recordings.filter(
          f => recordingKind(f.name) === (wantsAudio ? 'audio' : 'video')
        );
  if (target.length !== 1) return;
  const file = target[0];
  if (
    (recordingKind(file.name) !== 'audio' || files.length > 1) &&
    !/\btranscrib|\btranscript/i.test(prompt)
  )
    return;
  const start = prompt.toLowerCase().indexOf(file.name.toLowerCase());
  if (start >= 0)
    prompt = (
      prompt.slice(0, start) +
      ' ' +
      prompt.slice(start + file.name.length)
    ).replace(/\s+/g, ' ');

  if (
    !/^(?:(?:ok|please|try to|can you|could you|give|make|create|draw|show|me|us|the|a|an|best|full|whole|it|as|of|this|audio|video|recording|in|for|that|now)\s+)*(?:visual(?:ization)?|timeline|transcript(?:ion)?|transcribe)(?:\s+(?:best|please|of|the|this|audio|video|recording|for|now|timeline|visual|it|full))*[?.! ]*$/i.test(
      prompt.trim()
    )
  )
    return;
  return file;
}

export function audioTimeline(
  prompt: string,
  files: readonly { name: string; note?: string }[]
) {
  const file = transcriptTarget(prompt, files);
  if (!file) return;
  const clean = (s: string) =>
    s.replace(/[\r\n]+/g, ' ').replace(/([\\|*_[\]<>\x60])/g, '\\$1');
  const turns = [
    ...(file.note ?? '').matchAll(
      /^Audio (\d+:\d+:\d+(?:\.\d+)?[–-]\d+:\d+:\d+(?:\.\d+)?)[^\n]*\n(?:Gemini )?Machine transcript(?: \(verify against original\))?:\s*(?:(Speaker \d+(?: \([^\n]*?\))?):\s*)?([^\n]+(?:\n(?!\n|Audio )[^\n]+)*)/gim
    ),
  ];
  if (!turns.length)
    return 'This recording has no timed speech in the saved attachment.';
  return [
    '**' + clean(file.name) + '** · Audio timeline',
    '',
    '| Time | Speaker | Transcript |',
    '| --- | --- | --- |',
    ...turns.map(
      ([, time, speaker, line]) =>
        '| ' + time + ' | ' + clean(speaker || '—') + ' | ' + clean(line) + ' |'
    ),
  ].join('\n');
}
