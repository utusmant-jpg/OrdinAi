import { createHash } from 'node:crypto';

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { recordingKind } from '../../shared/ordin-recordings';
import {
  type IndexedDocumentRequest,
  type IndexedDocumentResult,
  isStandaloneWorkId,
  type WorkCitation,
} from '../../shared/ordin-work';
import type { DiscoveryStore } from '../discovery/store';
import {
  quickTranscript,
  type SpeechRow,
} from '../evidence/indexed-transcript';
import type { QuickStore } from '../evidence/quick-store';
import { WorkError } from './store';

type Block = {
  kind: 'title' | 'heading' | 'note' | 'speech' | 'gap' | 'row' | 'header';
  cells: string[];
};
export type IndexedSource = IndexedDocumentRequest['files'][number] & {
  rows: SpeechRow[];
};
export const digest = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest('hex');
const changed =
  'A source changed or is unavailable. Check the file and try the export again.';
const retry =
  'The saved document did not match the source rows. No document was delivered. Try the export again.';

export async function exportSources(
  request: IndexedDocumentRequest,
  discovery: Pick<DiscoveryStore, 'getFile' | 'transcriptForExport'>,
  quick: () => Pick<QuickStore, 'original' | 'readNote'>
) {
  const { files, projectId, content } = request;
  if (
    !['pdf', 'docx'].includes(request.kind) ||
    !['transcript', 'inventory'].includes(content) ||
    !!request.quick !== isStandaloneWorkId(projectId) ||
    !Array.isArray(files) ||
    !files.length ||
    new Set(files.map(f => f.id)).size !== files.length
  )
    throw new WorkError(changed);
  const sources: IndexedSource[] = [];
  for (const file of files) {
    if (content === 'transcript' && !recordingKind(file.name))
      throw new WorkError(changed);
    if (request.quick) {
      const store = quick();
      if ((await store.original(file.id)).name !== file.name)
        throw new WorkError(changed);
      const note =
        content === 'transcript' ? await store.readNote(file.id) : '';
      sources.push({
        id: file.id,
        name: file.name,
        sha256: digest(note),
        rows: quickTranscript(note),
      });
    } else {
      const source =
        content === 'inventory'
          ? {
              file: await discovery.getFile(projectId, file.id),
              rows: [],
              sha256: undefined,
            }
          : await discovery.transcriptForExport(projectId, file.id);
      const sha256 = source.sha256 ?? source.file.sha256;
      if (
        source.file.id !== file.id ||
        source.file.projectId !== projectId ||
        source.file.name !== file.name ||
        (file.sha256 && file.sha256 !== sha256)
      )
        throw new WorkError(changed);
      sources.push({ id: file.id, name: file.name, sha256, rows: source.rows });
    }
  }
  return sources;
}

export function indexedDocument(
  request: IndexedDocumentRequest,
  sources: IndexedSource[]
) {
  const blocks: Block[] = [];
  const citations: WorkCitation[] = [];
  const files: IndexedDocumentResult['files'] = [];
  const identity = createHash('sha256');
  const inventory = request.content === 'inventory';
  let hasGaps = false;
  if (sources.length !== request.files.length) throw new WorkError(changed);
  if (inventory)
    blocks.push({
      kind: 'header',
      cells: ['No.', 'Original filename', 'File type'],
    });
  for (const [i, source] of sources.entries()) {
    const { id, name, sha256, rows } = source;
    if (id !== request.files[i].id || name !== request.files[i].name)
      throw new WorkError(changed);
    identity.update(JSON.stringify([id, name, sha256]));
    const cite = (locator: string, text: string) =>
      citations.push({
        ref: citations.length + 1,
        fileId: id,
        file: name,
        locator,
        text,
      });
    if (inventory) {
      const ext = /\.([^.]+)$/.exec(name)?.[1].toUpperCase();
      const type = recordingKind(name);
      blocks.push({
        kind: 'row',
        cells: [
          String(i + 1),
          name,
          (ext || 'File') + (type ? ' ' + type : ''),
        ],
      });
      if (!request.quick) cite('File name', name);
      files.push({ id, segments: 0, gaps: [] });
      continue;
    }
    const gaps: string[] = [];
    let segments = 0,
      track: number | undefined;
    blocks.push({ kind: 'heading', cells: [name] });
    for (const row of rows) {
      identity.update(
        JSON.stringify([row.track, row.locator, row.range, row.text, !!row.gap])
      );
      if (track !== row.track) {
        track = row.track;
        blocks.push({ kind: 'note', cells: ['Audio track ' + track] });
      }
      if (row.gap) {
        const gap = row.range + ' · ' + row.text;
        gaps.push(gap);
        blocks.push({
          kind: 'gap',
          cells: ['[Transcript break · ' + gap + ']'],
        });
      } else {
        blocks.push({
          kind: 'speech',
          cells: [String(++segments) + '   ' + row.range, row.text],
        });
        if (!request.quick) cite(row.locator, row.text);
      }
    }
    if (!rows.length) {
      gaps.push('No indexed speech available');
      blocks.push({ kind: 'gap', cells: ['[No indexed speech available]'] });
    }
    if (gaps.length) hasGaps = true;
    files.push({
      id,
      segments,
      gaps,
      firstRange: rows.find(r => !r.gap)?.range,
    });
  }
  if (!inventory && !files.some(f => f.segments))
    throw new WorkError(
      'No indexed speech was available in ' +
        sources
          .map(
            (s, i) => s.name + ' (' + (files[i].gaps[0] || 'no speech') + ')'
          )
          .join(', ') +
        '. Check the recordings in Files and retry the export.'
    );
  const title = hasGaps
    ? 'Transcript excerpts'
    : request.title.trim().slice(0, 140) ||
      (inventory ? 'File inventory' : 'Indexed transcript');
  blocks.unshift(
    { kind: 'title', cells: [title] },
    {
      kind: 'note',
      cells: [
        inventory
          ? sources.length + ' files'
          : 'Indexed speech · Clip times · Original speaker labels' +
            (hasGaps ? ' · Gaps marked below' : ''),
      ],
    }
  );
  return {
    blocks,
    files,
    citations,
    title,
    sourceRows: identity.digest('hex'),
  };
}

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
export function documentHtml(blocks: Block[]) {
  const body =
    blocks
      .map(({ kind, cells }) => {
        const [a, b] = cells.map(escape);
        if (kind === 'row' || kind === 'header')
          return (
            (kind === 'header' ? '<table><tbody>' : '') +
            '<tr class="' +
            kind +
            '">' +
            cells.map(s => '<td>' + escape(s) + '</td>').join('') +
            '</tr>'
          );
        return (
          '<div class="' +
          kind +
          '">' +
          (kind === 'speech' ? '<b>' + a + '</b>' + b : a) +
          '</div>'
        );
      })
      .join('') + (blocks.at(-1)?.kind === 'row' ? '</tbody></table>' : '');
  return (
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    '@page{size:letter;margin:0.68in}body{font:11pt/1.46 Arial,sans-serif;color:#20242a;overflow-wrap:anywhere;font-variant-ligatures:none}' +
    'div,td{white-space:pre-wrap}.title,.heading,.note{break-after:avoid}.title{font-size:20pt;font-weight:bold}.heading{font-weight:bold;margin-top:18pt;font-size:14pt}' +
    '.note,b{font-size:9pt;color:#475466}.note{padding:4pt 0 9pt}.speech,.gap,tr{break-inside:avoid}.speech,.gap{border-top:1px solid #d4d8dd;padding:7pt 0}b{display:block}.gap{font-style:italic}' +
    'table{width:100%;border-collapse:collapse;table-layout:fixed}td{border:1px solid #d4d8dd;padding:6pt}td:first-child{width:8%}td:last-child{width:22%}.header{background:#edf0f2;font-weight:bold}' +
    '@media screen{body{padding:0.68in}}</style></head><body>' +
    body +
    '</body></html>'
  );
}

function paragraph(text: string, size: number, bold = false, keep = false) {
  return (
    '<w:p><w:pPr>' +
    (keep ? '<w:keepNext/>' : '') +
    '<w:spacing w:after="' +
    (keep ? 45 : 125) +
    '"/></w:pPr><w:r><w:rPr>' +
    (bold ? '<w:b/>' : '') +
    '<w:sz w:val="' +
    size +
    '"/></w:rPr><w:t xml:space="preserve">' +
    escape(text).replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">') +
    '</w:t></w:r></w:p>'
  );
}

export function documentWord(blocks: Block[]) {
  const ns = 'http://schemas.openxmlformats.org/';
  const rel = ns + 'officeDocument/2006/relationships/';
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const widths = [840, 6140, 2380];
  const body =
    blocks
      .map(({ kind, cells }) => {
        if (kind === 'header' || kind === 'row') {
          const head = kind === 'header';
          const table =
            '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="9360"/><w:tblBorders>' +
            ['top', 'bottom', 'insideH', 'insideV', 'left', 'right']
              .map(
                edge =>
                  '<w:' + edge + ' w:val="single" w:sz="4" w:color="D4D8DD"/>'
              )
              .join('') +
            '</w:tblBorders></w:tblPr><w:tblGrid>' +
            widths.map(w => '<w:gridCol w:w="' + w + '"/>').join('') +
            '</w:tblGrid>';
          return (
            (head ? table : '') +
            '<w:tr><w:trPr><w:cantSplit/>' +
            (head ? '<w:tblHeader/>' : '') +
            '</w:trPr>' +
            cells
              .map(
                (s, i) =>
                  '<w:tc><w:tcPr><w:tcW w:w="' +
                  widths[i] +
                  '" w:type="dxa"/>' +
                  (head ? '<w:shd w:fill="EDF0F2"/>' : '') +
                  '</w:tcPr>' +
                  paragraph(s, 20, head) +
                  '</w:tc>'
              )
              .join('') +
            '</w:tr>'
          );
        }
        if (kind === 'speech')
          return paragraph(cells[0], 18, true, true) + paragraph(cells[1], 22);
        return paragraph(
          cells[0],
          kind === 'title' ? 36 : kind === 'heading' ? 26 : 19,
          kind !== 'note',
          kind !== 'gap'
        );
      })
      .join('') + (blocks.at(-1)?.kind === 'row' ? '</w:tbl>' : '');
  return zipSync({
    '[Content_Types].xml': strToU8(
      xml +
        '<Types xmlns="' +
        ns +
        'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      xml +
        '<Relationships xmlns="' +
        ns +
        'package/2006/relationships"><Relationship Id="rId1" Type="' +
        rel +
        'officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      xml +
        '<w:document xmlns:w="' +
        ns +
        'wordprocessingml/2006/main"><w:body>' +
        body +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1440" w:bottom="1080" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>'
    ),
  });
}

export function checkWord(bytes: Uint8Array, blocks: Block[]) {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']);
  const paragraphs = Array.from(xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g), m =>
    m[1].replaceAll('<w:br/>', '\n').replace(/<[^>]*>/g, '')
  );
  const expected = blocks.flatMap(b =>
    b.cells.map(s => escape(s).replaceAll('\r\n', '\n'))
  );
  if (
    paragraphs.length !== expected.length ||
    paragraphs.some((p, i) => p !== expected[i]) ||
    (xml.match(/<w:tr>/g)?.length ?? 0) !==
      blocks.filter(b => b.kind === 'row' || b.kind === 'header').length
  )
    throw new WorkError(retry);
}

export function checkPdf(text: string, blocks: Block[]) {
  // PDF extraction introduces spaces at glyph, line and page boundaries.
  // Check the entire ordered text, including speaker, time and row number.
  const compact = (s: string) =>
    s.normalize('NFKC').replace(/[\s\u00ad\u200b]/gu, '');
  if (compact(text) !== compact(blocks.flatMap(b => b.cells).join('')))
    throw new WorkError(retry);
}
