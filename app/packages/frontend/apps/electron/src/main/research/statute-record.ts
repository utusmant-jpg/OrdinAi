import type {
  exactUSCodeSection,
  ResearchPinpoint,
} from '../../shared/ordin-research';

export type Section = NonNullable<ReturnType<typeof exactUSCodeSection>> & {
  subsection?: string;
};

export function requestedSubsection(query: string) {
  return query
    .match(
      /\bU\.?\s*S\.?\s*C\.?\s*§?\s*\d+[a-z]{0,3}(?:-\d+[a-z]{0,3})?((?:\s*\([a-z\d]{1,6}\))+)/i
    )?.[1]
    .replace(/\s/g, '');
}

// Bound saved records without cutting a provision mid-sentence. A selected
// subpart stays together with its parent and siblings whenever it fits.
export function statuteRecord(
  paragraphs: string[],
  pinpoints: ResearchPinpoint[],
  requested?: string
) {
  const limit = 11500;
  const all = paragraphs.join('\n\n');
  const partial = all.length > limit;
  const focus = requested
    ? pinpoints.filter(pin => pin.label.startsWith(requested))
    : [];
  const top = requested?.match(/^\([a-z\d]+\)/i)?.[0];
  const family = top ? pinpoints.filter(pin => pin.label.startsWith(top)) : [];
  const order = [...new Set([...focus, ...family, ...pinpoints])];
  let remaining = 60000;
  const saved: ResearchPinpoint[] = [];
  for (const pin of order) {
    if (saved.length >= 80) break;
    if (
      pin.text.length > Math.min(6000, remaining) ||
      pin.label.length > 160 ||
      (pin.fragment && pin.fragment.length > 160)
    )
      continue;
    remaining -= pin.text.length;
    saved.push(pin);
  }
  let excerpt: string | undefined = all;
  if (partial) {
    let start = 0;
    for (const group of [family, focus]) {
      if (!group.length) continue;
      const first = paragraphs.indexOf(group[0].text);
      if (first < 0) continue;
      start = first;
      if (group.map(pin => pin.text).join('\n\n').length <= limit) break;
    }
    const lines: string[] = [];
    let length = 0;
    for (let i = start; i < paragraphs.length; i++) {
      length += paragraphs[i].length + 2;
      if (length > limit) break;
      lines.push(paragraphs[i]);
    }
    excerpt = lines.length
      ? (start > 0 ? '[…]\n\n' : '') +
        lines.join('\n\n') +
        (start + lines.length < paragraphs.length ? '\n\n[…]' : '')
      : undefined;
  }
  return {
    excerpt,
    pinpoints: saved,
    ...(partial ? { incomplete: true as const } : {}),
  };
}

const maxBytes = 2 * 1024 * 1024;
export async function boundedHtml(response: Response) {
  const body = response.body;
  if (
    !body ||
    !response.ok ||
    !/^text\/html(?:\s*;|$)/i.test(
      response.headers.get('content-type') ?? ''
    ) ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await body?.cancel();
    return;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
}
