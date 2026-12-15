import './profile';

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  screen,
  session,
  shell,
} from 'electron';

import type { PresentationWindowState } from '../shared/ordin-presentation';
import { registerCompanionActivityIpc } from './companion/activity-ipc';
import { registerCompanionIpc } from './companion/ipc';
import { registerCompanionPresenceIpc } from './companion/presence-ipc';
import { OrdinCompanionService } from './companion/service';
import { registerCompanionShutdown } from './companion/shutdown';
import { registerDiscoveryIpc } from './discovery/ipc';
import { attachEditMenu } from './edit-menu';
import { originalResponse } from './evidence/processing-ipc';
import { quickResponse } from './evidence/quick-protocol';
import { createOrdinModelService, registerModelIpc } from './models/ipc';
import { registerOrdinUpdates } from './ordin-update-ipc';
import {
  clearPresentationGrant,
  presentationGrant,
  presentationGrantMatches,
  setPresentationGrant,
} from './presentation-grant';
import { isAllowedExternalUrl } from './security/open-external';
import { provideDictionaries } from './spellcheck';
import {
  defaultWorkService,
  registerWorkIpc,
  workPreviewResponse,
} from './work/ipc';
import { registerWorkspaceIpc } from './workspace-ipc';

const scheme = 'ordin-shell';
const home = `${scheme}://workspace/index.html`;
const assets = path.join(__dirname, 'renderer');
let workspace: BrowserWindow | undefined;
let presentation: BrowserWindow | undefined;
let cancelWorkspaceRequests: (() => void) | undefined;

app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      corsEnabled: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const presentationPartition = 'ordin-presentation';
function presentationPreferences() {
  return {
    preload: path.join(__dirname, 'presentation-preload.js'),
    partition: presentationPartition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  };
}
function presentationUrl(
  projectId: string,
  fileId: string,
  locator?: string,
  lease?: string,
  kind?: 'pdf' | 'audio' | 'video',
  pdfPages?: number
) {
  const query = new URLSearchParams({ projectId, id: fileId });
  if (locator) query.set('locator', locator);
  if (lease) query.set('lease', lease);
  if (kind) query.set('presentationKind', kind);
  if (pdfPages !== undefined) query.set('pdfPages', String(pdfPages));
  return home + '#/presentation?' + query.toString();
}
function blankPresentation() {
  clearPresentationGrant();
  if (presentation && !presentation.isDestroyed())
    presentation.loadURL(home + '#/presentation').catch(() => {});
}
function closePresentation() {
  clearPresentationGrant();
  if (presentation && !presentation.isDestroyed()) presentation.close();
  presentation = undefined;
}
function presentationWindowState(): PresentationWindowState {
  if (!presentation || presentation.isDestroyed()) return { state: 'closed' };
  const grant = presentationGrant();
  if (!grant) return { state: 'blank' };
  return {
    state: 'open',
    projectId: grant.projectId,
    fileId: grant.fileId,
    ...(grant.locator ? { locator: grant.locator } : {}),
    ...(grant.kind ? { kind: grant.kind } : {}),
  };
}
function showPresentation(
  projectId: string,
  fileId: string,
  locator?: string,
  lease?: string,
  kind?: 'pdf' | 'audio' | 'video',
  pdfPages?: number
) {
  if (!presentation || presentation.isDestroyed()) {
    presentation = new BrowserWindow({
      title: 'Ordin presentation',
      width: 1100,
      height: 760,
      minWidth: 420,
      minHeight: 320,
      autoHideMenuBar: true,
      show: false,
      backgroundColor: '#000000',
      webPreferences: presentationPreferences(),
    });
    presentation.webContents.on('will-navigate', event =>
      event.preventDefault()
    );
    presentation.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    presentation.once('closed', () => {
      clearPresentationGrant();
      presentation = undefined;
    });
    presentation.once('ready-to-show', () => presentation?.show());
  }
  presentation
    .loadURL(presentationUrl(projectId, fileId, locator, lease, kind, pdfPages))
    .catch(error =>
      console.error('Could not load the presentation exhibit', error)
    );
  presentation.focus();
}
function validPresentationPart(value: unknown, max = 128) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !value.includes('\\') &&
    !value.includes('/') &&
    !value.includes('\0')
  );
}
function registerPresentationIpc() {
  ipcMain.handle('ordin-presentation:open', (event, value) => {
    if (!workspace || event.sender !== workspace.webContents)
      return {
        ok: false,
        error: 'Presentation can only be opened by counsel.',
      };
    const request = (value || {}) as Record<string, unknown>;
    if (
      !validPresentationPart(request.projectId) ||
      !validPresentationPart(request.fileId) ||
      (request.locator !== undefined &&
        !validPresentationPart(request.locator, 240)) ||
      (request.lease !== undefined &&
        !validPresentationPart(request.lease, 64)) ||
      (request.kind !== undefined &&
        !['pdf', 'audio', 'video'].includes(String(request.kind))) ||
      (request.pdfPages !== undefined &&
        (!Number.isSafeInteger(request.pdfPages) ||
          Number(request.pdfPages) < 1 ||
          Number(request.pdfPages) > 100000))
    )
      return { ok: false, error: 'Choose a valid exhibit to present.' };
    const grant = {
      projectId: request.projectId as string,
      fileId: request.fileId as string,
      locator:
        typeof request.locator === 'string' ? request.locator : undefined,
      lease: typeof request.lease === 'string' ? request.lease : undefined,
      kind: request.kind as 'pdf' | 'audio' | 'video' | undefined,
    };
    setPresentationGrant(grant);
    showPresentation(
      grant.projectId,
      grant.fileId,
      grant.locator,
      grant.lease,
      request.kind as 'pdf' | 'audio' | 'video' | undefined,
      typeof request.pdfPages === 'number' ? request.pdfPages : undefined
    );
    return { ok: true };
  });
  ipcMain.handle('ordin-presentation:blank', (event, value) => {
    if (!workspace || event.sender !== workspace.webContents)
      return {
        ok: false,
        error: 'Presentation can only be changed by counsel.',
      };
    const match = (value || undefined) as Record<string, unknown> | undefined;
    if (match) {
      if (
        !validPresentationPart(match.projectId) ||
        !validPresentationPart(match.fileId) ||
        (match.locator !== undefined &&
          !validPresentationPart(match.locator, 240))
      )
        return { ok: false, error: 'Choose a valid exhibit to blank.' };
      if (
        !presentationGrantMatches(presentationGrant(), {
          projectId: match.projectId as string,
          fileId: match.fileId as string,
          locator:
            typeof match.locator === 'string' ? match.locator : undefined,
        })
      )
        return { ok: true };
    }
    blankPresentation();
    return { ok: true };
  });
  ipcMain.handle('ordin-presentation:close', event => {
    if (!workspace || event.sender !== workspace.webContents)
      return {
        ok: false,
        error: 'Presentation can only be closed by counsel.',
      };
    closePresentation();
    return { ok: true };
  });
}

// Ordin draws its own frame. Windows and Linux draw only the caption buttons,
// over the top-right corner, in the frame's colors.
const titleBarHeight = 40;
function frameColors(theme: 'light' | 'dark') {
  return {
    color: theme === 'dark' ? '#121212' : '#232323',
    symbolColor: '#f2f4f5',
  };
}

function registerWindowChromeIpc() {
  ipcMain.handle('ordin-workspace:chrome', (event, theme: unknown) => {
    const win = workspace;
    if (!win || win.isDestroyed() || event.sender !== win.webContents)
      return { ok: false, error: 'Only the Ordin workspace sets its frame.' };
    if (theme !== 'light' && theme !== 'dark')
      return { ok: false, error: 'Unknown appearance.' };
    const colors = frameColors(theme);
    win.setBackgroundColor(colors.color);
    if (process.platform !== 'darwin')
      win.setTitleBarOverlay({ ...colors, height: titleBarHeight });
    return { ok: true, value: true };
  });
}

function showWorkspace() {
  if (workspace && !workspace.isDestroyed()) {
    if (workspace.isMinimized()) workspace.restore();
    workspace.show();
    workspace.focus();
    return;
  }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    title: 'Ordin',
    width: Math.min(1360, width),
    height: Math.min(900, height),
    minWidth: 420,
    minHeight: 420,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: frameColors(
      nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    ).color,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      ...frameColors(nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      height: titleBarHeight,
    },
    webPreferences: {
      preload: path.join(__dirname, 'model-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  workspace = win;
  const cancelRequests = () => cancelWorkspaceRequests?.();
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) cancelRequests();
  });
  win.webContents.on('render-process-gone', cancelRequests);
  win.webContents.once('destroyed', cancelRequests);
  win.webContents.on('will-navigate', event => event.preventDefault());
  attachEditMenu(win.webContents);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell
        .openExternal(url)
        .catch(error => console.error('Could not open external link', error));
    }
    return { action: 'deny' };
  });
  win.once('closed', () => {
    workspace = undefined;
    closePresentation();
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(home).catch(error => {
    console.error('Could not load the Ordin workspace', error);
    win.close();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) showWorkspace();
  });
  app.on('activate', () => {
    if (app.isReady()) showWorkspace();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('session-created', created => provideDictionaries(created));
  app
    .whenReady()
    .then(async () => {
      provideDictionaries(session.defaultSession);
      // Older Ordin releases registered this deep link. Release only our handler.
      if (app.isDefaultProtocolClient('ordin'))
        app.removeAsDefaultProtocolClient('ordin');
      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, respond) => respond(false)
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      const discoveryStore = registerDiscoveryIpc(
        () => workspace?.webContents,
        () => presentation?.webContents
      );
      const modelService = createOrdinModelService(app.getPath('userData'));
      const companionService = new OrdinCompanionService({
        userDataDirectory: app.getPath('userData'),
        appVersion: app.getVersion(),
        workspaceWindow: () => workspace?.webContents,
        discovery: discoveryStore,
        modelSettings: modelService.getSettings,
        presentation: presentationWindowState,
      });
      try {
        await companionService.initialize();
      } catch (error) {
        console.error('Could not initialize the Ordin companion server', error);
      }
      registerCompanionShutdown(app, () => companionService.close());
      registerPresentationIpc();
      registerWindowChromeIpc();
      registerCompanionIpc(companionService, () => workspace?.webContents);
      registerCompanionActivityIpc(
        companionService,
        () => workspace?.webContents
      );
      registerCompanionPresenceIpc(
        companionService,
        () => workspace?.webContents
      );
      registerWorkspaceIpc(() => workspace?.webContents);
      registerOrdinUpdates(() => workspace?.webContents);
      const cancelModels = registerModelIpc(
        () => workspace?.webContents,
        modelService
      );
      registerWorkIpc(
        () => workspace?.webContents,
        defaultWorkService(
          app.getPath('userData'),
          discoveryStore,
          () => workspace ?? undefined
        )
      );
      cancelWorkspaceRequests = () => {
        cancelModels();
      };
      const ordinProtocol = (request: Request) => {
        const url = new URL(request.url);
        if (url.host !== 'workspace' || request.method !== 'GET')
          return new Response(null, { status: 404 });
        const work = /^\/work\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url.pathname);
        if (work)
          return workPreviewResponse(
            decodeURIComponent(work[1]),
            decodeURIComponent(work[2]),
            work[3]
          );
        const original = /^\/original\/([^/]+)\/([^/]+)$/.exec(url.pathname);
        if (original)
          return originalResponse(
            request,
            decodeURIComponent(original[1]),
            original[2]
          );
        let parts: string[];
        try {
          parts = url.pathname.slice(1).split('/').map(decodeURIComponent);
        } catch {
          return new Response(null, { status: 400 });
        }
        // Only static files inside this build's renderer directory can be served.
        if (
          !parts.every(
            part => /^[\w.,@ -]+$/.test(part) && part !== '.' && part !== '..'
          )
        ) {
          return new Response(null, { status: 404 });
        }
        return net.fetch(pathToFileURL(path.join(assets, ...parts)).href);
      };
      // Quick chat originals belong to counsel's workspace only. The
      // separate presentation partition never registers this handler.
      protocol.handle(scheme, request => {
        const url = new URL(request.url);
        const attachment = /^\/quick\/([a-f0-9-]+)$/.exec(url.pathname);
        if (url.host === 'workspace' && attachment)
          return quickResponse(request, attachment[1]);
        return ordinProtocol(request);
      });
      const presentationSession = session.fromPartition(presentationPartition);
      presentationSession.setPermissionRequestHandler(
        (_contents, _permission, respond) => respond(false)
      );
      presentationSession.setPermissionCheckHandler(() => false);
      presentationSession.protocol.handle(scheme, ordinProtocol);
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          // macOS reserves the first menu for the application, including
          // Command-Q. Send normal Quit through our existing save/close path.
          ...(process.platform === 'darwin'
            ? [{ role: 'appMenu' as const }]
            : []),
          { role: 'fileMenu', submenu: [{ role: 'close' }] },
          { role: 'editMenu' },
          {
            role: 'viewMenu',
            submenu: [
              { role: 'reload' },
              { role: 'resetZoom' },
              { role: 'zoomIn' },
              { role: 'zoomOut' },
              { role: 'togglefullscreen' },
            ],
          },
        ])
      );
      showWorkspace();
    })
    .catch(error => {
      console.error('Could not initialize the Ordin workspace', error);
      app.quit();
    });
}
