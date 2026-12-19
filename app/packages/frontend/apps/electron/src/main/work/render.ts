import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { BrowserWindow, session } from 'electron';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFRawStream,
} from 'pdf-lib';

import type { RenderIssue } from '../../shared/ordin-work';

/**
 * Renders HTML that Ordin or the model wrote, on this computer only. Each
 * render opens a hidden window in its own in-memory session: no Node, no
 * preload, no network (every request other than the page itself and data:
 * URLs is refused), no permissions, and the window is destroyed afterwards.
 */
const PARTITION = 'ordin-work-render';
const RENDER_TIMEOUT_MS = 45_000;
const SETTLE_MS = 250;
let prepared = false;

function renderSession() {
  const chosen = session.fromPartition(PARTITION, { cache: false });
  if (!prepared) {
    prepared = true;
    chosen.setPermissionRequestHandler((_c, _p, respond) => respond(false));
    chosen.setPermissionCheckHandler(() => false);
    chosen.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url;
      let host = '';
      try {
        host = url.startsWith('https:') ? new URL(url).hostname : '';
      } catch {
        // Not a web address.
      }
      const allowed =
        url.startsWith('data:') ||
        url.startsWith('blob:') ||
        url === 'about:blank' ||
        (url.startsWith('file:') && allowedFiles.has(url.split(/[?#]/)[0])) ||
        // A map render may load its tiles from the one map service counsel
        // allowed, and nothing else.
        (!!host &&
          details.webContentsId !== undefined &&
          !!hostGrants.get(details.webContentsId)?.has(host));
      callback({ cancel: !allowed });
    });
  }
  return chosen;
}
const allowedFiles = new Set<string>();
const hostGrants = new Map<number, Set<string>>();
type OpenOptions = { allowHosts?: string[]; waitReady?: boolean };

/** Measures the laid-out page and reports what a reader would see as wrong. */
const LAYOUT_CHECK = `(() => {
  const issues = [];
  const add = (kind, detail) => { if (issues.length < 40) issues.push({ kind, detail }); };
  const W = document.documentElement.clientWidth, H = document.documentElement.clientHeight;
  const label = el => {
    const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
    return (el.id ? '#' + el.id + ' ' : '') + (text ? '"' + text.slice(0, 60) + '"' : '<' + el.tagName.toLowerCase() + '>');
  };
  // Measure computed colours on solid backgrounds only. Images and translucent
  // overlays require visual review and cannot be graded as white backgrounds.
  const luminance = color => {
    if (!color || !color.startsWith('rgb(')) return undefined;
    const parts = color.slice(4,-1).split(',').map(n => Number(n)/255);
    if (parts.length !== 3 || !parts.every(Number.isFinite)) return undefined;
    const [r,g,b] = parts.map(c => c <= .04045 ? c / 12.92 : ((c+.055)/1.055)**2.4);
    return r*.2126 + g*.7152 + b*.0722;
  };
  const all = [...document.body.querySelectorAll('*')].filter(el => {
    const s = getComputedStyle(el);
    // Spreadsheet snapshots include a 1px accessible sheet title. It is
    // intentionally clipped and never printed as a cell.
    return s.display !== 'none' && s.visibility !== 'hidden' &&
      !(el.matches('caption.sr-only') && s.position === 'absolute' && el.clientWidth <= 1);
  });
  for (const el of all) {
    const s = getComputedStyle(el);
    if (['SCRIPT','STYLE','svg','SVG'].includes(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const hasText = [...el.childNodes].some(n => n.nodeType === 3 && /[^\\s\\u200b-\\u200d\\ufeff]/.test(n.textContent));
    if (hasText && el.closest('main.ov') && !el.closest('svg, #map')) {
      const size = parseFloat(s.fontSize);
      if (size < 11) add('small-text', label(el) + ' is smaller than 11 pixels. Enlarge it before printing.');
      for (let box = el; box; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (style.backgroundImage !== 'none') break;
        if (style.backgroundColor === 'rgba(0, 0, 0, 0)') continue;
        const bg = luminance(style.backgroundColor), fg = luminance(s.color);
        if (bg !== undefined && fg !== undefined) {
          const ratio = (Math.max(bg,fg) + .05) / (Math.min(bg,fg) + .05);
          if (ratio < (size >= 24 || (size >= 18.67 && parseFloat(s.fontWeight) >= 700) ? 3 : 4.5))
            add('low-contrast', label(el) + ' needs more contrast against its background.');
        }
        break;
      }
    }
    if (hasText && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) && el.clientWidth > 0 &&
        (s.overflow === 'hidden' || s.overflowX === 'hidden' || s.overflowY === 'hidden' || s.textOverflow === 'ellipsis'))
      add('text-cut-off', label(el) + ' does not fit its box');
    const spill = hasText && !el.closest('.slide, svg') && el.clientWidth > 0 && r.left + el.scrollWidth > W + 2;
    if (spill)
      add('outside-canvas', label(el) + ' runs past the edge of the ' + (window.__ordinFixed ? 'picture' : 'page'));
    else if (hasText && !el.closest('.slide') && (window.__ordinFixed ? (r.right > W + 2 || r.bottom > H + 2 || r.left < -2 || r.top < -2) : (r.right > W + 2 || r.left < -2)))
      add('outside-canvas', label(el) + ' runs past the edge of the ' + (window.__ordinFixed ? 'picture' : 'page'));
    else if (hasText && !el.closest('.slide')) {
      // Cut off by a box that hides what does not fit.
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        const o = getComputedStyle(box);
        if (o.overflow === 'visible' && o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const b = box.getBoundingClientRect();
        if (r.right > b.right + 2 || r.bottom > b.bottom + 2) add('text-cut-off', label(el) + ' is cut off by its box');
        break;
      }
    }
    if (el.tagName === 'IMG' && (!el.complete || el.naturalWidth === 0))
      add('missing-picture', 'a picture did not load: ' + (el.getAttribute('src') || '').slice(0, 60));
  }
  const texts = all.filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1)).slice(0, 400);
  // Compare the actual glyph boxes of each line: an inline run that wraps
  // onto a second line has a large outer box that is not real overlap.
  const range = document.createRange();
  const glyphs = texts.map(el => {
    const boxes = [];
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) boxes.push(r);
    }
    return boxes;
  });
  let overlaps = 0;
  for (let i = 0; i < texts.length && overlaps < 8; i++)
    for (let j = i + 1; j < texts.length && overlaps < 8; j++) {
      if (texts[i].contains(texts[j]) || texts[j].contains(texts[i])) continue;
      const hit = glyphs[i].some(a => glyphs[j].some(b => {
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return x > 3 && y > 0.5 * Math.min(a.height, b.height);
      }));
      if (hit) {
        overlaps++;
        add('overlapping-text', label(texts[i]) + ' overlaps ' + label(texts[j]));
      }
    }
  document.querySelectorAll('.slide').forEach((slide, n) => {
    const box = slide.getBoundingClientRect();
    slide.querySelectorAll('.shape').forEach(shape => {
      const text = (shape.innerText || '').trim().replace(/\\s+/g, ' ');
      if (!text) return;
      const inner = shape.querySelector('.shape-text') || shape;
      const r = inner.getBoundingClientRect();
      const quote = '"' + text.slice(0, 60) + '"';
      if (inner.scrollHeight > shape.clientHeight + 6)
        add('text-cut-off', 'slide ' + (n + 1) + ': ' + quote + ' is taller than its box; shorten it, make the box taller or the type smaller');
      if (r.bottom > box.bottom + 2 || r.right > box.right + 2)
        add('outside-slide', 'slide ' + (n + 1) + ': ' + quote + ' runs past the edge of the slide');
    });
  });
  for (const e of window.__ordinErrors || []) add('script-error', String(e).slice(0, 200));
  return issues;
})()`;

const ERROR_HOOK = `<script>window.__ordinErrors=[];addEventListener('error',e=>window.__ordinErrors.push(e.message||'error'));</script>`;

function withHead(html: string, extra: string) {
  if (/<head[^>]*>/i.test(html))
    return html.replace(/<head([^>]*)>/i, '<head$1>' + extra);
  if (/<html[^>]*>/i.test(html))
    return html.replace(/<html([^>]*)>/i, '<html$1><head>' + extra + '</head>');
  return (
    '<!doctype html><html><head>' +
    extra +
    '</head><body>' +
    html +
    '</body></html>'
  );
}

/** Removes references to files on the internet; they could never load. */
export function offlineHtml(html: string) {
  return html
    .replace(/<link\b[^>]*href=["']https?:[^"']*["'][^>]*>/gi, '')
    .replace(/<script\b[^>]*src=["']https?:[^"']*["'][^>]*>\s*<\/script>/gi, '')
    .replace(/@import\s+url\(["']?https?:[^)]*\)\s*;?/gi, '');
}

type Opened = { window: BrowserWindow; file: string; folder: string };

async function open(
  html: string,
  width: number,
  height: number,
  scale: number,
  options: OpenOptions = {}
): Promise<Opened> {
  const folder = await mkdtemp(path.join(tmpdir(), 'ordin-render-'));
  const file = path.join(folder, randomUUID() + '.html');
  await writeFile(
    file,
    offlineHtml(withHead(html, '<meta charset="utf-8">' + ERROR_HOOK))
  );
  const url = pathToFileURL(file).href;
  allowedFiles.add(url);
  const window = new BrowserWindow({
    show: false,
    width: Math.round(width * scale),
    height: Math.round(height * scale),
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    frame: false,
    webPreferences: {
      session: renderSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
      webSecurity: true,
      spellcheck: false,
      images: true,
      // Offscreen rendering paints without a screen, so pictures of hidden
      // pages are reliable on every system.
      offscreen: true,
      backgroundThrottling: false,
      zoomFactor: scale,
    },
  });
  window.webContents.setFrameRate(30);
  if (options.allowHosts?.length)
    hostGrants.set(window.webContents.id, new Set(options.allowHosts));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_c, _p, respond) =>
    respond(false)
  );
  const loaded = window.loadURL(url);
  const timer = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error('The drawing took too long to render.')),
      RENDER_TIMEOUT_MS
    )
  );
  try {
    await Promise.race([loaded, timer]);
    window.webContents.setZoomFactor(scale);
    await window.webContents.executeJavaScript(
      `Promise.race([Promise.all([document.fonts ? document.fonts.ready : 0, ...[...document.images].map(i => {
        i.loading = 'eager';
        return i.decode().catch(() => undefined);
      })]), new Promise(r => setTimeout(r, 4000))]).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`,
      true
    );
    // A page that draws asynchronously (a map loading its tiles) sets
    // window.__ordinReady = false at first and true once it is drawn.
    if (options.waitReady) {
      const started = Date.now();
      while (
        !(await window.webContents.executeJavaScript(
          'window.__ordinReady !== false',
          true
        )) &&
        Date.now() - started < 40_000
      )
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
  } catch (error) {
    close({ window, file, folder });
    throw error;
  }
  return { window, file, folder };
}

/**
 * A picture of the page as it is now. Offscreen pages keep their last frame,
 * so wait for one painted after the last change before taking it.
 */
async function freshCapture(window: BrowserWindow, rect: Electron.Rectangle) {
  const contents = window.webContents;
  for (let attempt = 0; attempt < 3; attempt++) {
    const painted = new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 1500);
      contents.once('paint', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    contents.invalidate();
    await painted;
    const image = await contents.capturePage(rect);
    if (!image.isEmpty()) return image;
  }
  throw new Error('The page could not be pictured.');
}

function close(opened: Opened) {
  allowedFiles.delete(pathToFileURL(opened.file).href);
  if (!opened.window.isDestroyed())
    hostGrants.delete(opened.window.webContents.id);
  if (!opened.window.isDestroyed()) opened.window.destroy();
  rm(opened.folder, { recursive: true, force: true, maxRetries: 3 }).catch(() =>
    console.warn('Temporary render files could not be removed.')
  );
}

/** A drawing at a fixed size: PNG at twice the size, and layout issues. */
export async function renderDrawing(
  html: string,
  width: number,
  height: number
) {
  const opened = await open(
    withHead(
      html,
      `<script>window.__ordinFixed=true</script><style>html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}</style>`
    ),
    width,
    height,
    2
  );
  try {
    const issues = (await opened.window.webContents.executeJavaScript(
      LAYOUT_CHECK,
      true
    )) as RenderIssue[];
    // The window is twice the drawing's size and zoomed to match, so the
    // whole drawing is twice as many pixels on each side.
    const image = await freshCapture(opened.window, {
      x: 0,
      y: 0,
      width: width * 2,
      height: height * 2,
    });
    return { png: image.toPNG(), size: image.getSize(), issues };
  } finally {
    close(opened);
  }
}

/**
 * A picture from the visual kit: a fixed width, and either a fixed height or
 * the height its content takes. PNG at twice the size, and layout issues.
 */
export async function renderVisual(
  html: string,
  options: {
    width: number;
    height?: number;
    allowHosts?: string[];
    waitReady?: boolean;
  }
) {
  const width = options.width;
  const fixed = options.height;
  const opened = await open(
    withHead(
      html,
      `<script>window.__ordinFixed=${fixed ? 'true' : 'false'}</script><style>html,body{margin:0;width:${width}px;overflow:hidden;${fixed ? `height:${fixed}px` : ''}}::-webkit-scrollbar{display:none}</style>`
    ),
    width,
    fixed ?? 1400,
    2,
    { allowHosts: options.allowHosts, waitReady: options.waitReady }
  );
  try {
    const contents = opened.window.webContents;
    let height = fixed;
    if (!height) {
      height = Math.min(
        6000,
        Math.max(
          200,
          Math.ceil(
            (await contents.executeJavaScript(
              'document.body.scrollHeight',
              true
            )) as number
          )
        )
      );
      opened.window.setContentSize(width * 2, height * 2);
      await contents.executeJavaScript(
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
        true
      );
    }
    const issues = (await contents.executeJavaScript(
      LAYOUT_CHECK,
      true
    )) as RenderIssue[];
    const clipped = await contents.executeJavaScript(
      'Math.ceil(document.body.scrollHeight) > ' + (height + 2),
      true
    );
    if (clipped)
      issues.unshift({
        kind: 'outside-canvas',
        detail:
          'The content extends below the picture. Split it into smaller exhibits.',
      });
    // A page that could not draw (a map whose tiles did not load) says so.
    const failed = (await contents.executeJavaScript(
      'window.__ordinFailed === true',
      true
    )) as boolean;
    const image = await freshCapture(opened.window, {
      x: 0,
      y: 0,
      width: width * 2,
      height: height * 2,
    });
    const rows = (await contents.executeJavaScript(
      `[...document.querySelectorAll('main.ov .tb tbody tr,main.ov .ov-row,main.ov .ov-sources > div:not(.ov-label)')]
        .map(el => Math.round(el.getBoundingClientRect().top * 2))`,
      true
    )) as number[];
    return { png: image.toPNG(), width, height, issues, failed, rows };
  } finally {
    close(opened);
  }
}

/** Text flows over as many letter pages as required. Use the same
 * network-isolated renderer as the other Ordin document exports. */
export async function printRecordingReport(html: string) {
  const opened = await open(html, 816, 1056, 1);
  try {
    return await opened.window.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;padding:0 0.63in;font:9px sans-serif;color:#515763;display:flex;justify-content:space-between"><span>ORDIN &nbsp; / &nbsp; Recording tools</span><span><span class="pageNumber"></span> &nbsp; / &nbsp; <span class="totalPages"></span></span></div>',
      margins: { top: 0.58, bottom: 0.7, left: 0.64, right: 0.64 },
    });
  } finally {
    close(opened);
  }
}

// Flow text over as many pages as needed. Preview the actual printed pages,
// not a screenshot of the first screenful of a long transcript.
export async function printIndexedDocument(html: string) {
  const opened = await open(html, 816, 1056, 1);
  try {
    return await opened.window.webContents.printToPDF({
      preferCSSPageSize: true,
      printBackground: true,
      margins: { marginType: 'none' },
    });
  } finally {
    close(opened);
  }
}

/** HTML laid out as pages: a PDF, a picture of each page and layout issues. */
export async function renderPages(
  html: string,
  page: { width: number; height: number }
) {
  const opened = await open(
    withHead(
      html,
      `<style>@page{size:${page.width}px ${page.height}px;margin:0}html,body{margin:0}</style>`
    ),
    page.width,
    page.height,
    1
  );
  try {
    const issues = (await opened.window.webContents.executeJavaScript(
      LAYOUT_CHECK,
      true
    )) as RenderIssue[];
    const pdf = await opened.window.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      margins: { marginType: 'none' },
    });
    const first = await freshCapture(opened.window, {
      x: 0,
      y: 0,
      width: page.width,
      height: page.height,
    });
    return { pdf, previews: [first.toPNG()], issues };
  } finally {
    close(opened);
  }
}

const PREVIEW_CSS = `<style>
  .sidebar,.sidebar-toggle,.toggle-zone,.thumb,.thumbs,.page-counter,.file-title,.slide-label,.slide-notes{display:none!important}
  html,body{background:#fff!important}
  .main{margin:0!important;padding:0!important;scroll-behavior:auto!important;gap:0!important}
  *{scroll-behavior:auto!important;transition:none!important;animation:none!important}
  .slide{box-shadow:none!important;border-radius:0!important}
  *{scrollbar-width:none!important}
  ::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}
</style>`;

type PageBox = {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
};

/**
 * Pictures of a Word document's pages, laid out by Chromium at the page's
 * width and broken between lines (never through one), each with the
 * document's margins. They match the printed PDF closely; the PDF is the
 * exact one.
 */
/**
 * Removes empty pages from the end of a PDF: pages that draw no text and no
 * picture. A page with any content is always kept.
 */
export async function dropEmptyPages(pdf: Buffer) {
  try {
    const document = await PDFDocument.load(pdf);
    const drawsSomething = (index: number) => {
      const contents = document.getPage(index).node.Contents();
      if (!contents) return false;
      const streams =
        contents instanceof PDFArray
          ? contents.asArray().map(item => document.context.lookup(item))
          : [contents];
      return streams.some(stream => {
        if (!(stream instanceof PDFRawStream)) return true;
        const text = Buffer.from(decodePDFRawStream(stream).decode()).toString(
          'latin1'
        );
        return /\b(?:Tj|TJ|Do|BI)\b|'|"/.test(text);
      });
    };
    let count = document.getPageCount();
    const before = count;
    while (count > 1 && !drawsSomething(count - 1)) {
      document.removePage(count - 1);
      count--;
    }
    return count === before ? pdf : Buffer.from(await document.save());
  } catch {
    return pdf;
  }
}

async function pagePictures(html: string, box: PageBox | null) {
  const page = {
    width: box?.width || 816,
    height: box?.height || 1056,
    top: box?.top || 96,
    right: box?.right || 96,
    bottom: box?.bottom || 96,
    left: box?.left || 96,
  };
  const inner = page.width - page.left - page.right;
  const tall = page.height - page.top - page.bottom;
  const opened = await open(
    withHead(html, PREVIEW_CSS),
    page.width,
    page.height,
    2
  );
  const contents = opened.window.webContents;
  try {
    await contents.insertCSS(
      `html,body{margin:0!important;padding:0!important;background:#fff!important}
       .page-wrapper{width:auto!important;height:auto!important;margin:0!important;transform:none!important}
       .page{padding:0!important;margin:0!important;box-shadow:none!important;border-radius:0!important;min-height:0!important;width:auto!important;transform:none!important}`
    );
    const breaks = (await contents.executeJavaScript(
      `(() => {
        const content = document.createElement('div');
        content.style.cssText = 'width:${inner}px;position:relative';
        while (document.body.firstChild) content.appendChild(document.body.firstChild);
        document.body.appendChild(content);
        const top = content.getBoundingClientRect().top;
        const ends = [];
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent.trim()) continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) if (r.height) ends.push(r.bottom - top);
        }
        for (const el of content.querySelectorAll('img,svg,tr,hr,canvas'))
          ends.push(el.getBoundingClientRect().bottom - top);
        ends.sort((a, b) => a - b);
        // Pages end at the last thing drawn; empty space after it is not a page.
        const total = ends.length ? ends.at(-1) : content.scrollHeight;
        const pages = [];
        for (let start = 0; start < total - 1 && pages.length < 200; ) {
          const limit = start + ${tall};
          let end = limit;
          for (const e of ends) if (e > start + 1 && e <= limit) end = e;
          if (limit >= total) end = total;
          pages.push([start, Math.ceil(end)]);
          start = Math.ceil(end);
        }
        const frame = document.createElement('div');
        frame.style.cssText = 'width:${page.width}px;height:${page.height}px;box-sizing:border-box;padding:${page.top}px ${page.right}px ${page.bottom}px ${page.left}px;background:#fff;overflow:hidden';
        const view = document.createElement('div');
        view.style.cssText = 'overflow:hidden;width:${inner}px';
        document.body.appendChild(frame);
        frame.appendChild(view);
        view.appendChild(content);
        window.__ordinView = view;
        window.__ordinContent = content;
        return pages;
      })()`,
      true
    )) as [number, number][];
    const pictures: Buffer[] = [];
    for (const [start, end] of breaks) {
      await contents.executeJavaScript(
        `window.__ordinView.style.height = '${end - start}px'; window.__ordinContent.style.transform = 'translateY(${-start}px)'; new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
        true
      );
      pictures.push(
        (
          await freshCapture(opened.window, {
            x: 0,
            y: 0,
            width: page.width * 2,
            height: page.height * 2,
          })
        ).toPNG()
      );
    }
    return pictures;
  } finally {
    close(opened);
  }
}

/**
 * Pictures of each slide (pptx) or table (xlsx) of an office file from the
 * engine's HTML snapshot, plus layout issues. For a Word document the pages
 * come from a PDF printed with the document's own page size and margins;
 * the caller turns its pages into pictures.
 */
export async function renderOfficePreview(
  html: string,
  kind: 'docx' | 'pptx' | 'xlsx'
) {
  const width = kind === 'pptx' ? 1280 : kind === 'docx' ? 900 : 1400;
  const opened = await open(withHead(html, PREVIEW_CSS), width, 1000, 1);
  const contents = opened.window.webContents;
  try {
    const issues = (await contents.executeJavaScript(
      LAYOUT_CHECK,
      true
    )) as RenderIssue[];
    if (kind === 'docx') {
      const page = (await contents.executeJavaScript(
        `(() => {
          const el = document.querySelector('.page');
          if (!el) return null;
          const s = getComputedStyle(el);
          const px = v => parseFloat(v) || 0;
          return { width: el.offsetWidth, height: px(s.minHeight), top: px(s.paddingTop), right: px(s.paddingRight), bottom: px(s.paddingBottom), left: px(s.paddingLeft) };
        })()`,
        true
      )) as {
        width: number;
        height: number;
        top: number;
        right: number;
        bottom: number;
        left: number;
      } | null;
      // 96 CSS pixels to the inch. Letter when the snapshot gives no size.
      const inch = (px: number, fallback: number) =>
        px > 0 ? px / 96 : fallback;
      const size = {
        width: inch(page?.width ?? 0, 8.5),
        height: inch(page?.height ?? 0, 11),
      };
      const margins = {
        top: inch(page?.top ?? 0, 1),
        bottom: inch(page?.bottom ?? 0, 1),
        left: inch(page?.left ?? 0, 1),
        right: inch(page?.right ?? 0, 1),
      };
      await contents.insertCSS(
        `body{padding:0!important;background:#fff!important}
         .page-wrapper{width:auto!important;height:auto!important;margin:0!important;transform:none!important}
         .page{padding:0!important;margin:0!important;box-shadow:none!important;border-radius:0!important;min-height:0!important;width:auto!important;transform:none!important}
         *{font-variant-ligatures:none!important;font-feature-settings:"liga" 0,"clig" 0,"dlig" 0!important}`
      );
      const printed = await contents.printToPDF({
        printBackground: true,
        pageSize: size,
        margins: { marginType: 'custom', ...margins },
      });
      const previews = await pagePictures(html, page);
      // The snapshot's own layout can leave an empty last page.
      const pdf = await dropEmptyPages(printed);
      return { previews, pdf, issues, paged: true };
    }
    const container = kind === 'pptx' ? '.slide-container' : 'table';
    const target = kind === 'pptx' ? '.slide' : 'table';
    const count = (await contents.executeJavaScript(
      `document.querySelectorAll(${JSON.stringify(container)}).length`,
      true
    )) as number;
    const previews: Buffer[] = [];
    // One slide or table at a time, with the others hidden, so it sits at the
    // top of the page without scrolling.
    for (let index = 0; index < Math.min(count, 300); index++) {
      const rect = (await contents.executeJavaScript(
        `(() => {
          const all = [...document.querySelectorAll(${JSON.stringify(container)})];
          all.forEach((el, j) => { el.style.display = j === ${index} ? '' : 'none'; });
          const shown = all[${index}];
          // Changing display on a table is insufficient when the sheet's
          // parent tab remains hidden.
          const active = shown.closest('.sheet-content');
          if (active) document.querySelectorAll('.sheet-content').forEach(el => el.classList.toggle('active', el === active));
          const el = shown.matches(${JSON.stringify(target)}) ? shown : shown.querySelector(${JSON.stringify(target)}) || shown;
          const r = el.getBoundingClientRect();
          return { x: Math.max(0, Math.floor(r.left)), y: Math.max(0, Math.floor(r.top)), width: Math.ceil(r.width), height: Math.ceil(r.height) };
        })()`,
        true
      )) as Electron.Rectangle;
      if (rect.width < 20 || rect.height < 20) continue;
      const height = Math.min(rect.height, 4000);
      opened.window.setContentSize(
        Math.max(width, rect.x + rect.width),
        Math.max(1000, rect.y + height)
      );
      await contents.executeJavaScript(
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
        true
      );
      previews.push(
        (await freshCapture(opened.window, { ...rect, height })).toPNG()
      );
    }
    if (!previews.length) {
      await contents.executeJavaScript(
        `document.querySelectorAll(${JSON.stringify(container)}).forEach(el => { el.style.display = ''; })`,
        true
      );
      const whole = Math.min(
        4000,
        (await contents.executeJavaScript(
          'document.documentElement.scrollHeight',
          true
        )) as number
      );
      opened.window.setContentSize(width, whole);
      previews.push(
        (
          await freshCapture(opened.window, {
            x: 0,
            y: 0,
            width,
            height: whole,
          })
        ).toPNG()
      );
    }
    if (kind === 'xlsx') {
      // Undo the per-sheet capture state. Otherwise only the last table
      // survives in Save as PDF, despite previews for multiple sheets.
      await contents.executeJavaScript(
        `document.querySelectorAll('table').forEach(table => table.style.removeProperty('display'))`,
        true
      );
      await contents.insertCSS(
        '@media print { html, body, .sheet-slider { display:block!important; height:auto!important; overflow:visible!important } .sheet-content + .sheet-content { break-before:page } }'
      );
    }
    const pdf = await contents.printToPDF({
      printBackground: true,
      landscape: true,
    });
    return { previews, pdf, issues, paged: false };
  } finally {
    close(opened);
  }
}
