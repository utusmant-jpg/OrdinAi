import type { CompanionWorkspaceState, WorkspaceRecord } from './projection';

const citationAtom =
  '(?:[SR]\\d{1,4}(?!\\d)|[EA]:[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![A-Za-z0-9._-]))';
const citationGroupSource = `\\[(?=${citationAtom}(?:\\s|,|;|\\]))[^\\]\\r\\n]{1,240}\\]`;
const citationGroup = new RegExp(citationGroupSource, 'g');
const citationMarker = new RegExp(citationAtom, 'g');

type Row = Record<string, unknown>;

type CitationResolution = Row & {
  marker: string;
  kind: 'evidence' | 'authority' | 'unknown';
  resolved: boolean;
};

function object(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(object) : [];
}
function text(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}
function clip(value: unknown, max = 500) {
  const row = text(value);
  if (!row) return undefined;
  const chars = Array.from(row);
  return chars.length > max ? chars.slice(0, max).join('') : row;
}
function copyDefined(target: Row, key: string, value: unknown) {
  if (value !== undefined && value !== null && value !== '')
    target[key] = value;
}
function heading(line: string): { level: number; text: string } | undefined {
  const markdown = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
  if (markdown) return { level: markdown[1].length, text: markdown[2].trim() };
  if (line.length > 120 || /^\[.*\]$/.test(line)) return undefined;
  const letters = line.replace(/[^A-Za-z]/g, '');
  if (/^(?:X|IX|IV|V?I{0,3})\.\s+\S/.test(line))
    return { level: 1, text: line };
  if (/^[A-Z]\.\s+\S/.test(line)) return { level: 2, text: line };
  if (letters.length >= 4 && letters === letters.toUpperCase())
    return { level: 1, text: line };
  return undefined;
}
type RawBlock = {
  id: string;
  kind: 'heading' | 'paragraph';
  level?: number;
  text: string;
  start: number;
  end: number;
};
function rawBlocks(draft: string) {
  const normalized = draft.replace(/\r\n?/g, '\n');
  const blocks: RawBlock[] = [];
  let paragraph: string[] = [];
  let paragraphStart = 0;
  let paragraphEnd = 0;
  let cursor = 0;
  const flush = () => {
    if (!paragraph.length) return;
    const raw = paragraph.join('\n');
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const text = raw.trim();
    const start = paragraphStart + leading;
    const end = paragraphEnd - trailing;
    paragraph = [];
    if (!text) return;
    blocks.push({ id: `b${blocks.length}`, kind: 'paragraph', text, start, end });
  };
  for (const line of normalized.split('\n')) {
    const lineStart = cursor;
    const lineEnd = lineStart + line.length;
    cursor = lineEnd + 1;
    if (!line.trim()) {
      flush();
      continue;
    }
    const leading = line.length - line.trimStart().length;
    const title = heading(line.trim());
    if (title) {
      flush();
      const textOffset = line.indexOf(title.text);
      const start = lineStart + (textOffset >= 0 ? textOffset : leading);
      blocks.push({
        id: `b${blocks.length}`,
        kind: 'heading',
        level: title.level,
        text: title.text,
        start,
        end: start + title.text.length,
      });
    } else {
      if (!paragraph.length) paragraphStart = lineStart;
      paragraphEnd = lineEnd;
      paragraph.push(line);
    }
  }
  flush();
  return { normalized, blocks };
}
function fileName(state: CompanionWorkspaceState, fileId: unknown) {
  if (typeof fileId !== 'string') return undefined;
  return text(state.files.find(file => file.id === fileId)?.name);
}
function evidenceFinding(
  project: WorkspaceRecord,
  state: CompanionWorkspaceState,
  marker: string
): CitationResolution {
  const id = marker.slice(2);
  const base: CitationResolution = {
    marker,
    kind: 'evidence',
    resolved: false,
  };
  const finding = rows(project.findings).find(row => row.id === id);
  if (!finding) return base;
  const fileId = text(finding.fileId);
  const resolved: Row = {
    ...base,
    resolved: true,
    resolution: 'workspace',
    findingId: id,
  };
  copyDefined(resolved, 'fileId', fileId);
  copyDefined(resolved, 'fileName', fileName(state, fileId));
  copyDefined(resolved, 'locator', text(finding.locator));
  const correction = text(finding.correction);
  copyDefined(
    resolved,
    'excerpt',
    clip(correction?.trim() ? correction : text(finding.observation))
  );
  copyDefined(resolved, 'secondFileId', text(finding.secondFileId));
  copyDefined(resolved, 'secondLocator', text(finding.secondLocator));
  return resolved as CitationResolution;
}
function authorityFinding(
  project: WorkspaceRecord,
  marker: string
): CitationResolution {
  const id = marker.slice(2);
  const base: CitationResolution = {
    marker,
    kind: 'authority',
    resolved: false,
  };
  for (const finding of rows(project.findings)) {
    const authority = rows(finding.authorities).find(row => row.id === id);
    if (!authority) continue;
    const resolved: Row = {
      ...base,
      resolved: true,
      resolution: 'workspace',
      authorityId: id,
    };
    copyDefined(resolved, 'title', clip(authority.title, 240));
    copyDefined(resolved, 'citation', clip(authority.citation, 240));
    copyDefined(resolved, 'court', clip(authority.court, 160));
    copyDefined(resolved, 'url', text(authority.url));
    copyDefined(resolved, 'excerpt', clip(authority.passage));
    copyDefined(resolved, 'findingId', text(finding.id));
    return resolved as CitationResolution;
  }
  return base;
}
function includesCitation(messageText: string, marker: string) {
  for (const match of messageText.matchAll(new RegExp(citationGroupSource, 'g'))) {
    if (citationMarkers(match[0]).includes(marker)) return true;
  }
  return false;
}
function occurrenceRanges(haystack: string, needle: string) {
  const ranges: { start: number; end: number }[] = [];
  if (!needle) return ranges;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    ranges.push({ start: index, end: index + needle.length });
    index = haystack.indexOf(needle, index + needle.length);
  }
  return ranges;
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (object(value))
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function messageFingerprint(message: Row, messageText: string) {
  return canonicalJson([
    messageText,
    rows(message.sources),
    rows(message.citations),
    rows(message.researchSources),
  ]);
}
function messageContext(
  state: CompanionWorkspaceState,
  projectId: string,
  draft: string,
  blockText: string,
  blockStart: number,
  marker: string
) {
  const matched: {
    thread: CompanionWorkspaceState['threads'][number];
    message: Row;
    messageText: string;
    copied: boolean;
  }[] = [];
  for (const thread of state.threads) {
    if (thread.projectId !== projectId) continue;
    for (const message of rows(thread.messages)) {
      if (message.role !== 'assistant' || message.appliedToProjectId !== projectId)
        continue;
      const messageText = text(message.text)?.replace(/\r\n?/g, '\n');
      if (!messageText || !includesCitation(messageText, marker)) continue;
      const blockRanges = occurrenceRanges(messageText, blockText);
      if (!blockRanges.length) continue;
      const occursHere = occurrenceRanges(draft, messageText).some(replyRange =>
        blockRanges.some(
          blockRange => replyRange.start + blockRange.start === blockStart
        )
      );
      if (occursHere) matched.push({ thread, message, messageText, copied: false });
    }
  }
  const distinct: typeof matched = [];
  for (const item of matched) {
    const fingerprint = messageFingerprint(item.message, item.messageText);
    if (
      !distinct.some(
        other => messageFingerprint(other.message, other.messageText) === fingerprint
      )
    )
      distinct.push(item);
  }
  // Plain draft text does not record which overlapping applied reply supplied
  // a shared passage. Rather than guess between different source lists, only
  // resolve provenance when one reply text/source combination can account for
  // this position. Branch copies share that combination and are safe to use
  // for source details, but not for naming the originally appended message.
  if (distinct.length !== 1) return undefined;
  return { ...distinct[0], copied: matched.length > 1 };
}
function contextualCitation(
  state: CompanionWorkspaceState,
  projectId: string,
  draft: string,
  blockText: string,
  blockStart: number,
  marker: string
): CitationResolution {
  const family =
    marker.startsWith('R') || marker.startsWith('W') ? 'authority' : 'evidence';
  const base: CitationResolution = { marker, kind: family, resolved: false };
  const index = Number(marker.startsWith('E:') ? marker.slice(2) : marker.slice(1));
  if (!Number.isSafeInteger(index) || index < 1 || marker.startsWith('W'))
    return base;
  const context = messageContext(
    state,
    projectId,
    draft,
    blockText,
    blockStart,
    marker
  );
  if (!context) return base;
  const collection =
    family === 'evidence'
      ? rows(context.message.sources).length
        ? rows(context.message.sources)
        : rows(context.message.citations)
      : rows(context.message.researchSources);
  const source = collection[index - 1];
  if (!source) return base;
  const resolved: Row = {
    ...base,
    resolved: true,
    resolution: 'reply',
  };
  if (!context.copied) {
    copyDefined(resolved, 'threadId', context.thread.id);
    copyDefined(resolved, 'messageId', text(context.message.id));
  }
  if (family === 'evidence') {
    copyDefined(resolved, 'fileId', text(source.sourceId));
    copyDefined(resolved, 'fileName', text(source.sourceName));
    copyDefined(resolved, 'projectId', text(source.projectId));
    copyDefined(resolved, 'locator', text(source.locator));
    copyDefined(resolved, 'excerpt', clip(source.text));
  } else {
    copyDefined(resolved, 'title', clip(source.title, 240));
    copyDefined(resolved, 'citation', clip(source.citation, 240));
    copyDefined(resolved, 'court', clip(source.court, 160));
    copyDefined(resolved, 'url', text(source.url));
    copyDefined(resolved, 'excerpt', clip(source.excerpt));
  }
  return resolved as CitationResolution;
}
function resolveCitation(
  project: WorkspaceRecord,
  state: CompanionWorkspaceState,
  draft: string,
  blockText: string,
  blockStart: number,
  marker: string
): CitationResolution {
  if (marker.startsWith('E:') && !/^\d+$/.test(marker.slice(2)))
    return evidenceFinding(project, state, marker);
  if (marker.startsWith('A:')) return authorityFinding(project, marker);
  return contextualCitation(state, project.id, draft, blockText, blockStart, marker);
}
function citationMarkers(group: string) {
  return Array.from(group.slice(1, -1).matchAll(citationMarker), match => match[0]);
}
function structuredBlock(
  block: RawBlock,
  project: WorkspaceRecord,
  state: CompanionWorkspaceState,
  draft: string
) {
  const citations: CitationResolution[] = [];
  const segments: Row[] = [];
  let cursor = 0;
  citationGroup.lastIndex = 0;
  for (const match of block.text.matchAll(citationGroup)) {
    const index = match.index ?? 0;
    if (index > cursor)
      segments.push({ type: 'text', text: block.text.slice(cursor, index) });
    const markers = citationMarkers(match[0]);
    const indexes = markers.map(marker => {
      citations.push(
        resolveCitation(project, state, draft, block.text, block.start, marker)
      );
      return citations.length - 1;
    });
    segments.push({
      type: 'citation',
      text: match[0],
      citationIndexes: indexes,
    });
    cursor = index + match[0].length;
  }
  if (cursor < block.text.length)
    segments.push({ type: 'text', text: block.text.slice(cursor) });
  return {
    id: block.id,
    kind: block.kind,
    ...(block.level === undefined ? {} : { level: block.level }),
    text: block.text,
    segments,
    citations,
  };
}

export function projectDraftDocument(
  project: WorkspaceRecord,
  state: CompanionWorkspaceState,
  offset: number,
  limit: number
) {
  const draft = typeof project.draft === 'string' ? project.draft : '';
  const parsed = rawBlocks(draft);
  const blocks = parsed.blocks.map(block =>
    structuredBlock(block, project, state, parsed.normalized)
  );
  return {
    kind: 'project-draft-document',
    projectId: project.id,
    title: 'Project draft',
    empty: !parsed.normalized.trim(),
    characters: Array.from(parsed.normalized).length,
    blocks: blocks.slice(offset, offset + limit),
    offset,
    limit,
    total: blocks.length,
    hasMore: offset + limit < blocks.length,
    updatedAt: project.updatedAt,
  };
}
