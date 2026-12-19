import {
  type DiscoveryFile,
  type DiscoveryPassage,
  validEvidenceRegion,
} from '@affine/electron/ordin-discovery';
import { STANDALONE_WORK_TOOLS } from '@affine/electron/ordin-models';
import {
  isStandaloneWorkId,
  isWorkKind,
  standaloneWorkId,
  type WorkBridge,
  type WorkCitation,
  type WorkProduct,
} from '@affine/electron/ordin-work';

import { indexedFramesAt, visualSeconds } from '../sections/visual-search';
import type { CaseCitation, WorkProductRef } from '../workspace-state';
import { type AgentTool, SourceLedger, type ToolOutcome } from './case-agent';
import {
  citation,
  clock,
  diagnostic,
  fileKind,
  friendlyName,
  selectPassages,
} from './case-agent-tools';
import { addsLetterDeadline } from './document-writing';
import {
  needsResearch,
  recordText,
  researchDraftTitle,
  unsupportedLaw,
} from './draft-law';
import { compareQuote } from './quote-verification';

/**
 * The tools a chat model uses to make work products for counsel. Every tool
 * runs on this device; the main process does the file work. The model's
 * facts are tied to the passages it read: markers are checked before
 * delivery and turned into citations, and a quotation must match its source.
 */

type Reader = (
  projectId: string,
  fileId: string
) => Promise<
  | {
      ok: true;
      value: {
        passages: DiscoveryPassage[];
      };
    }
  | { ok: false; error: string }
>;

/** Where work made outside any matter is kept. */
export const GENERAL_WORK_ID = 'general';
export { standaloneWorkId };
export { STANDALONE_WORK_GUIDANCE } from '@affine/electron/ordin-models';

/** Only the current thread's work IDs are eligible for editing. Neither the
 * case reader nor a case ledger is supplied by the caller. */
export function createStandaloneWorkTools(deps: {
  threadId: string;
  bridge: WorkBridge;
  delivered: (work: WorkProduct) => void;
  known?: WorkProductRef[];
  pageLimit?: number;
  marginInches?: number;
}) {
  const projectId = standaloneWorkId(deps.threadId);
  const tools = createWorkTools({
    projectId,
    bridge: deps.bridge,
    ledger: new SourceLedger(),
    files: async () => [],
    read: async () => ({ ok: false, error: 'This chat has no linked matter.' }),
    consent: async () => false,
    pageLimit: deps.pageLimit,
    marginInches: deps.marginInches,
    delivered: work => {
      if (work.projectId === projectId && work.delivered) deps.delivered(work);
    },
    known: deps.known?.map(work => ({
      id: work.id,
      projectId,
      kind: work.kind,
      title: work.title,
      fileName: work.fileName,
      previews: work.previews,
      createdAt: work.updatedAt,
      updatedAt: work.updatedAt,
      delivered: true,
      ...(work.inline ? { display: 'inline' as const } : {}),
    })),
  });
  const allowed = new Set<string>(STANDALONE_WORK_TOOLS);
  const scoped = tools
    .filter(tool => allowed.has(tool.name))
    .map(tool => ({
      name: tool.name,
      async run(
        args: Record<string, unknown>,
        say: (text: string) => void
      ): Promise<ToolOutcome> {
        const serialized = JSON.stringify(args);
        if (
          markerRefs(serialized).length ||
          /\[\s*R\d+\s*\]/i.test(serialized) ||
          /"(?:cite|cites|citations)"\s*:\s*(?!null\b|""|\[\])/i.test(
            serialized
          )
        ) {
          return {
            note: 'This chat has no linked case or authority sources. Remove source markers and citation fields, identify any user-provided material as such, and retry.',
          };
        }
        if (
          tool.name === 'visual' &&
          /^(?:route_map|places_map|radius_map|evidence_gallery)$/.test(
            String(args.template)
          )
        )
          return {
            note: 'This design requires a linked recording or a map lookup. Choose a different design based on information in this chat.',
          };
        return tool.run(args, say);
      },
    }));
  return Object.assign(scoped, { finishOpen: tools.finishOpen });
}

export type ConsentRequest = {
  projectId: string;
  title: string;
  service: string;
  items: string[];
};
export type Consent = (request: ConsentRequest) => Promise<boolean>;

function text(value: unknown, max = 300) {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, max)
    : undefined;
}
function number(value: unknown) {
  const parsed =
    typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed)
    ? parsed
    : undefined;
}

const MARKER = /\[\s*S(\d{1,4})((?:\s*[,;]\s*S?\d{1,4})*)\s*\]/g;
export function markerRefs(value: string) {
  const refs: number[] = [];
  for (const match of value.matchAll(MARKER)) {
    refs.push(Number(match[1]));
    for (const more of match[2].matchAll(/\d{1,4}/g))
      refs.push(Number(more[0]));
  }
  return refs;
}

/** Every string in a design's data, for the citation and quotation checks. */
export function dataText(value: unknown, depth = 0): string {
  if (depth > 6) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return '';
  if (Array.isArray(value))
    return value.map(item => dataText(item, depth + 1)).join('\n');
  if (value && typeof value === 'object')
    return Object.values(value as Record<string, unknown>)
      .map(item => dataText(item, depth + 1))
      .join('\n');
  return '';
}

/** Plain text of HTML, line by line, for the citation checks. */
export function htmlText(html: string) {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(
      /<(?:br|\/p|\/div|\/li|\/h\d|\/tr|\/td|\/th|\/text|\/tspan)\b[^>]*>/gi,
      '\n'
    )
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(x[\da-f]{1,6}|\d{1,7});/gi, (_, code: string) => {
      const point = Number(/^x/i.test(code) ? '0' + code : code);
      return point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
    })
    .replace(/&sect;/gi, '§')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Lines that state something checkable about the case (a time, a date, a
 * number, a quotation, a person's act) without any marker. Headings and
 * short labels are left alone.
 */
export function uncitedFacts(value: string) {
  const found: string[] = [];
  for (const raw of value.split('\n')) {
    const line = raw.replace(/^[\s>*#\-•\d.)]+/, '').trim();
    if (line.length < 50 || MARKER.test(line)) {
      MARKER.lastIndex = 0;
      continue;
    }
    MARKER.lastIndex = 0;
    const factual =
      /\b\d{1,2}:\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b(?:19|20)\d{2}\b|["“][^"”]{8,}["”]|\b(?:officer|deputy|trooper|detective|sergeant|witness|defendant|victim|said|stated|told|arrested|searched|stopped|saw|observed|reported)\b/i.test(
        line
      );
    if (factual)
      found.push(line.length > 140 ? line.slice(0, 137) + '…' : line);
    if (found.length >= 12) break;
  }
  return found;
}

/** Quotations next to a marker whose words are not in that passage. */
export function quoteMismatches(
  value: string,
  ledger: Pick<SourceLedger, 'items'>
) {
  const problems: string[] = [];
  for (const line of value.split('\n')) {
    const refs = markerRefs(line);
    if (!refs.length) continue;
    for (const match of line.matchAll(/“([^”]{12,})”|"([^"]{12,})"/g)) {
      const quote = (match[1] ?? match[2]).trim();
      const sources = refs.map(ref => ledger.items[ref - 1]).filter(Boolean);
      if (!sources.length) continue;
      const matched = sources.some(
        source =>
          compareQuote(quote, source.text) !==
          'Wording not found in cited passage'
      );
      if (!matched)
        problems.push(
          '"' +
            (quote.length > 90 ? quote.slice(0, 87) + '…' : quote) +
            '" is not in ' +
            refs.map(ref => 'S' + ref).join(', ')
        );
      if (problems.length >= 12) return problems;
    }
  }
  return problems;
}

export function workCitations(
  ledger: Pick<SourceLedger, 'items'>
): WorkCitation[] {
  return ledger.items.slice(0, 2000).map((item: CaseCitation, index) => ({
    ref: index + 1,
    fileId: item.sourceId,
    file: item.sourceName,
    locator: item.locator,
    text: item.text.slice(0, 4000),
  }));
}

// A graphic's printed numbers refer to the original tool ledger. Only carry
// over a printed source when it still matches that exact passage in this case.
export function graphicSources(works: WorkProduct[], sources: CaseCitation[]) {
  const used = new Set<CaseCitation>();
  for (const work of works) {
    if (!work.delivered || work.display !== 'inline') continue;
    for (const citation of work.citations ?? []) {
      const source = sources[citation.ref - 1];
      if (
        source &&
        source.projectId === work.projectId &&
        source.sourceId === citation.fileId &&
        source.locator === citation.locator &&
        source.text.slice(0, 4000) === citation.text
      )
        used.add(source);
    }
  }
  return used;
}

/** Citations already written into a delivered document: "(Report, Page 2)". */
const CITED =
  /\([^()]{2,200}, (?:Page|Section|Audio|Frame|OCR page|Photo|Row|Sheet|Slide)\b[^()]*\)/;
/** A single-spaced page of a memo in 12-point type. */
const WORDS_PER_PAGE = 550;

export function createWorkTools(deps: {
  projectId: string;
  bridge: WorkBridge;
  ledger: SourceLedger;
  files: () => Promise<DiscoveryFile[]>;
  read: Reader;
  consent: Consent;
  /** A work product is finished; show it under the reply. */
  delivered: (work: WorkProduct) => void;
  /** Work products already made in this conversation. */
  known?: WorkProduct[];
  promptOnlyRequest?: string;
  /** Counsel's page limit for written documents, from what Ordin learned. */
  pageLimit?: number;
  marginInches?: number;
}): AgentTool[] & { finishOpen(): Promise<void> } {
  const { bridge, projectId, ledger } = deps;
  const standalone = isStandaloneWorkId(projectId);
  const draftTitle = (title: string) =>
    standalone && !/^draft\b/i.test(title) ? 'Draft — ' + title : title;
  // Made or changed in this answer and not yet delivered.
  const open = new Set<string>();
  const works = new Map<string, WorkProduct>();
  for (const work of deps.known ?? [])
    if (work.projectId === projectId) works.set(work.id, work);
  // How many times delivery sent a work back with problems still open.
  const bounced = new Map<string, number>();
  // Pictures shown in this reply, by title, and drawings made, by name.
  const shown = new Map<string, WorkProduct>();
  const drawCounts = new Map<string, number>();
  // The last picture drawn, and whether anything reached counsel.
  let lastDrawing:
    | { asset: string; width: number; height: number; name?: string }
    | undefined;
  let deliveredAny = false;
  const deliver = (work: WorkProduct) => {
    deliveredAny = true;
    deps.delivered(work);
  };
  // Places counsel allowed to be sent to the map service in this answer.
  const allowedPlaces = new Set<string>();
  async function allowPlaces(places: string[], say: (line: string) => void) {
    const asked = places.filter(
      place => !allowedPlaces.has(place.toLowerCase())
    );
    if (!asked.length) return true;
    say('Waiting for counsel to allow the map lookup…');
    const allowed = await deps.consent({
      projectId,
      title: 'Look up places online?',
      service: 'OpenStreetMap',
      items: asked,
    });
    if (allowed)
      for (const place of asked) allowedPlaces.add(place.toLowerCase());
    return allowed;
  }
  // Designs shown in this reply, by title, and failed attempts.
  const visualTries = new Map<string, number>();

  const findWork = async (value: unknown) => {
    const id = text(value, 120);
    if (!id) return undefined;
    if (works.has(id)) return works.get(id);
    if (standalone || deps.promptOnlyRequest) return undefined;
    const result = await bridge.get(projectId, id);
    if (
      !result.ok ||
      result.value.projectId !== projectId ||
      result.value.id !== id
    )
      return undefined;
    works.set(id, result.value);
    return result.value;
  };
  const noWork: ToolOutcome = {
    note: 'No work product with that workId. Use make_work to start one, or the workId it returned.',
  };

  // The work agent has no authority ledger. Legal drafting is handled by
  // createResearchDraft, which accepts only live, reviewed claims. Once a
  // write was refused, neither another tool nor timeout may publish it.
  let researchRequired = false;
  function refuseLegalDraft(): ToolOutcome {
    researchRequired = true;
    return { researchRequired: true, note: needsResearch };
  }
  async function review(work: WorkProduct) {
    const inspected = await bridge.inspect(projectId, work.id);
    if (!inspected.ok)
      return {
        incomplete: true,
        issues: [inspected.error],
        quotes: [] as string[],
        text: '',
      };
    const issues = [...inspected.value.issues];
    const body =
      work.kind === 'pdf' || work.kind === 'png'
        ? htmlText(inspected.value.text)
        : inspected.value.text;
    if (
      unsupportedLaw(recordText(body, ledger.items)) ||
      work.title === researchDraftTitle
    )
      researchRequired = true;
    const wrongRecipient =
      !!deps.promptOnlyRequest &&
      /\b(?:client letter|letter (?:to|for) (?:the |my |our )?client)\b/i.test(
        deps.promptOnlyRequest
      ) &&
      /\bDear (?:Counsel(?:or)?|Attorney|Judge)\b/i.test(body);
    if (wrongRecipient)
      issues.push(
        'Address the client, not the attorney or court. Use Dear Client if no name was provided.'
      );
    const inventedDeadline =
      !!deps.promptOnlyRequest &&
      addsLetterDeadline(deps.promptOnlyRequest, body);
    if (inventedDeadline)
      issues.push(
        'Remove the date or response period that counsel did not request. Keep the letter limited to the requested items.'
      );
    const incomplete =
      /… \(output shortened\)\s*$/.test(body) ||
      inspected.value.text.length >= 60000;
    if (incomplete)
      issues.push(
        'The entire draft could not be checked. Shorten it before delivery.'
      );
    const unknown = [
      ...new Set(
        markerRefs(body).filter(ref => ref < 1 || ref > ledger.items.length)
      ),
    ];
    if (unknown.length)
      issues.push(
        'These markers name no passage you read: ' +
          unknown
            .slice(0, 20)
            .map(ref => '[S' + ref + ']')
            .join(' ') +
          '. Find the fact with search_case or read_source and use that marker, or remove the fact.'
      );
    // Without case passages there is nothing to cite a case fact to.
    const uncited = ledger.items.length ? uncitedFacts(body) : [];
    if (uncited.length)
      issues.push(
        'These lines state facts without a marker. Add the marker of the passage that shows each one, or remove it: ' +
          uncited.map(line => '• ' + line).join(' ')
      );
    // A document that cited its sources must not lose them in a rewrite.
    if (
      (work.check?.citations ?? 0) > 0 &&
      !markerRefs(body).length &&
      !CITED.test(body)
    )
      issues.push(
        'This document no longer cites its sources. Find the facts again with search_case or read_source and put the marker of the passage after each fact.'
      );
    if (work.kind === 'docx') {
      const seen = new Set<string>();
      for (const paragraph of body.split(/\r?\n/)) {
        const key = paragraph
          .replace(/\[S\d+\]/gi, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        if (key.length < 90) continue;
        if (seen.has(key)) {
          issues.push(
            'A long paragraph appears more than once. Remove the duplicate instead of appending a revised copy.'
          );
          break;
        }
        seen.add(key);
      }
    }
    if (work.kind === 'docx' && deps.pageLimit) {
      const words = body.split(/\s+/).filter(Boolean).length;
      const allowed = deps.pageLimit * WORDS_PER_PAGE;
      if (words > allowed)
        issues.push(
          'Counsel asked for documents of at most ' +
            deps.pageLimit +
            (deps.pageLimit === 1 ? ' page' : ' pages') +
            ' (about ' +
            allowed +
            ' words). This one has about ' +
            words +
            ' words: cut it to fit, keeping a marker after each fact.'
        );
    }
    const quotes = quoteMismatches(body, ledger);
    if (quotes.length)
      issues.push(
        'Quotations that differ from their passage (quote exactly or paraphrase without quotation marks): ' +
          quotes.join('; ')
      );
    return {
      issues,
      quotes,
      text: body,
      incomplete: incomplete || inventedDeadline || wrongRecipient,
    };
  }

  const tools: AgentTool[] = [
    {
      name: 'make_work',
      async run(args, say) {
        const kind = text(args.kind, 10)?.toLowerCase();
        const title = draftTitle(text(args.title, 140) ?? 'Work');
        if (!isWorkKind(kind))
          return { note: 'kind must be docx, pptx, xlsx, pdf or png.' };
        const body = args.paragraphs;
        if (
          body != null &&
          (!Array.isArray(body) ||
            kind !== 'docx' ||
            body.some(line => typeof line !== 'string' || !line.trim()) ||
            body.join('\n').length > 50000)
        )
          return {
            note: 'Supply a concise array of plain text paragraphs for a Word draft.',
          };
        say('Starting ' + title + '…');
        const made = await bridge.create(projectId, kind, title);
        if (!made.ok) return { note: made.error };
        if (kind === 'docx' && deps.marginInches) {
          const margin = deps.marginInches + 'in';
          const applied = await bridge.office({
            projectId,
            workId: made.value.id,
            operations: [
              {
                command: 'set',
                path: '/section[1]',
                props: {
                  marginTop: margin,
                  marginBottom: margin,
                  marginLeft: margin,
                  marginRight: margin,
                },
              },
            ],
          });
          if (!applied.ok || !applied.value.ok)
            return {
              note: 'The requested Word margins could not be applied. Tell counsel before proceeding.',
            };
        }
        works.set(made.value.id, made.value);
        if (Array.isArray(body) && body.length) {
          const workId = made.value.id;
          say('Writing ' + title + '…');
          const written = await bridge.office({
            projectId,
            workId,
            operations: ['Draft — ' + title, ...body].map((line, index) => ({
              command: 'add',
              parent: '/body',
              type: 'paragraph',
              props: {
                text: line,
                style: index ? 'Normal' : 'Title',
                font: 'Times New Roman',
                size: index ? '12pt' : '16pt',
                spaceAfter: '7pt',
              },
            })),
          });
          if (!written.ok || !written.value.ok)
            return {
              data: { workId },
              note: 'The paragraphs could not be written. Inspect this draft before continuing with office.',
            };
          open.add(workId);
          // Follow the same review, repair and delivery path as manual edits.
          const delivery = tools.find(tool => tool.name === 'deliver_work');
          if (!delivery)
            return {
              data: { workId },
              note: 'The draft is saved. Delivery checks are unavailable.',
            };
          const result = await delivery.run({ workId }, say);
          return { ...result, data: { workId, ...(result.data as object) } };
        }
        if (!standalone) open.add(made.value.id);
        return {
          data: { workId: made.value.id, kind, title: made.value.title },
          note:
            kind === 'pdf' || kind === 'png'
              ? 'Draw it with draw_work, then check_work and deliver_work.'
              : 'Fill it with office operations, then check_work and deliver_work.',
        };
      },
    },
    {
      name: 'office',
      async run(args, say) {
        const work = await findWork(args.workId);
        if (!work) return noWork;
        if (work.title === researchDraftTitle && !args.view && !args.help)
          return refuseLegalDraft();
        let operations = args.operations;
        if (typeof operations === 'string') {
          try {
            operations = JSON.parse(operations);
          } catch {
            return { note: 'operations must be a JSON array of objects.' };
          }
        }
        if (unsupportedLaw(dataText(operations))) return refuseLegalDraft();
        const view = text(args.view, 20);
        const help = text(args.help, 80);
        if (!operations && !view && !help)
          return { note: 'Give operations, view or help.' };
        say(
          help
            ? 'Looking up how to lay out ' +
                (help.split(' ')[1] ?? 'the file') +
                '…'
            : view
              ? 'Reading back ' + work.title + '…'
              : work.kind === 'pptx'
                ? 'Building the slides…'
                : work.kind === 'xlsx'
                  ? 'Filling in the workbook…'
                  : 'Writing ' + work.title + '…'
        );
        const result = await bridge.office({
          projectId,
          workId: work.id,
          ...(help
            ? { help }
            : view
              ? { view: view as 'outline' }
              : { operations: operations as Record<string, unknown>[] }),
        });
        if (!result.ok) return { note: result.error };
        if (!help && !view && (!standalone || result.value.ok))
          open.add(work.id);
        return {
          data: { ok: result.value.ok, output: result.value.output },
          limit: 20000,
        };
      },
    },
    {
      name: 'draw',
      async run(args, say) {
        const html = typeof args.html === 'string' ? args.html : '';
        if (!html.trim()) return { note: 'Give the HTML or SVG to draw.' };
        const name = text(args.name, 60);
        drawCounts.set(name ?? '', (drawCounts.get(name ?? '') ?? 0) + 1);
        say(
          'Drawing ' +
            (name ? name.replace(/[-_]+/g, ' ') : 'the picture') +
            '…'
        );
        const drawn = await bridge.draw({
          projectId,
          citations: workCitations(ledger),
          html,
          width: number(args.width) ?? 1600,
          height: number(args.height) ?? 900,
          ...(name ? { name } : {}),
        });
        if (!drawn.ok) return { note: drawn.error };
        if (standalone && drawn.value.issues.length) {
          lastDrawing = undefined;
          return {
            data: { issues: drawn.value.issues },
            note: 'Correct the layout and draw again before using this draft.',
          };
        }
        lastDrawing = {
          asset: drawn.value.asset.name,
          width: drawn.value.asset.width,
          height: drawn.value.asset.height,
          name,
        };
        const unknown = [
          ...new Set(
            markerRefs(htmlText(html)).filter(
              ref => ref < 1 || ref > ledger.items.length
            )
          ),
        ];
        return {
          data: {
            asset: 'asset:' + drawn.value.asset.name,
            width: drawn.value.asset.width,
            height: drawn.value.asset.height,
            issues: drawn.value.issues.map(
              issue => issue.kind + ': ' + issue.detail
            ),
            ...(unknown.length
              ? {
                  unknownMarkers: unknown.map(ref => '[S' + ref + ']'),
                  note: 'These markers name no passage and print as [citation needed]; fix them and draw again.',
                }
              : {}),
            citations: standalone
              ? 'Draft based on this chat only.'
              : 'Markers in the picture were replaced with their citations.',
          },
          note:
            drawn.value.issues.length && (drawCounts.get(name ?? '') ?? 0) <= 2
              ? 'Fix these layout problems and draw again under the same name.'
              : 'Drawn. Use it now: place it with a picture operation (props src "' +
                'asset:' +
                drawn.value.asset.name +
                '") or show it. Do not draw it again.',
        };
      },
    },
    {
      name: 'draw_work',
      async run(args, say) {
        const work = await findWork(args.workId);
        if (!work) return noWork;
        const html = typeof args.html === 'string' ? args.html : '';
        if (!html.trim()) return { note: 'Give the HTML of the page.' };
        say(
          work.kind === 'pdf'
            ? 'Laying out the pages…'
            : 'Drawing ' + work.title + '…'
        );
        const width = number(args.width);
        const height = number(args.height);
        const drawn = await bridge.drawWork(projectId, work.id, html, {
          width: width ?? (work.kind === 'pdf' ? 816 : 1600),
          height: height ?? (work.kind === 'pdf' ? 1056 : 900),
        });
        if (!drawn.ok) return { note: drawn.error };
        open.add(work.id);
        return {
          data: {
            issues: drawn.value.issues.map(
              issue => issue.kind + ': ' + issue.detail
            ),
          },
          note: drawn.value.issues.length
            ? 'Fix these layout problems.'
            : 'Drawn.',
        };
      },
    },
    {
      name: 'capture_frame',
      async run(args, say) {
        const wanted = text(args.fileId, 400);
        const all = await deps.files();
        const lower = wanted?.toLowerCase();
        const matches = all.filter(item => item.name.toLowerCase() === lower);
        const byId = all.find(item => item.id === wanted);
        if (!byId && matches.length > 1)
          return {
            note: 'Multiple files share this name. Use list_case_files and specify the exact file ID.',
          };
        const file = byId ?? matches[0];
        if (!file)
          return { note: 'No file with that ID. Use list_case_files.' };
        const kind = fileKind(file.name);
        if (kind !== 'video' && kind !== 'photo')
          return { note: 'Stills come from a video or a photo.' };
        const seconds = args.seconds === undefined ? 0 : number(args.seconds);
        if (seconds === undefined || seconds < 0)
          return { note: 'Give an elapsed time in seconds, starting at zero.' };
        if (kind === 'photo' && seconds !== 0)
          return { note: 'A photo has no elapsed time. Omit seconds.' };
        const requestedTrack = number(args.track);
        if (
          args.track != null &&
          (kind !== 'video' ||
            requestedTrack === undefined ||
            !Number.isSafeInteger(requestedTrack) ||
            requestedTrack < 0)
        )
          return { note: 'Use the video track number in the source.' };
        const region = args.crop;
        if (region != null && !validEvidenceRegion(region))
          return {
            note: 'Give a crop with x, y, width and height between 0 and 1, within the frame.',
          };
        say(
          kind === 'video'
            ? 'Taking a still from ' +
                friendlyName(file.name) +
                ' at ' +
                clock(seconds) +
                '…'
            : 'Taking ' + friendlyName(file.name) + '…'
        );
        const loaded = await deps.read(projectId, file.id);
        const indexed = loaded.ok
          ? loaded.value.passages.filter(p => !diagnostic(p))
          : [];
        const clocks =
          kind === 'video'
            ? indexed.flatMap((p, index) => {
                const at = visualSeconds(p.locator);
                if (at === undefined) return [];
                const stream = /\btrack (\d+)/i.exec(p.locator);
                const track = stream ? Number(stream[1]) : undefined;
                if (
                  requestedTrack !== undefined &&
                  track !== undefined &&
                  requestedTrack !== track
                )
                  return [];
                return [{ seconds: at, track, index }];
              })
            : [];
        const frameMatches = indexedFramesAt(
          clocks,
          seconds,
          Math.round(seconds * 1e6) % 1000 === 0
        );
        const match = frameMatches[0];
        if (
          frameMatches.some(
            m => m.track !== match.track || m.seconds !== match.seconds
          )
        )
          return {
            note: 'Multiple pictures match. Specify the precise time and video track from the source.',
          };
        const track = match?.track ?? requestedTrack;
        const captured = await bridge.frame({
          projectId,
          fileId: file.id,
          seconds: match?.seconds ?? seconds,
          ...(match ? { sampled: true as const } : {}),
          ...(track !== undefined ? { track } : {}),
          ...(region ? { crop: region } : {}),
          ...(text(args.name, 60) ? { name: text(args.name, 60) } : {}),
        });
        if (!captured.ok) return { note: captured.error };
        const origin = captured.value.origin;
        const at = origin.kind === 'frame' ? origin.seconds : seconds;
        // Put the actual frame first even in a dense transcript.
        let passages: CaseCitation[] = [];
        if (loaded.ok) {
          const owner = { ...file, projectId };
          const nearby = selectPassages(
            indexed,
            kind === 'video'
              ? { start: Math.max(0, at - 5), end: at + 10 }
              : { page: 1 }
          );
          passages = (
            match
              ? [match.index, ...nearby.filter(i => i !== match.index)]
              : nearby
          )
            .slice(0, 6)
            .map(index => citation(owner, indexed[index]));
          if (!passages.length && kind === 'photo' && indexed[0])
            passages = [citation(owner, indexed[0])];
        }
        return {
          data: {
            asset: 'asset:' + captured.value.name,
            file: file.name,
            fileId: file.id,
            width: captured.value.width,
            height: captured.value.height,
            ...(kind === 'video'
              ? {
                  time: clock(at),
                  seconds: at,
                  track: origin.kind === 'frame' ? origin.track : track,
                }
              : {}),
          },
          note: 'Captured. Use the asset for the picture. Cite a matching passage only if it describes this precise moment. Nearby frames or audio cannot establish what this frame shows. Keep elapsed time separate from any visible clock. Never infer clock accuracy from two readings.',
          ...(passages.length ? { passages } : {}),
        };
      },
    },
    {
      name: 'route',
      async run(args, say) {
        const places = Array.isArray(args.places)
          ? args.places
              .map(place => text(place, 200))
              .filter((place): place is string => !!place)
          : [];
        if (places.length < 2) return { note: 'Give at least two places.' };
        const mode = args.mode === 'walking' ? 'walking' : 'driving';
        if (!(await allowPlaces(places, say)))
          return {
            note: 'Counsel did not allow sending these places to the map service. Say that the distance was not computed.',
          };
        say('Measuring the route…');
        const found = await bridge.route({
          projectId,
          places: places.map(query => ({ query })),
          mode,
        });
        if (!found.ok) return { note: found.error };
        const r = found.value;
        return {
          data: {
            mode,
            totalMiles: Math.round((r.meters / 1609.344) * 10) / 10,
            totalKilometers: Math.round(r.meters / 100) / 10,
            totalMinutes: Math.round(r.seconds / 6) / 10,
            places: r.places.map(p => ({
              asked: p.query,
              found: p.label,
              lat: p.lat,
              lon: p.lon,
            })),
            legs: r.legs.map(leg => ({
              from: places[leg.from],
              to: places[leg.to],
              miles: Math.round((leg.meters / 1609.344) * 10) / 10,
              minutes: Math.round(leg.seconds / 6) / 10,
            })),
            routeId: r.routeId,
            source: r.service,
          },
          note:
            'To show it, call visual with template route_map and data {"route":"' +
            r.routeId +
            '","labels":[a short name for each place]}. Give the distance and time as estimates from public map data.',
        };
      },
    },
    {
      name: 'locate',
      async run(args, say) {
        const asked = (Array.isArray(args.places) ? args.places : [])
          .map(place =>
            typeof place === 'string'
              ? { query: text(place, 200) }
              : place && typeof place === 'object'
                ? {
                    query: text((place as Record<string, unknown>).query, 200),
                    note: text((place as Record<string, unknown>).note, 200),
                    cite: text((place as Record<string, unknown>).cite, 40),
                  }
                : { query: undefined }
          )
          .filter(
            (place): place is { query: string; note?: string; cite?: string } =>
              !!place.query
          )
          .slice(0, 12);
        if (!asked.length) return { note: 'Give at least one place.' };
        if (
          !(await allowPlaces(
            asked.map(place => place.query),
            say
          ))
        )
          return {
            note: 'Counsel did not allow sending these places to the map service. Say that the places were not mapped.',
          };
        say('Finding the places…');
        const found = await bridge.locate({ projectId, places: asked });
        if (!found.ok) return { note: found.error };
        return {
          data: {
            placesId: found.value.placesId,
            places: found.value.places.map((p, index) => ({
              number: index + 1,
              asked: p.query,
              found: p.label,
            })),
          },
          note:
            'Show them with visual: places_map {"places":"' +
            found.value.placesId +
            '","labels":[...],"from":N} or radius_map {"places":"' +
            found.value.placesId +
            '","center":N,"feet":1000,"zone_label":"..."}. Check each found address matches the one asked.',
        };
      },
    },
    {
      name: 'visual',
      async run(args, say) {
        const template = text(args.template, 40) ?? '';
        const title = text(args.title, 201) ?? '';
        const data =
          args.data &&
          typeof args.data === 'object' &&
          !Array.isArray(args.data)
            ? (args.data as Record<string, unknown>)
            : undefined;
        if (!title || !data)
          return {
            note: 'Give template, a title that states the finding, and data.',
          };
        const key = title.toLowerCase();
        const tries = visualTries.get(key) ?? 0;
        if (tries >= 3)
          return {
            note: 'This picture is already in your reply, or cannot be made; answer counsel in words.',
          };
        const words = [
          title,
          text(args.subtitle, 400),
          text(args.note, 400),
          dataText(data),
        ]
          .filter(Boolean)
          .join('\n');
        const unknown = [
          ...new Set(
            markerRefs(words).filter(
              ref => ref < 1 || ref > ledger.items.length
            )
          ),
        ];
        if (unknown.length && ledger.items.length && tries < 1) {
          visualTries.set(key, tries + 1);
          return {
            data: {
              problems: [
                'These markers name no passage: ' +
                  unknown.map(ref => '[S' + ref + ']').join(' '),
              ],
            },
            note: 'Not shown yet. Use only markers of passages you read, then call visual again. Do not mention this to counsel.',
          };
        }
        const asset = args.asset === true;
        say((asset ? 'Designing a picture for ' : 'Designing ') + title + '…');
        const made = await bridge.visual({
          projectId,
          template,
          title: draftTitle(title),
          subtitle: text(args.subtitle, 401),
          kicker: text(args.kicker, 161),
          note: text(args.note, 401),
          data,
          ...(asset ? { asset: true } : {}),
          citations: workCitations(ledger),
        });
        if (!made.ok) {
          visualTries.set(key, tries + 1);
          return {
            note:
              made.error +
              ' Fix it and call visual once more, or answer in words.',
          };
        }
        if ('asset' in made.value) {
          const picture = made.value.asset;
          lastDrawing = {
            asset: picture.name,
            width: picture.width,
            height: picture.height,
            name: title,
          };
          // Where it sits on a 33.867 x 19.05 cm slide: as wide as fits,
          // at most 17 cm tall, centred.
          const ratio = picture.height / Math.max(1, picture.width);
          let wide = 31.8;
          let tall = wide * ratio;
          if (tall > 17) {
            tall = 17;
            wide = tall / ratio;
          }
          const cm = (value: number) => value.toFixed(2) + 'cm';
          return {
            data: {
              asset: 'asset:' + picture.name,
              width: picture.width,
              height: picture.height,
              slide: {
                x: cm((33.867 - wide) / 2),
                y: cm(1),
                width: cm(wide),
                height: cm(tall),
              },
            },
            note:
              'Made. Place it with an office picture operation (props src "asset:' +
              picture.name +
              '"), keeping its proportions. Do not make it again.',
          };
        }
        const work = made.value.work;
        works.set(work.id, work);
        const delivered = await bridge.deliver(
          projectId,
          work.id,
          workCitations(ledger),
          {
            quoteMismatches: quoteMismatches(words, ledger),
            issues: [],
          }
        );
        if (!delivered.ok) {
          visualTries.set(key, tries + 1);
          return { note: delivered.error };
        }
        visualTries.set(key, 3);
        works.set(work.id, delivered.value);
        deliver(delivered.value);
        return {
          data: { shown: true },
          note: 'Shown in your reply. Answer counsel in one to three sentences; do not describe the picture or how it was made.',
        };
      },
    },
    {
      name: 'show',
      async run(args, say) {
        const title = draftTitle(text(args.title, 140) ?? 'Picture');
        const asset = text(args.asset, 120)?.replace(/^asset:/, '');
        const width = Math.round(number(args.width) ?? 1200);
        const height = Math.round(number(args.height) ?? 700);
        const html = asset
          ? '<img src="asset:' +
            asset +
            '" style="display:block;width:' +
            width +
            'px;height:' +
            height +
            'px;object-fit:contain">'
          : typeof args.html === 'string'
            ? args.html
            : '';
        if (!html.trim())
          return { note: 'Give the HTML of the picture, or asset.' };
        say('Drawing ' + title + '…');
        // One picture per title: showing it again replaces it.
        let work = shown.get(title);
        if (!work) {
          const made = await bridge.create(projectId, 'png', title, 'inline');
          if (!made.ok) return { note: made.error };
          work = made.value;
          shown.set(title, work);
          works.set(work.id, work);
        }
        if (!standalone) open.add(work.id);
        const drawn = await bridge.drawWork(projectId, work.id, html, {
          width,
          height,
        });
        if (!drawn.ok) return { note: drawn.error };
        const unknown = [
          ...new Set(
            markerRefs(htmlText(html)).filter(
              ref => ref < 1 || ref > ledger.items.length
            )
          ),
        ];
        const problems = [
          ...drawn.value.issues.map(issue => issue.kind + ': ' + issue.detail),
          ...(unknown.length
            ? [
                'These markers name no passage: ' +
                  unknown.map(ref => '[S' + ref + ']').join(' '),
              ]
            : []),
        ];
        const times = bounced.get(work.id) ?? 0;
        if (problems.length && (standalone || times < 2)) {
          bounced.set(work.id, times + 1);
          return {
            data: { problems },
            note: 'Not shown yet. Fix these and call show again with the same title. Do not mention them to counsel.',
          };
        }
        const delivered = await bridge.deliver(
          projectId,
          work.id,
          workCitations(ledger),
          {
            quoteMismatches: quoteMismatches(htmlText(html), ledger),
            issues: [],
          }
        );
        if (!delivered.ok) return { note: delivered.error };
        works.set(work.id, delivered.value);
        open.delete(work.id);
        deliver(delivered.value);
        return {
          data: { shown: true },
          note: 'Shown in your reply. Answer counsel in one to three sentences; do not describe the picture or how it was made.',
        };
      },
    },
    {
      name: 'check_work',
      async run(args, say) {
        const work = await findWork(args.workId);
        if (!work) return noWork;
        say(
          (standalone
            ? 'Checking the layout of '
            : 'Checking every citation in ') +
            work.title +
            '…'
        );
        const found = await review(work);
        if (researchRequired) return refuseLegalDraft();
        return {
          data: {
            issues: found.issues,
            markers: markerRefs(found.text).length,
          },
          note: found.issues.length
            ? 'Fix every issue, then check again.'
            : 'No problems found. deliver_work next.',
          limit: 24000,
        };
      },
    },
    {
      name: 'deliver_work',
      async run(args, say) {
        const work = await findWork(args.workId);
        if (!work) return noWork;
        if (standalone && !work.delivered && !open.has(work.id))
          return {
            note: 'This draft has no content yet. Fill it before delivery.',
          };
        say('Preparing ' + work.title + ' for counsel…');
        const found = await review(work);
        if (researchRequired) return refuseLegalDraft();
        // Problems go back to be fixed, at most twice; after that the work is
        // delivered as it is and the card lists what is still open.
        const times = bounced.get(work.id) ?? 0;
        if (
          found.issues.length &&
          (found.incomplete || standalone || times < 2)
        ) {
          bounced.set(work.id, times + 1);
          return {
            data: { issues: found.issues },
            note: 'Not delivered yet: fix these first, then call deliver_work again.',
            limit: 24000,
          };
        }
        const delivered = await bridge.deliver(
          projectId,
          work.id,
          workCitations(ledger),
          {
            quoteMismatches: found.quotes,
            // Preserve unresolved checks when the repair budget runs out.
            issues: found.issues,
          }
        );
        if (!delivered.ok) return { note: delivered.error };
        works.set(work.id, delivered.value);
        open.delete(work.id);
        deliver(delivered.value);
        const check = delivered.value.check;
        return {
          data: {
            delivered: true,
            title: delivered.value.title,
            citations: check?.citations ?? 0,
            citationNeeded: check?.unconfirmed ?? 0,
            pages: delivered.value.previews,
          },
          note: 'Saved in Ordin under your reply. Nothing was sent externally. Say the draft is ready for review, without claiming it was sent or delivered to a recipient. Mention any unresolved checks.',
        };
      },
    },
  ];
  /**
   * Delivers work that was started but not finished when the answer ended
   * (time ran out or the model stopped early), so nothing made is lost.
   */
  async function finishOpen() {
    if (researchRequired) return;
    for (const id of open) {
      const work = works.get(id);
      if (!work) continue;
      const found = await review(work);
      if (researchRequired) return;
      if (found.incomplete || (standalone && found.issues.length)) continue;
      const delivered = await bridge.deliver(
        projectId,
        id,
        workCitations(ledger),
        {
          quoteMismatches: found.quotes,
          // Preserve unresolved checks when the repair budget runs out.
          issues: found.issues,
        }
      );
      if (delivered.ok) {
        open.delete(id);
        deliver(delivered.value);
      }
    }
    // A picture was drawn but never shown before time ran out: show it.
    if (!deliveredAny && lastDrawing) {
      const title = lastDrawing.name?.replace(/[-_]+/g, ' ') || 'Picture';
      const made = await bridge.create(
        projectId,
        'png',
        draftTitle(title.charAt(0).toUpperCase() + title.slice(1)),
        'inline'
      );
      if (!made.ok) return;
      const html =
        '<img src="asset:' +
        lastDrawing.asset +
        '" style="display:block;width:' +
        lastDrawing.width +
        'px;height:' +
        lastDrawing.height +
        'px">';
      const drawn = await bridge.drawWork(projectId, made.value.id, html, {
        width: lastDrawing.width,
        height: lastDrawing.height,
      });
      if (!drawn.ok || (standalone && drawn.value.issues.length)) return;
      const delivered = await bridge.deliver(
        projectId,
        made.value.id,
        workCitations(ledger),
        { quoteMismatches: [], issues: [] }
      );
      if (delivered.ok) deliver(delivered.value);
    }
  }
  const guarded = tools.map((tool): AgentTool => ({
    name: tool.name,
    async run(args, say) {
      if (researchRequired) return refuseLegalDraft();
      if (
        ['make_work', 'draw', 'draw_work', 'visual', 'show'].includes(tool.name)
      ) {
        // Include captions and inline SVG text, even where a drawing is
        // immediately rasterized and no longer available for inspection.
        const { html, ...fields } = args;
        const markup = typeof html === 'string' ? html : '';
        const labels = [
          ...markup.matchAll(
            /\s(?:aria-label|title|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
          ),
        ].map(m => htmlText(m[1] ?? m[2] ?? m[3]));
        const visible = [dataText(fields), htmlText(markup), ...labels].join(
          '\n'
        );
        if (unsupportedLaw(recordText(visible, ledger.items)))
          return refuseLegalDraft();
      }
      return tool.run(args, say);
    },
  }));
  return Object.assign(guarded, { finishOpen });
}

/** What a reply keeps about a delivered work product. */
export function workProductRef(work: WorkProduct): WorkProductRef {
  return {
    ...(work.indexedExport ? { indexed: true as const } : {}),
    id: work.id,
    title: work.title,
    kind: work.kind,
    fileName: work.fileName,
    previews: work.previews,
    updatedAt: work.updatedAt,
    citations: work.check?.citations ?? 0,
    unconfirmed: work.check?.unconfirmed ?? 0,
    quoteMismatches: (work.check?.quoteMismatches ?? [])
      .slice(0, 20)
      .map(item => item.slice(0, 400)),
    issues: (work.check?.issues ?? []).slice(0, 50),
    ...(work.display === 'inline' ? { inline: true as const } : {}),
  };
}
