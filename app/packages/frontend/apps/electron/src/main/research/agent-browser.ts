import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

import { BrowserWindow, dialog, ipcMain, session } from 'electron';

import type {
  BrowserReading,
  BrowserRequest,
  BrowserScope,
} from '../../shared/ordin-agent-browser';
import { isModelCaller } from '../models/ipc';
import {
  inspectAgentPage,
  type PageControl,
  type PageSnapshot,
} from './agent-page';
import { publicWebUrl } from './web-policy';

export function browserPartition(scope: BrowserScope) {
  if (
    !scope ||
    typeof scope.agentId !== 'string' ||
    !scope.agentId.trim() ||
    scope.agentId.length > 128 ||
    (scope.projectId !== undefined &&
      (typeof scope.projectId !== 'string' ||
        !scope.projectId.trim() ||
        scope.projectId.length > 128))
  )
    throw new Error();
  return (
    'persist:ordin-agent-' +
    createHash('sha256')
      .update(JSON.stringify([scope.projectId ?? null, scope.agentId]))
      .digest('hex')
  );
}

// Allow sign-in redirects in the human-operated window. For agent readings,
// reject authentication URLs and remove query strings containing private state.
export function browserUrl(raw: string, manual = false) {
  try {
    const url = new URL(raw);
    if (
      raw.length > 4096 ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !publicWebUrl(url.origin, '') ||
      /[\p{Cc}\\]/u.test(raw)
    )
      return;
    if (manual) return url;
    const safe = publicWebUrl(raw, '');
    if (
      !safe ||
      /(?:^|\/)(?:oauth|auth|authcallback|login|signin|sign-in|signout|logout|password|security|secrets|session|callback|token|billing|apikeys|api-keys|checkout|payment|verify)(?:[/?._-]|$)/i.test(
        decodeURIComponent(safe.pathname)
      ) ||
      /(^|[?&])(?:code|state|credential|key|ticket|samlresponse|authorization)=/i.test(
        safe.search
      )
    )
      return;
    return safe;
  } catch {
    return;
  }
}

class BrowserProblem extends Error {}
type Task = { id: string; origin: string; page?: PageSnapshot; busy: boolean };
type Room = { win: BrowserWindow; task?: Task };

async function confirm(
  win: BrowserWindow,
  message: string,
  detail: string,
  accept: string
) {
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Cancel', accept],
    cancelId: 0,
    defaultId: 0,
    title: 'Ordin · Agent browser',
    message,
    detail,
    noLink: true,
  });
  if (result.response !== 1)
    throw new BrowserProblem('Browser task cancelled.');
}

function createRoom(key: string, parent: BrowserWindow) {
  const ses = session.fromPartition(key);
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({
    parent,
    title: 'Ordin · Agent browser',
    width: 1150,
    height: 820,
    webPreferences: {
      partition: key,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
    },
  });
  const room: Room = { win };
  win.removeMenu();
  const wc = win.webContents;
  const allowed = (url: string) => {
    const parsed = browserUrl(url, !room.task);
    return !!parsed && (!room.task || room.task.origin === parsed.origin);
  };
  wc.on('will-navigate', e => {
    if (!allowed(e.url)) e.preventDefault();
  });
  wc.on('will-redirect', e => {
    if (e.isMainFrame && !allowed(e.url)) e.preventDefault();
  });
  wc.on('page-title-updated', e => e.preventDefault());
  wc.on('did-navigate', (_e, url) => {
    win.setTitle('Ordin · Agent browser  |  ' + new URL(url).origin);
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const noDownload = (e: Electron.Event) => e.preventDefault();
  ses.on('will-download', noDownload);
  win.once('closed', () => {
    room.task = undefined;
    ses.off('will-download', noDownload);
  });
  return room;
}

function checkRoom(room: Room, task: Task) {
  if (
    room.win.isDestroyed() ||
    room.task !== task ||
    browserUrl(room.win.webContents.getURL())?.origin !== task.origin
  )
    throw new BrowserProblem(
      'The active page changed. Start the task again on the intended site.'
    );
}

async function settle(room: Room, task: Task) {
  const limit = Date.now() + 18000;
  while (
    !room.win.isDestroyed() &&
    room.task === task &&
    room.win.webContents.isLoadingMainFrame()
  ) {
    if (Date.now() > limit)
      throw new BrowserProblem('The page took too long to load.');
    await wait(130);
  }
  checkRoom(room, task);
}

// Run only bundled functions in a separate JavaScript world. No model code.
async function snapshot(
  room: Room,
  task: Task,
  action?: PageControl,
  query?: string
) {
  checkRoom(room, task);
  const raw = (await room.win.webContents.executeJavaScriptInIsolatedWorld(
    1001,
    [
      {
        code:
          '(' +
          inspectAgentPage.toString() +
          ')(...' +
          JSON.stringify([
            action ?? null,
            query ?? null,
            task.origin,
            action ? task.page?.url : undefined,
          ]) +
          ')',
      },
    ]
  )) as PageSnapshot | null;
  if (!raw)
    throw new BrowserProblem(
      'Finish signing in or check that the selected control is still available.'
    );
  return raw;
}

async function read(room: Room, task: Task): Promise<BrowserReading> {
  await settle(room, task);
  const page = await snapshot(room, task);
  checkRoom(room, task);
  const url = browserUrl(page.url);
  if (!url || url.origin !== task.origin)
    throw new BrowserProblem('This page cannot be shared with an agent.');
  task.page = page;
  const controls = page.controls
    .filter(
      c => !c.destination || browserUrl(c.destination)?.origin === task.origin
    )
    .map(({ id, kind, label }) => ({ id, kind, label }));
  return {
    controls,
    title: page.title || url.hostname,
    url: url.origin + url.pathname,
    text: page.text,
  };
}

async function act(
  room: Room,
  task: Task,
  cmd: Extract<BrowserRequest, { type: 'act' }>
) {
  const control = task.page?.controls.find(c => c.id === cmd.control);
  const query = cmd.query;
  if (
    !control ||
    (control.kind === 'search'
      ? typeof query !== 'string' ||
        !query.trim() ||
        query.length > 300 ||
        /[\p{Cc}\p{Cf}]/u.test(query)
      : query !== undefined)
  )
    throw new BrowserProblem('The agent did not select a valid control.');
  checkRoom(room, task);
  const target = control.destination && browserUrl(control.destination);
  if (control.kind === 'link' && (!target || target.origin !== task.origin))
    throw new BrowserProblem('Open the new website manually.');
  const wc = room.win.webContents;
  // A signed-in site can charge for a search, submit a form, or perform a
  // state change even on a GET. Only ordinary opinion/document paths may
  // be followed without a separate decision.
  const safeLink =
    target &&
    !target.search &&
    /(?:^|\.)(?:supremecourt\.gov|law\.cornell\.edu|courtlistener\.com)$/.test(
      target.hostname
    ) &&
    /^\/(?:opinion|opinions|cases|uscode\/text|docket\/docketfiles)\/[a-zA-Z0-9_./-]+$/i.test(
      target.pathname
    ) &&
    !/delete|remove|buy|subscribe|save|share|submit|send|pay|filed?|purchase|cancel|confirm/i.test(
      target.pathname
    );
  if (!safeLink)
    await confirm(
      room.win,
      'Allow this action on ' + task.origin + '?',
      [
        control.kind === 'search'
          ? 'Search for ' + query
          : 'Select “' + control.label + '”',
        target ? target.pathname + target.search : '',
        'Check the page before continuing. The site may save changes or apply charges.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      'Allow once'
    );
  checkRoom(room, task);
  if (wc.getURL() !== task.page?.url)
    throw new BrowserProblem(
      'The page changed before the action was approved.'
    );
  if (target) {
    await wc.loadURL(target.href);
  } else {
    await snapshot(room, task, control, query);
    await wait(600);
  }
  return read(room, task);
}

export function registerAgentBrowser(parent: () => BrowserWindow | undefined) {
  const rooms = new Map<string, Room>();
  const clearing = new Set<string>();
  const lastSites = new Map<string, string>();
  async function run(
    owner: BrowserWindow,
    scope: BrowserScope,
    cmd: BrowserRequest
  ) {
    const key = browserPartition(scope);
    let room = rooms.get(key);
    if (clearing.has(key))
      throw new BrowserProblem('Browser data is being cleared.');
    if (cmd.type === 'end') {
      if (room?.task && room.task.id === cmd.id) {
        room.task = undefined;
        room.win.webContents.stop();
      }
      return null;
    }
    if (cmd.type === 'clear') {
      clearing.add(key);
      try {
        await confirm(
          owner,
          'Clear this agent’s browser for this project?',
          'You will be signed out of websites in this browser. Saved replies and other browsers will stay intact.',
          'Clear browser'
        );
        room?.win.destroy();
        lastSites.delete(key);
        const ses = session.fromPartition(key);
        await ses.clearData();
        await ses.clearCache();
        return null;
      } finally {
        clearing.delete(key);
      }
    }
    if (cmd.type === 'act') {
      const task = room?.task;
      if (!room || !task || cmd.id !== task.id || task.busy)
        throw new BrowserProblem('Start a new browser task.');
      task.busy = true;
      try {
        return await act(room, task, cmd);
      } finally {
        task.busy = false;
      }
    }
    if (cmd.type !== 'open' && cmd.type !== 'begin') throw new Error();
    const site =
      cmd.url === undefined
        ? undefined
        : browserUrl(cmd.url, cmd.type === 'open');
    if (cmd.url !== undefined && !site)
      throw new BrowserProblem('Enter a public HTTPS website.');
    if (!room) {
      const url = site?.href ?? lastSites.get(key);
      if (!url)
        throw new BrowserProblem(
          'Open a website in this agent’s Browser first.'
        );
      room = createRoom(key, owner);
      rooms.set(key, room);
      room.win.once('closed', () => rooms.delete(key));
      room.win.webContents.on('did-navigate', (_event, url) => {
        const current = browserUrl(url);
        if (current) lastSites.set(key, current.origin);
      });
    }
    if (room.task && (cmd.type !== 'open' || site))
      throw new BrowserProblem(
        'Finish or stop the current browser task first.'
      );
    room.win.show();
    room.win.focus();
    const currentURL = room.win.webContents.getURL();
    const next =
      site?.href ??
      (!currentURL || currentURL === 'about:blank'
        ? lastSites.get(key)
        : undefined);
    if (cmd.type === 'open') {
      if (next) await room.win.webContents.loadURL(next);
      return null;
    }
    if (!cmd.id || typeof cmd.id !== 'string' || typeof cmd.model !== 'string')
      throw new Error();
    const origin = browserUrl(next ?? currentURL)?.origin;
    if (!origin)
      throw new BrowserProblem(
        'Complete sign-in in the agent window before asking about this page.'
      );
    const task: Task = { id: cmd.id, origin, busy: true };
    room.task = task;
    try {
      if (!next) await settle(room, task);
      await confirm(
        room.win,
        'Let this agent read ' + origin + ' for this task?',
        (next ? 'Open ' + next + '?\n\n' : '') +
          'Visible text, including signed-in content, will be sent to ' +
          cmd.model.slice(0, 160) +
          ' and excerpts may be saved in this chat. The agent may follow document links on this site. You can cancel before other actions.',
        'Allow this task'
      );
      if (room.task !== task || room.win.isDestroyed())
        throw new BrowserProblem('Browser task cancelled.');
      if (next) await room.win.webContents.loadURL(next);
      return await read(room, task);
    } catch (err) {
      if (room.task === task) room.task = undefined;
      throw err;
    } finally {
      task.busy = false;
    }
  }
  ipcMain.handle(
    'ordin-agent-browser',
    async (event, scope: BrowserScope, cmd: BrowserRequest) => {
      const owner = parent();
      if (!owner || !isModelCaller(event, owner.webContents))
        return { ok: false, error: 'Open the workspace to use the browser.' };
      try {
        return { ok: true, value: await run(owner, scope, cmd) };
      } catch (e) {
        return {
          ok: false,
          error:
            e instanceof BrowserProblem
              ? e.message
              : 'Unable to complete the browser action. Check the site in the agent window.',
        };
      }
    }
  );
  return () => {
    for (const room of rooms.values()) room.win.destroy();
    rooms.clear();
    lastSites.clear();
  };
}
