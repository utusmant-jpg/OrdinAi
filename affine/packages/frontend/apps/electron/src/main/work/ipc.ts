import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import {
  type BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  net,
  shell,
  type WebContents,
} from 'electron';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';

import {
  type DrawRequest,
  type FrameRequest,
  isOfficeKind,
  isStandaloneWorkId,
  isWorkKind,
  type LocateRequest,
  type OfficeRequest,
  type RouteRequest,
  type RouteResult,
  type VisualRequest,
  type WorkBridge,
  type WorkCitation,
  type WorkProduct,
  type WorkResult,
} from '../../shared/ordin-work';
import { documentToolPath, runPdfJob } from '../discovery/run-pdf-worker';
import type { DiscoveryStore } from '../discovery/store';
import { getQuickStore } from '../evidence/quick-store';
import { isModelCaller } from '../models/ipc';
import {
  type CitationCount,
  replaceMarkersInHtml,
  replaceMarkersInPackage,
  sourceLines,
} from './citations';
import {
  applyOperations,
  checkOperations,
  createOfficeFile,
  type Engine,
  EngineError,
  engineFileName,
  engineHelp,
  validateFile,
  viewFile,
} from './engine';
import { captureFrame, frameSize } from './frames';
import {
  checkPdf,
  checkWord,
  digest,
  documentHtml,
  documentWord,
  exportSources,
  indexedDocument,
} from './indexed-document';
import { namesEngine, stampOrdinProperties } from './metadata';
import { locate, PlaceError, route } from './places';
import {
  printIndexedDocument,
  renderDrawing,
  renderOfficePreview,
  renderPages,
  renderVisual,
} from './render';
import { routeMap } from './route-map';
import { WorkError, workFileName, WorkStore } from './store';
import { visualDeck, visualPages, visualPdf } from './visual-export';
import {
  buildVisual,
  checkVisualRequest,
  type VisualContext,
  VisualDataError,
} from './visuals';
import { applyEdit, bindFrames, initialEdit } from './visuals/edits';
import { esc, page as visualPage } from './visuals/theme';

const MAX_HTML = 4 * 1024 * 1024;
let store: WorkStore | undefined;
export function workStore() {
  return store;
}

async function result<T>(task: () => Promise<T>): Promise<WorkResult<T>> {
  try {
    return { ok: true, value: await task() };
  } catch (error) {
    const known =
      error instanceof WorkError ||
      error instanceof EngineError ||
      error instanceof PlaceError ||
      error instanceof VisualDataError;
    if (!known) console.error('Work product request failed', error);
    return {
      ok: false,
      error: known
        ? error.message
        : error instanceof Error && error.message.length < 300
          ? error.message
          : 'That could not be done right now.',
    };
  }
}

function dimension(value: unknown, min: number, max: number, fallback: number) {
  const n =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.round(value)
      : fallback;
  return Math.max(min, Math.min(max, n));
}

/** Pictures of slides joined into a PDF, one slide a page. */
async function imagesToPdf(images: Buffer[]) {
  const pdf = await PDFDocument.create();
  pdf.setProducer('Ordin');
  pdf.setCreator('Ordin');
  for (const bytes of images) {
    const image = await pdf.embedPng(bytes);
    const page = pdf.addPage([image.width / 2, image.height / 2]);
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: image.width / 2,
      height: image.height / 2,
    });
  }
  return Buffer.from(await pdf.save());
}

async function stampPdf(bytes: Uint8Array, title: string) {
  const pdf = await PDFDocument.load(bytes);
  pdf.setProducer('Ordin');
  pdf.setCreator('Ordin');
  pdf.setAuthor('Ordin');
  pdf.setTitle(title);
  return Buffer.from(await pdf.save());
}

type ExportDiscovery = Pick<
  DiscoveryStore,
  'openOriginal' | 'getFile' | 'transcriptForExport'
>;

async function copyChecked(
  work: WorkProduct,
  source: string,
  destination: string,
  asPdf = false
) {
  if (!work.indexedExport) return copyFile(source, destination);
  const bytes = await readFile(source);
  const expected = asPdf ? work.indexedExport.pdf : work.indexedExport.file;
  if (digest(bytes) !== expected)
    throw new WorkError(
      'The checked export has changed. Create a new copy from the original sources.'
    );
  await writeFile(destination, bytes);
  if (digest(await readFile(destination)) !== expected)
    throw new WorkError(
      'The saved copy could not be verified. Retry the export.'
    );
}

export function createWorkService(deps: {
  root: string;
  engineHome: string;
  engineBinary: string;
  discovery: ExportDiscovery;
  transport: typeof fetch;
  window: () => BrowserWindow | undefined;
}): WorkBridge {
  const works = new WorkStore(deps.root);
  store = works;
  const engine: Engine = { binary: deps.engineBinary, home: deps.engineHome };
  const engineReady = () => {
    if (!existsSync(engine.binary))
      throw new WorkError(
        'The office engine is missing from this installation. Reinstall Ordin.'
      );
  };
  // One change at a time per work product.
  const queues = new Map<string, Promise<unknown>>();
  function serial<T>(workId: string, task: () => Promise<T>) {
    const previous = queues.get(workId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    queues.set(workId, next);
    const clear = () => {
      if (queues.get(workId) === next) queues.delete(workId);
    };
    void next.then(clear, clear);
    return next;
  }

  const newId = () => randomBytes(8).toString('hex');
  /** Route and place lookups are kept with the matter's pictures, for maps. */
  async function keep(
    projectId: string,
    kind: 'route' | 'places',
    id: string,
    value: unknown
  ) {
    const folder = works.assetFolder(projectId);
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, kind + '-' + id + '.json'),
      JSON.stringify(value)
    );
  }

  /**
   * A design rendered with its citations: chips show the source number and
   * the sources are listed under the picture, in the picture's own style.
   */
  async function deliverVisual(
    projectId: string,
    source: string,
    fallback: string | undefined,
    page: {
      width?: number;
      height?: number;
      allowHosts?: string[];
      waitReady?: boolean;
    },
    list: WorkCitation[],
    forFile = false
  ) {
    const finish = (html: string) => {
      if (isStandaloneWorkId(projectId))
        html = html
          .replace(
            'Generated demonstrative · Review against the original evidence',
            'Draft visual · Based on this chat · No linked case sources'
          )
          .replace(
            'Edited demonstrative · Check changes against the sources',
            'Edited draft · Review before use'
          );
      const replaced = replaceMarkersInHtml(html, list, 'numbered');
      // In the reply, chips show the source number. In a slide or document
      // the file numbers its own sources, so the picture names its sources
      // without numbers that could disagree with the file's.
      let out = forFile
        ? replaced.html.replace(/<span class="ov-cite">\[\d+\]<\/span>/g, '')
        : replaced.html
            .replace(/(<span class="ov-cite">)\[(\d+)\](<\/span>)/g, '$1$2$3')
            .replace(/(<span class="ov-cite">\d+<\/span>)(?:\s*\1)+/g, '$1');
      if (replaced.count.order.length) {
        const lines = sourceLines(replaced.count.order);
        const band = forFile
          ? '<div class="ov-sources">Sources: ' +
            escapeHtml(
              lines.map(line => line.replace(/^\[\d+\]\s*/, '')).join(' · ')
            ) +
            '</div>'
          : '<div class="ov-sources"><div class="ov-label">Sources</div>' +
            lines.map(line => '<div>' + escapeHtml(line) + '</div>').join('') +
            '</div>';
        out = out.includes('</main>')
          ? out.replace('</main>', () => band + '</main>')
          : out + band;
      }
      return { html: out, count: replaced.count };
    };
    const width = dimension(page.width, 200, 4000, 1300);
    const height = page.height
      ? dimension(page.height, 100, 6000, 900)
      : undefined;
    const first = finish(source);
    const rendered = await renderVisual(
      await inlineAssets(first.html, works.assetFolder(projectId)),
      {
        width,
        height,
        allowHosts: Array.isArray(page.allowHosts)
          ? page.allowHosts.map(String)
          : undefined,
        waitReady: page.waitReady === true,
      }
    );
    if (!rendered.failed)
      return {
        png: rendered.png,
        count: first.count,
        rows: rendered.rows,
        issues: rendered.issues,
        width,
        height: rendered.height,
      };
    if (!fallback)
      throw new WorkError(
        'The map could not be loaded. Check the connection and try again.'
      );
    const second = finish(fallback);
    const plain = await renderVisual(
      await inlineAssets(second.html, works.assetFolder(projectId)),
      { width }
    );
    return {
      png: plain.png,
      count: second.count,
      rows: plain.rows,
      issues: plain.issues,
      width,
      height: plain.height,
    };
  }

  function visualContext(projectId: string) {
    const assets = works.assetFolder(projectId);
    const kept = <T>(kind: string, id: string): T | undefined => {
      if (!/^[a-f0-9]{8,32}$/.test(id)) return undefined;
      const file = path.join(assets, kind + '-' + id + '.json');
      return existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as T)
        : undefined;
    };
    const ctx: VisualContext = {
      asset: name => {
        const file = String(name ?? '').replace(/^asset:/, '');
        return /^[\w-]{1,80}\.(?:png|jpe?g|gif|webp)$/i.test(file) &&
          existsSync(path.join(assets, file))
          ? 'asset:' + file
          : undefined;
      },
      route: id => kept<RouteResult>('route', id),
      places: id => kept('places', id),
    };
    return ctx;
  }

  async function writePreviews(
    work: WorkProduct,
    previews: Buffer[],
    pdf?: Buffer
  ) {
    const folder = works.previewFolder(work.projectId, work.id);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    for (const [index, png] of previews.entries())
      await writeFile(
        works.previewFile(work.projectId, work.id, index + 1),
        png
      );
    if (pdf)
      await writeFile(
        path.join(folder, 'document.pdf'),
        await stampPdf(pdf, work.title)
      );
    return previews.length;
  }

  async function officePreview(work: WorkProduct) {
    const file = works.file(work);
    const html = (await viewFile(engine, file, 'html')).output;
    const kind = work.kind as 'docx' | 'pptx' | 'xlsx';
    const rendered = await renderOfficePreview(html, kind);
    if (rendered.paged)
      return { ...rendered, pdf: await stampPdf(rendered.pdf, work.title) };
    const pdf =
      kind === 'pptx' ? await imagesToPdf(rendered.previews) : rendered.pdf;
    return { ...rendered, pdf };
  }

  return {
    indexedDocument: request =>
      result(async () => {
        const sources = await exportSources(
          request,
          deps.discovery,
          getQuickStore
        );
        const { blocks, files, citations, title, sourceRows } = indexedDocument(
          request,
          sources
        );
        const work = await works.create(request.projectId, request.kind, title);
        try {
          const html = documentHtml(blocks);
          await writePreviews(work, [], await printIndexedDocument(html));
          const preview = path.join(
            works.previewFolder(work.projectId, work.id),
            'document.pdf'
          );
          const pdf = await readFile(preview);
          const proof = await runPdfJob<{ text: string; pages: number }>({
            kind: 'export-text',
            filename: preview,
          });
          checkPdf(proof.text, blocks);
          const file = works.file(work);
          await writeFile(
            file,
            work.kind === 'docx' ? documentWord(blocks) : pdf
          );
          const saved = await readFile(file);
          if (work.kind === 'docx') checkWord(saved, blocks);
          else if (!saved.equals(pdf))
            throw new WorkError('The saved PDF changed. Try the export again.');
          await writeFile(
            path.join(works.folder(work.projectId, work.id), 'source.html'),
            html
          );
          const delivered = await works.touch(work, {
            delivered: true,
            previews: proof.pages,
            citations,
            indexedExport: {
              file: digest(saved),
              pdf: digest(pdf),
              sourceRows,
            },
            check: {
              checkedAt: Date.now(),
              citations: citations.length,
              issues: [],
              unconfirmed: 0,
              quoteMismatches: [],
            },
          });
          return { work: { ...delivered, citations: undefined }, files };
        } catch (error) {
          await works.remove(work.projectId, work.id);
          throw error;
        }
      }),
    create: (projectId, kind, title, display) =>
      result(async () => {
        if (!isWorkKind(kind))
          throw new WorkError('Choose docx, pptx, xlsx, pdf or png.');
        const work = await works.create(
          projectId,
          kind,
          String(title ?? ''),
          display === 'inline' && kind === 'png' ? 'inline' : undefined
        );
        if (isOfficeKind(kind)) {
          engineReady();
          await createOfficeFile(engine, works.file(work));
          const file = works.file(work);
          // US courts and firms use Letter paper with one-inch margins.
          if (kind === 'docx')
            await applyOperations(engine, file, [
              {
                command: 'set',
                path: '/section[1]',
                props: {
                  pageWidth: '8.5in',
                  pageHeight: '11in',
                  marginTop: '1in',
                  marginBottom: '1in',
                  marginLeft: '1in',
                  marginRight: '1in',
                },
              },
            ]);
          await writeFile(
            file,
            stampOrdinProperties(await readFile(file), work.title)
          );
        }
        return work;
      }),
    list: projectId => result(() => works.list(projectId)),
    get: (projectId, workId) => result(() => works.get(projectId, workId)),
    office: (request: OfficeRequest) =>
      result(async () => {
        const work = await works.get(request.projectId, request.workId);
        if (!isOfficeKind(work.kind))
          throw new WorkError(
            'This work is a ' + work.kind + '; use draw_work to change it.'
          );
        engineReady();
        const file = works.file(work);
        if (request.help !== undefined)
          return engineHelp(engine, request.help, path.dirname(file));
        if (request.view !== undefined) {
          if (
            !['outline', 'text', 'issues', 'stats', 'annotated'].includes(
              request.view
            )
          )
            throw new WorkError(
              'Choose outline, text, issues, stats or annotated.'
            );
          return viewFile(engine, file, request.view);
        }
        if (work.indexedExport)
          throw new WorkError(
            'Create a separate draft to edit a checked export.'
          );
        const operations = checkOperations(
          request.operations,
          works.assetFolder(work.projectId)
        );
        return serial(work.id, async () => {
          const applied = await applyOperations(engine, file, operations);
          await writeFile(
            file,
            stampOrdinProperties(await readFile(file), work.title)
          );
          await works.touch(work, { delivered: false });
          return applied;
        });
      }),
    draw: (request: DrawRequest) =>
      result(async () => {
        if (isStandaloneWorkId(request.projectId) && request.citations?.length)
          throw new WorkError(
            'Drafts in this chat cannot cite matter sources.'
          );
        if (typeof request.html !== 'string' || !request.html.trim())
          throw new WorkError('Give the HTML or SVG to draw.');
        if (request.html.length > MAX_HTML)
          throw new WorkError('The drawing is too large.');
        const width = dimension(request.width, 64, 4000, 1600);
        const height = dimension(request.height, 64, 4000, 900);
        // A drawing is final pixels: its markers become citations now.
        const cited = replaceMarkersInHtml(
          request.html,
          Array.isArray(request.citations)
            ? request.citations.slice(0, 2000)
            : []
        );
        const html = await inlineAssets(
          cited.html,
          works.assetFolder(request.projectId)
        );
        const rendered = await renderDrawing(html, width, height);
        const asset = await works.saveAsset(request.projectId, rendered.png, {
          name: request.name,
          width,
          height,
          origin: { kind: 'drawing' },
        });
        return {
          asset,
          issues: rendered.issues,
          unconfirmed: cited.count.unconfirmed,
        };
      }),
    drawWork: (projectId, workId, html, page) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        if (work.indexedExport)
          throw new WorkError(
            'Create a separate draft to edit a checked export.'
          );
        if (isOfficeKind(work.kind))
          throw new WorkError(
            'This work is an office file; change it with the office tool.'
          );
        if (typeof html !== 'string' || !html.trim())
          throw new WorkError('Give the HTML to draw.');
        if (html.length > MAX_HTML)
          throw new WorkError('The page is too large.');
        const folder = works.folder(projectId, workId);
        await writeFile(path.join(folder, 'source.html'), html);
        await writeFile(
          path.join(folder, 'page.json'),
          JSON.stringify(page ?? {})
        );
        const inlined = await inlineAssets(html, works.assetFolder(projectId));
        const width = dimension(
          page?.width,
          200,
          4000,
          work.kind === 'pdf' ? 816 : 1600
        );
        const height = dimension(
          page?.height,
          200,
          4000,
          work.kind === 'pdf' ? 1056 : 900
        );
        const rendered =
          work.kind === 'pdf'
            ? await renderPages(inlined, { width, height })
            : await renderDrawing(inlined, width, height);
        await works.touch(work, { delivered: false });
        return { issues: rendered.issues };
      }),
    frame: (request: FrameRequest) =>
      result(async () => {
        if (isStandaloneWorkId(request.projectId))
          throw new WorkError('This chat has no linked recordings.');
        const original = await deps.discovery.openOriginal(
          request.projectId,
          request.fileId,
          true,
          true
        );
        try {
          const seconds = request.seconds;
          const {
            bytes: png,
            at,
            track,
          } = await captureFrame(
            original.path,
            original.file.name,
            seconds,
            request.crop,
            request
          );
          await original.verify();
          await original.checkLink();
          return await works.saveAsset(request.projectId, png, {
            name: request.name ?? 'frame',
            ...frameSize(png),
            origin: {
              kind: 'frame',
              fileId: request.fileId,
              file: original.file.name,
              seconds: at,
              ...(track !== undefined ? { track } : {}),
              ...(request.crop ? { crop: request.crop } : {}),
            },
          });
        } finally {
          await original.handle.close().catch(() => {});
        }
      }),
    route: (request: RouteRequest) =>
      result(async () => {
        if (isStandaloneWorkId(request.projectId))
          throw new WorkError('Map lookup is not available in this chat.');
        const routeId = newId();
        const found: RouteResult = {
          ...(await route(request, deps.transport)),
          routeId,
        };
        // A plain map of the route, kept for when the full map cannot load.
        try {
          const map = await routeMap(found, deps.transport);
          const asset = await works.saveAsset(request.projectId, map.png, {
            name: 'route-map',
            width: map.width,
            height: map.height,
            origin: { kind: 'drawing' },
          });
          found.map = {
            asset: 'asset:' + asset.name,
            width: map.width,
            height: map.height,
            attribution: map.attribution,
          };
        } catch (error) {
          console.warn('The route map could not be drawn', error);
        }
        await keep(request.projectId, 'route', routeId, found);
        return found;
      }),
    locate: (request: LocateRequest) =>
      result(async () => {
        if (isStandaloneWorkId(request.projectId))
          throw new WorkError('Map lookup is not available in this chat.');
        const placesId = newId();
        const set = await locate(request, deps.transport);
        await keep(request.projectId, 'places', placesId, set);
        return { ...set, placesId };
      }),
    visual: (request: VisualRequest) =>
      result(async () => {
        const projectId = String(request?.projectId ?? '');
        if (
          isStandaloneWorkId(projectId) &&
          (request.citations?.length ||
            /^(?:route_map|places_map|radius_map|evidence_gallery)$/.test(
              request.template
            ))
        )
          throw new WorkError(
            'Choose a draft design without linked evidence or map lookups.'
          );
        const ctx = visualContext(projectId);
        const asked = bindFrames(
          checkVisualRequest(request),
          name => {
            const file = name.replace(/^asset:/, '');
            if (!/^[\w-]{1,80}\.png$/i.test(file) || !ctx.asset(name))
              return undefined;
            const sidecar = path.join(
              works.assetFolder(projectId),
              file + '.json'
            );
            if (!existsSync(sidecar)) return undefined;
            const asset = JSON.parse(readFileSync(sidecar, 'utf8'));
            return asset.projectId === projectId && asset.name === file
              ? asset
              : undefined;
          },
          Array.isArray(request.citations) ? request.citations : []
        );
        const built = buildVisual(asked, ctx);
        if (built.html.length > MAX_HTML * 2)
          throw new WorkError('The picture is too large.');
        // If the street map cannot load, the plain route map stands in.
        const map =
          asked.template === 'route_map'
            ? ctx.route(String(asked.data.route ?? ''))?.map
            : undefined;
        const fallback = map
          ? visualPage(
              asked,
              `<img src="${esc(map.asset)}" width="1196" style="display:block;width:1196px;height:auto;border-radius:18px;border:1px solid #e7e5e4">`
            )
          : undefined;
        const page = {
          visual: asked.template,
          original: asked,
          width: built.width,
          height: built.height,
          allowHosts: built.allowHosts,
          waitReady: built.waitReady,
        };
        if (request.asset) {
          const drawn = await deliverVisual(
            projectId,
            built.html,
            fallback,
            page,
            Array.isArray(request.citations)
              ? request.citations.slice(0, 2000)
              : [],
            true
          );
          const error = drawn.issues.find(i =>
            [
              'outside-canvas',
              'text-cut-off',
              'missing-picture',
              'overlapping-text',
            ].includes(i.kind)
          );
          if (error)
            throw new WorkError(
              error.detail + '. Shorten a label or show fewer items.'
            );
          const asset = await works.saveAsset(projectId, drawn.png, {
            name: asked.title,
            width: drawn.width,
            height: drawn.height,
            origin: { kind: 'drawing' },
          });
          return { asset, unconfirmed: drawn.count.unconfirmed };
        }
        const work = await works.create(
          projectId,
          'png',
          asked.title,
          'inline'
        );
        const folder = works.folder(projectId, work.id);
        await writeFile(path.join(folder, 'source.html'), built.html);
        await writeFile(path.join(folder, 'page.json'), JSON.stringify(page));
        if (fallback)
          await writeFile(path.join(folder, 'fallback.html'), fallback);
        return { work };
      }),
    inspect: (projectId, workId) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        const issues: string[] = [];
        let text = '';
        if (isOfficeKind(work.kind)) {
          engineReady();
          const file = works.file(work);
          const valid = await validateFile(engine, file);
          if (!valid.ok)
            issues.push(
              'The file does not validate: ' + valid.output.slice(0, 1500)
            );
          // The engine's style suggestions (indents and the like) are not
          // problems for counsel and are not reported.
          text = (await viewFile(engine, file, 'text')).output;
          const rendered = await renderOfficePreview(
            (await viewFile(engine, file, 'html')).output,
            work.kind as 'docx' | 'pptx' | 'xlsx'
          );
          for (const issue of rendered.issues)
            issues.push(issue.kind + ': ' + issue.detail);
          if (!rendered.paged && !rendered.previews.length)
            issues.push('The file shows no pages.');
        } else {
          const folder = works.folder(projectId, workId);
          if (!existsSync(path.join(folder, 'source.html')))
            issues.push('Nothing has been drawn yet. Use draw_work.');
          else text = await readFile(path.join(folder, 'source.html'), 'utf8');
        }
        return { issues, text: text.slice(0, 60000) };
      }),
    text: (projectId, workId) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        if (isOfficeKind(work.kind)) {
          engineReady();
          return (await viewFile(engine, works.file(work), 'text')).output;
        }
        const source = path.join(
          works.folder(projectId, workId),
          'source.html'
        );
        return existsSync(source) ? await readFile(source, 'utf8') : '';
      }),
    deliver: (projectId, workId, citations: WorkCitation[], check) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        if (work.indexedExport)
          throw new WorkError(
            'Create a separate draft to edit a checked export.'
          );
        return serial(work.id, async () => {
          const list = Array.isArray(citations) ? citations.slice(0, 2000) : [];
          if (isStandaloneWorkId(projectId) && list.length)
            throw new WorkError(
              'Drafts in this chat cannot cite matter sources.'
            );
          let count: CitationCount;
          let visualEdit: WorkProduct['visualEdit'];
          let visualRows: number[] | undefined;
          if (work.revision)
            throw new WorkError(
              'This visual has been edited. Make a new version to replace it.'
            );
          let previews = 0;
          const issues = Array.isArray(check?.issues)
            ? check.issues.slice(0, 50)
            : [];
          // Source labels and slides can change layout after the first preview.
          const collect = (result: {
            issues: { kind: string; detail: string }[];
          }) => {
            for (const issue of result.issues)
              issues.push(issue.kind + ': ' + issue.detail);
          };
          if (isOfficeKind(work.kind)) {
            engineReady();
            const file = works.file(work);
            // Slides have no room for a full citation: they carry numbers,
            // explained on Sources slides at the end.
            const numbered = work.kind === 'pptx';
            const replaced = replaceMarkersInPackage(
              await readFile(file),
              list,
              numbered ? 'numbered' : 'inline'
            );
            count = replaced.count;
            await writeFile(file, replaced.bytes);
            if (numbered && count.order.length) {
              const slides = Object.keys(
                unzipSync(replaced.bytes, {
                  filter: entry =>
                    /^ppt\/slides\/slide\d+\.xml$/.test(entry.name),
                })
              ).length;
              const lines = sourceLines(count.order);
              const operations: Record<string, unknown>[] = [];
              for (
                let start = 0, page = 1;
                start < lines.length;
                start += 12, page++
              ) {
                operations.push(
                  {
                    command: 'add',
                    parent: '/',
                    type: 'slide',
                    props: {
                      title:
                        lines.length > 12
                          ? 'Sources (' + page + ')'
                          : 'Sources',
                    },
                  },
                  {
                    command: 'add',
                    parent: '/slide[' + (slides + page) + ']',
                    type: 'shape',
                    props: {
                      text: lines.slice(start, start + 12).join('\n'),
                      x: '1.5cm',
                      y: '4cm',
                      width: '30.8cm',
                      height: '13.5cm',
                      size: '18',
                    },
                  }
                );
              }
              const added = await applyOperations(engine, file, operations);
              if (!added.ok)
                issues.push('The sources slide could not be added.');
            }
            const stamped = stampOrdinProperties(
              await readFile(file),
              work.title
            );
            if (namesEngine(stamped))
              throw new WorkError('The file properties could not be set.');
            await writeFile(file, stamped);
            const rendered = await officePreview(work);
            collect(rendered);
            previews = await writePreviews(
              work,
              rendered.previews,
              rendered.pdf
            );
          } else {
            const folder = works.folder(projectId, workId);
            const source = path.join(folder, 'source.html');
            if (!existsSync(source))
              throw new WorkError('Nothing has been drawn yet.');
            // A fixed-size picture carries numbers and a sources band below it.
            const replaced = replaceMarkersInHtml(
              await readFile(source, 'utf8'),
              list,
              work.kind === 'png' ? 'numbered' : 'inline'
            );
            count = replaced.count;
            const page = JSON.parse(
              await readFile(path.join(folder, 'page.json'), 'utf8').catch(
                () => '{}'
              )
            );
            if (work.kind === 'png' && typeof page?.visual === 'string') {
              const fallback = path.join(folder, 'fallback.html');
              const drawn = await deliverVisual(
                projectId,
                await readFile(source, 'utf8'),
                existsSync(fallback)
                  ? await readFile(fallback, 'utf8')
                  : undefined,
                page,
                list
              );
              const layoutError = drawn.issues.find(i =>
                [
                  'outside-canvas',
                  'text-cut-off',
                  'missing-picture',
                  'overlapping-text',
                ].includes(i.kind)
              );
              if (layoutError)
                throw new WorkError(
                  layoutError.detail + '. Shorten a label or show fewer items.'
                );
              if (page.original && !page.allowHosts?.length)
                visualEdit = initialEdit(checkVisualRequest(page.original));
              visualRows = drawn.rows;
              count = drawn.count;
              collect(drawn);
              await writeFile(works.file(work), drawn.png);
              previews = await writePreviews(work, [drawn.png]);
            } else {
              const inlined = await inlineAssets(
                replaced.html,
                works.assetFolder(projectId)
              );
              const width = dimension(
                page?.width,
                200,
                4000,
                work.kind === 'pdf' ? 816 : 1600
              );
              const height = dimension(
                page?.height,
                200,
                4000,
                work.kind === 'pdf' ? 1056 : 900
              );
              if (work.kind === 'pdf') {
                const rendered = await renderPages(inlined, { width, height });
                collect(rendered);
                await writeFile(
                  works.file(work),
                  await stampPdf(rendered.pdf, work.title)
                );
                previews = await writePreviews(
                  work,
                  rendered.previews,
                  rendered.pdf
                );
              } else {
                const rendered = await renderDrawing(inlined, width, height);
                collect(rendered);
                let png = rendered.png;
                if (count.order.length) {
                  const lines = sourceLines(count.order);
                  const band = 28 + 22 * lines.length;
                  png = (
                    await renderDrawing(
                      '<div style="margin:0;width:' +
                        width +
                        'px;font:15px/22px Arial,sans-serif;color:#333;background:#fff">' +
                        '<img style="display:block" width="' +
                        width +
                        '" height="' +
                        height +
                        '" src="data:image/png;base64,' +
                        png.toString('base64') +
                        '">' +
                        '<div style="padding:10px 24px;border-top:1px solid #ccc">' +
                        lines
                          .map(line => '<div>' + escapeHtml(line) + '</div>')
                          .join('') +
                        '</div></div>',
                      width,
                      height + band
                    )
                  ).png;
                }
                await writeFile(works.file(work), png);
                previews = await writePreviews(work, [png]);
              }
            }
          }
          return works.touch(work, {
            delivered: true,
            ...(visualEdit ? { visualEdit } : {}),
            visualRows,
            previews,
            citations: list.filter(citation => count.used.has(citation.ref)),
            check: {
              checkedAt: Date.now(),
              citations: count.citations,
              unconfirmed: count.unconfirmed,
              quoteMismatches: Array.isArray(check?.quoteMismatches)
                ? check.quoteMismatches.slice(0, 50).map(String)
                : [],
              issues: [...new Set(issues.map(String))].slice(0, 50),
            },
          });
        });
      }),
    editVisual: (projectId, workId, updatedAt, change) =>
      result(async () =>
        serial(workId, async () => {
          const work = await works.get(projectId, workId);
          if (work.kind !== 'png' || !work.visualEdit || !work.delivered)
            throw new WorkError('This picture has no editable template.');
          if (work.updatedAt !== updatedAt)
            throw new WorkError(
              'This picture changed. Reopen the preview before editing.'
            );
          const page = JSON.parse(
            await readFile(
              path.join(works.folder(projectId, workId), 'page.json'),
              'utf8'
            )
          );
          const original = checkVisualRequest(page.original);
          const history = [...(work.visualHistory ?? [])];
          const edit = change === 'undo' ? history.pop() : change;
          if (!edit)
            throw new WorkError('There are no earlier changes to undo.');
          if (change !== 'undo') history.push(work.visualEdit);
          const citations = work.citations ?? [];
          const standalone = isStandaloneWorkId(projectId);
          if (
            standalone &&
            typeof edit.title === 'string' &&
            !/^draft\b/i.test(edit.title)
          )
            edit.title = 'Draft — ' + edit.title;
          const next = applyEdit(original, edit, citations, standalone);
          const built = buildVisual(next.request, visualContext(projectId));
          if (built.allowHosts?.length)
            throw new WorkError('Make a new map to refresh the tiles.');
          const rendered = await deliverVisual(
            projectId,
            next.style(built.html),
            undefined,
            { width: built.width, height: built.height },
            citations
          );
          const issue = rendered.issues.find(i =>
            [
              'outside-canvas',
              'missing-picture',
              'text-cut-off',
              'overlapping-text',
              'script-error',
            ].includes(i.kind)
          );
          if (issue)
            throw new WorkError(
              'The edit was not saved. ' +
                issue.detail +
                '. Shorten a label or show fewer items.'
            );
          if (rendered.count.unconfirmed > (work.check?.unconfirmed ?? 0))
            throw new WorkError('An edited source could not be verified.');
          const revision = newId();
          // Write the new image first. The atomic work.json swap publishes it
          // and its matching history, citations and review together.
          await writeFile(works.file({ ...work, revision }), rendered.png);
          const issues = rendered.issues.map(
            issue => issue.kind + ': ' + issue.detail
          );
          if (next.changed && !standalone)
            issues.unshift(
              'Edited demonstrative. Review changes against the cited sources.'
            );
          const saved = await works.touch(work, {
            revision,
            visualEdit: edit,
            visualRows: rendered.rows,
            visualHistory: history.slice(-20),
            title: next.request.title,
            fileName: workFileName(next.request.title, 'png'),
            check: {
              checkedAt: Date.now(),
              citations: rendered.count.citations,
              unconfirmed: rendered.count.unconfirmed,
              quoteMismatches: work.check?.quoteMismatches ?? [],
              issues,
            },
          });
          if (work.revision)
            await rm(works.file(work), { force: true }).catch(() => {});
          return saved;
        })
      ),
    saveAs: (projectId, workId, pdf) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        const asPdf = pdf === true && work.kind !== 'pdf';
        const asDeck = pdf === 'pptx' && work.kind === 'png';
        const source =
          asPdf && work.kind !== 'png'
            ? path.join(works.previewFolder(projectId, workId), 'document.pdf')
            : works.file(work);
        if (!existsSync(source))
          throw new WorkError(
            asPdf
              ? 'Open the work once so Ordin can prepare its PDF.'
              : 'The file is missing.'
          );
        const extension = asDeck ? 'pptx' : asPdf ? 'pdf' : work.kind;
        const options = {
          defaultPath: work.fileName.replace(/\.[a-z]+$/, '.' + extension),
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        };
        const owner = deps.window();
        const chosen = owner
          ? await dialog.showSaveDialog(owner, options)
          : await dialog.showSaveDialog(options);
        if (chosen.canceled || !chosen.filePath) return false;
        if (asDeck) {
          engineReady();
          const bytes = await visualDeck(
            visualPages(await readFile(source), work.visualRows, true, bytes =>
              nativeImage.createFromBuffer(bytes)
            ),
            work.title,
            engine,
            works.folder(projectId, workId)
          );
          await writeFile(chosen.filePath, bytes);
        } else if (asPdf && work.kind === 'png') {
          await writeFile(
            chosen.filePath,
            await visualPdf(
              visualPages(
                await readFile(source),
                work.visualRows,
                false,
                bytes => nativeImage.createFromBuffer(bytes)
              ),
              work.title
            )
          );
        } else await copyChecked(work, source, chosen.filePath, asPdf);
        return true;
      }),
    openExternally: (projectId, workId) =>
      result(async () => {
        const work = await works.get(projectId, workId);
        const file = works.file(work);
        if (!existsSync(file)) throw new WorkError('The file is missing.');
        // Open a copy that carries the work's own name, so the window title
        // reads as counsel expects.
        const folder = path.join(works.folder(projectId, workId), 'open');
        await mkdir(folder, { recursive: true });
        for (const entry of await readdir(folder).catch(() => []))
          await rm(path.join(folder, entry), { force: true }).catch(() => {});
        const copy = path.join(folder, work.fileName);
        await copyChecked(work, file, copy);
        const failure = await shell.openPath(copy);
        if (failure)
          throw new WorkError(
            'No program on this computer opens ' + work.kind + ' files.'
          );
        return true;
      }),
    remove: (projectId, workId) =>
      result(async () => {
        await works.get(projectId, workId);
        await works.remove(projectId, workId);
        return true;
      }),
  };
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Pictures named asset:NAME in HTML become inline data, so no file is read by the page. */
async function inlineAssets(html: string, folder: string) {
  const names = new Set<string>();
  for (const match of html.matchAll(
    /asset:([\w-]{1,80}\.(?:png|jpe?g|gif|webp))/gi
  ))
    names.add(match[1]);
  let next = html;
  for (const name of names) {
    const file = path.join(folder, name);
    if (!existsSync(file)) continue;
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
    const data =
      'data:' + mime + ';base64,' + (await readFile(file)).toString('base64');
    next = next.split('asset:' + name).join(data);
  }
  return next;
}

export function registerWorkIpc(
  workspace: () => WebContents | undefined,
  service: WorkBridge
) {
  const trusted = (event: Electron.IpcMainInvokeEvent) =>
    isModelCaller(event, workspace());
  const handle = <K extends keyof WorkBridge>(name: K, channel: string) =>
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) return { ok: false, error: 'Not available here.' };
      return (service[name] as (...a: unknown[]) => unknown)(...args);
    });
  handle('create', 'ordin-work:create');
  handle('indexedDocument', 'ordin-work:indexed-document');
  handle('list', 'ordin-work:list');
  handle('get', 'ordin-work:get');
  handle('office', 'ordin-work:office');
  handle('draw', 'ordin-work:draw');
  handle('drawWork', 'ordin-work:draw-work');
  handle('frame', 'ordin-work:frame');
  handle('route', 'ordin-work:route');
  handle('locate', 'ordin-work:locate');
  handle('visual', 'ordin-work:visual');
  handle('inspect', 'ordin-work:inspect');
  handle('text', 'ordin-work:text');
  handle('deliver', 'ordin-work:deliver');
  handle('editVisual', 'ordin-work:edit-visual');
  handle('saveAs', 'ordin-work:save-as');
  handle('openExternally', 'ordin-work:open');
  handle('remove', 'ordin-work:remove');
}

export function defaultWorkService(
  userData: string,
  discovery: ExportDiscovery,
  window: () => BrowserWindow | undefined
) {
  return createWorkService({
    root: path.join(userData, 'work'),
    engineHome: path.join(userData, 'office-engine'),
    engineBinary: documentToolPath(path.join('engine', engineFileName())),
    discovery,
    transport: (input, init) => net.fetch(input as string, init),
    window,
  });
}

/** Serves a preview page for the side pane. */
export async function workPreviewResponse(
  projectId: string,
  workId: string,
  page: string
) {
  const works = store;
  const match = /^preview-([1-9]\d*)\.png$/.exec(page);
  if (!works || !match) return new Response(null, { status: 404 });
  try {
    const work = await works.get(projectId, workId);
    if (work.indexedExport) {
      const number = Number(match[1]);
      if (!Number.isSafeInteger(number) || number > work.previews)
        return new Response(null, { status: 404 });
      const filename = path.join(
        works.previewFolder(projectId, workId),
        'document.pdf'
      );
      const bytes = await runPdfJob<Uint8Array>({
        kind: 'png',
        filename,
        page: number,
        edge: 1400,
      });
      return new Response(new Uint8Array(bytes), {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
      });
    }
    const bytes = await readFile(
      work.revision && match[1] === '1'
        ? works.file(work)
        : works.previewFile(projectId, workId, Number(match[1]))
    );
    return new Response(bytes, {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
