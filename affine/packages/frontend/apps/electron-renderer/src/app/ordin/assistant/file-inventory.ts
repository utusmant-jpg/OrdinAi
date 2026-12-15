import { fileKind } from '../file-kind';
import type { CaseCitation, LibraryFile } from '../workspace-state';
import type { CaseSelection } from './case-retrieval';

const categories = [
  [
    /^(?:images?|photos?|photographs?|pictures?|pics?|stills?|still images?)(?: files?)?$/,
    'image file',
    'Image',
  ],
  [/^videos?(?: files?| recordings?)?$/, 'video file', 'Video'],
  [/^audios?(?: files?| recordings?)?$/, 'audio file', 'Audio'],
  [/^recordings?$/, 'recording', 'Recording'],
  [/^pdfs?(?: files?| documents?)?$/, 'PDF', 'PDF'],
  [/^(?:documents?|docs?)$/, 'document', 'Document'],
  [/^files?$/, 'file', 'All'],
] as const;

type Category = (typeof categories)[number];

// Only whole, unqualified inventory requests. Questions about the contents
// of exhibits, particular people, dates, folders etc. need evidence retrieval.
type Request = Category | { kinds: Category[]; countsOnly: boolean };
export function inventoryRequest(question: string): Request | undefined {
  if (question.length > 300) return;
  const countsOnly =
    /(?:^|[\s.,;?!])(?:(?:give|show|return) (?:me )?)?(?:just )?(?:the )?counts? only[.!?]*\s*$/i.test(
      question
    );
  const line = question
    .toLowerCase()
    .trim()
    .replace(
      /(?:[\s.,;?!]+)(?:(?:give|show|return) (?:me )?)?(?:just )?(?:the )?counts? only[.!?]*$/,
      ''
    )
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:(?:ok(?:ay)?|please|hey|so|now)[, ]+)*(?:(?:can|could|would) (?:you|u) (?:please )?)?(?:tell me )?/,
      ''
    )
    .replace(/,? (?:please|thanks)$/, '')
    // Citation and display instructions change the requested presentation,
    // not the membership of a list. Remove only complete trailing directives.
    .replace(
      /(?:[,;?!.] *| +and | +)(?:and )?(?:please )?(?:(?:with|including) (?:a |the |their )?(?:source |file )?(?:links?|citations?|references?|sources?)(?: (?:for each(?: one)?|per file|each))?|cite (?:each(?: one)?|them(?: all)?|every (?:file|one)|the (?:files?|sources?)))$/,
      ''
    )
    .replace(/[?!.]+$/, '')
    // A second request for the names is still an inventory operation.
    // Keep qualifiers and requests for descriptions on the retrieval path.
    .replace(
      /(?:\s*[,;?!.]\s*| +and )(?:and )?(?:please )?(?:list|show|give|include|name|display)(?: me)? (?:(?:all|the|their|each|every|exact) )*(?:file ?names?|names?|them(?: all)?|each(?: one)?|all of them|every one)(?: too)?$/,
      ''
    )
    .replace(/^(?:count and list|list and count) /, 'list ')
    .replace(
      /^(list|show|give me) (?:all |the |every )?file ?names?$/,
      'list files'
    )
    .replace(/ file ?names?$/, ' files')
    .replace(
      / (?:in|for|from) (?:(?:the|this|my|our) )?(?:case|matter|project|discovery|selection|selected files)$/,
      ''
    )
    .replace(
      / (?:are there|(?:do|did) (?:i|we|you|u) (?:have|get|import|upload)|are (?:here|imported|uploaded|available|included)|total|in total)$/,
      ''
    )
    .replace(/ (?:are(?: there)?|do (?:we|i|you|u) have)$/, '');
  const match =
    /^(?:how many|what|which|list(?: me)?|(?:show|display)(?: me)?|count|(?:give me )?(?:the )?(?:total )?(?:number|count) of) (?:(?:all|the|our|my|total|separate|standalone|imported|uploaded) )*(.+)$/.exec(
      line
    );
  if (!match) return;
  const kinds = new Set<Category>();
  for (const part of match[1].split(/\s*(?:,\s*(?:and\s+)?|&|\band\b|\/)\s*/)) {
    const kind = categories.find(([pattern]) => pattern.test(part));
    if (!kind) return;
    kinds.add(kind);
  }
  if (kinds.size === 1 && !countsOnly) return [...kinds][0];
  return {
    kinds: [...kinds],
    countsOnly:
      countsOnly ||
      (/^(?:how many|count|(?:the )?(?:number|count) of) /.test(line) &&
        !/\blist\b/i.test(question)),
  };
}

function matches(file: LibraryFile, [, , category]: Category) {
  const kind =
    file.sourceFormat === 'image'
      ? 'Image'
      : file.sourceFormat === 'pdf'
        ? 'PDF'
        : fileKind(file.name);
  if (category === 'All') return true;
  if (category === 'Recording') return kind === 'Video' || kind === 'Audio';
  if (category === 'Document')
    return (
      kind === 'Document' ||
      kind === 'PDF' ||
      ['docx', 'text', 'spreadsheet'].includes(file.sourceFormat ?? '')
    );
  return kind === category;
}

// A code span prevents filenames being interpreted as links or citations.
function filename(name: string) {
  const fence = '`'.repeat(
    1 +
      Math.max(0, ...Array.from(name.matchAll(/`+/g), match => match[0].length))
  );
  return fence + ' ' + name.replace(/[\r\n]/g, ' ') + ' ' + fence;
}

export function fileInventory(
  category: Request,
  scope: CaseSelection,
  files: LibraryFile[]
) {
  const selected = new Set(scope.fileIds);
  const inventory = new Map<string, LibraryFile>();
  for (const file of files)
    if (
      file.projectId === scope.projectId &&
      (scope.wholeCase || selected.has(file.id))
    )
      inventory.set(file.id, file);
  if (!scope.wholeCase && inventory.size !== selected.size) return;
  if ('kinds' in category) {
    const lines = category.kinds.map(kind => {
      let count = 0;
      for (const file of inventory.values()) if (matches(file, kind)) count++;
      return '**' + count + ' ' + kind[1] + (count === 1 ? '' : 's') + '**';
    });
    if (category.countsOnly)
      return {
        text: lines.join(', ') + '.',
        sources: [],
        contextProjectId: scope.projectId,
      };
  }
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  const rows = [...inventory.values()]
    .filter(file =>
      'kinds' in category
        ? category.kinds.some(kind => matches(file, kind))
        : matches(file, category)
    )
    .sort((a, b) => collator.compare(a.name, b.name));
  const count = rows.length;
  const where = scope.wholeCase ? 'in this matter' : 'in the selection';
  const heading =
    '**' +
    count +
    ' ' +
    ('kinds' in category ? 'matching file' : category[1]) +
    (count === 1 ? '' : 's') +
    '** ' +
    where +
    '.';
  // A saved message supports up to 40 clickable evidence references. The
  // total always covers the entire matching set, even before indexing.
  const sources: CaseCitation[] = rows.slice(0, 40).map(file => ({
    projectId: scope.projectId,
    sourceId: file.id,
    sourceName: file.name,
    ...(file.sha256 && { sourceSha256: file.sha256 }),
    locator: 'File name',
    text: file.name,
    filenameMatch: true,
  }));
  // The link limit must not silently become the list limit. Bound the
  // rendered message separately, stopping only between whole filenames.
  const lines: string[] = [];
  let remaining = 80000;
  const originals = new Map<string, string>();
  for (const row of rows) {
    const link =
      lines.length < sources.length ? ' [E:' + (lines.length + 1) + ']' : '';
    const hash = row.sha256?.toLowerCase();
    const original =
      hash && /^[a-f0-9]{64}$/.test(hash) ? originals.get(hash) : undefined;
    if (hash && !original) originals.set(hash, row.name);
    const line =
      '- ' +
      filename(row.name) +
      link +
      (original ? ' · Exact copy of ' + filename(original) : '');
    if (line.length + 1 > remaining) break;
    lines.push(line);
    remaining -= line.length + 1;
  }
  const range =
    lines.length < count
      ? 'Showing the first ' +
        lines.length +
        ' of ' +
        count +
        '. Open Files for the full list.'
      : count > sources.length
        ? 'The first ' + sources.length + ' of ' + count + ' have direct links.'
        : '';
  return {
    text: [heading, range, lines.join('\n')].filter(Boolean).join('\n\n'),
    sources,
    contextProjectId: scope.projectId,
  };
}
