// A U.S. Reports PDF can contain several distinct opinions. Split only at
// full opinion introductions. A running header (e.g. "Kennedy, J.,
// concurring") often appears *before* the preceding opinion ends.
export function separateOpinions(
  text: string,
  question: string,
  incomplete = false
) {
  const parts: { label: string; excerpt: string }[] = [];
  if (
    !/\b(?:plurality|concurr\w*|dissent\w*|separate opinions?)\b/i.test(
      question
    )
  )
    return parts;
  const headings = [
    ...text.matchAll(
      /^(?:the )?(?:chief )?justice\s+[\p{L}’' -]{1,35}?(?:\s+announced the judgment of the court\s+and delivered an opinion, in which [^.]{1,250}? join(?:ed)?|,\s*(?:with whom [^.]{1,250}? joins?,\s*)?(?:concurring(?: in (?:the )?judgment)?|dissenting))\./gimu
    ),
  ];
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];
    const plurality = /announced the judgment/i.test(heading[0]);
    const label = plurality
      ? 'Plurality opinion'
      : /dissenting/i.test(heading[0])
        ? 'Dissenting opinion'
        : 'Concurring opinion';
    if (plurality) {
      // "announced the judgment" alone does not establish a plurality.
      const joined = heading[0].split(/in which /i)[1].replace(/-\s*\n/g, '');
      const count = joined.match(/\bjustice\b/gi)?.length ?? 0;
      if (!count || count > 3 || !/\bplurality\b/i.test(text)) continue;
    } else if (
      !/\bseparate opinions?\b/i.test(question) &&
      !(label === 'Dissenting opinion' ? /\bdissent/i : /\bconcurr/i).test(
        question
      )
    )
      continue;
    const page = text.lastIndexOf('[PDF page ', heading.index);
    if (page < 0) continue;
    const marker = text.slice(page, text.indexOf(']', page) + 1);
    const end = headings[i + 1]?.index ?? text.length;
    const body = text.slice(heading.index, end).trim();
    // Leave a visible break at every omission, including when the heading
    // starts halfway down a page. Retain the page marker for every quote.
    let excerpt = marker + ' […]\n' + body;
    if (excerpt.length > 11960) {
      const tail = text.indexOf('[PDF page ', end - 11400);
      if (tail < 0 || tail >= end) continue;
      excerpt =
        marker +
        ' […]\n' +
        heading[0] +
        '\n[…]\n' +
        text.slice(tail, end).trim();
    }
    parts.push({ label, excerpt: excerpt + (incomplete ? ' […]' : '') });
  }
  return parts;
}
