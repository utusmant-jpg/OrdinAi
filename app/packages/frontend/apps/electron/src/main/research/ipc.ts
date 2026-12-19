import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

import { app, BrowserWindow, ipcMain, session, shell } from 'electron';

import type {
  ResearchBot,
  ResearchBridge,
  ResearchPortalSessionStatus,
  ResearchProvider,
  ResearchSource,
} from '../../shared/ordin-research';
import {
  exactUSCodeSection,
  optionalSourceSkipped,
  providerFor,
  researchProviderDefinition,
} from '../../shared/ordin-research';
import { isModelCaller } from '../models/ipc';
import { archiveOpinions, archiveSourceUrl } from './caselaw-access';
import { cornellSourceUrl } from './cornell-uscode';
import { govInfoSourceUrl } from './govinfo';
import { houseSourceUrl } from './house-uscode';
import {
  courtListenerAccess,
  inspectProviderSession,
  ProviderSessionExpiredError,
  publicSearch,
  PublicSourceBlocked,
  readDocument,
} from './public-browser';
import {
  checkedBot,
  homes,
  providerHome,
  providerLoopbackOrigin,
  providerPageStatus,
  trustedSourceUrl,
} from './sources';
import { requestedSubsection } from './statute-record';
import { publicStatuteSource } from './statute-search';
import { createWebResearch, WebResearchError } from './web';
import {
  interruptible,
  ResearchError,
  type ResearchLane,
  ResearchWorkers,
  stopped,
} from './workers';

const partition = (provider: ResearchProvider) =>
  'persist:ordin-research-' + provider;
const legacyAccount = createHash('sha256')
  .update('ordin-local-profile:westlaw')
  .digest('hex');

function https(raw: string) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.password && !u.username;
  } catch {
    return false;
  }
}

export function registerResearchIpc(parent: () => BrowserWindow | undefined) {
  let web = createWebResearch(parent);
  const windows = new Map<ResearchProvider, BrowserWindow>();
  const clearing = new Set<ResearchProvider>();
  const loadFailed = new WeakSet<BrowserWindow>();
  const workers = new ResearchWorkers();
  let webRequests = new Set<string>();
  let generation = 0;
  const legacyLogin = path.join(
    app.getPath('userData'),
    'ordin-research-vault',
    legacyAccount + '.bin'
  );
  function allowedNavigation(provider: ResearchProvider, raw: string) {
    if (https(raw)) return true;
    const loopback = providerLoopbackOrigin(provider);
    try {
      return !!loopback && new URL(raw).origin === loopback;
    } catch {
      return false;
    }
  }
  function newBrowser(
    provider: ResearchProvider,
    visible: boolean,
    publicGuest = false
  ) {
    const win = new BrowserWindow({
      parent: parent(),
      width: 1180,
      height: 800,
      title: 'Research source',
      show: visible,
      webPreferences: {
        partition: publicGuest
          ? 'ordin-public-research-guest'
          : partition(provider),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        plugins: false,
        spellcheck: false,
      },
    });
    win.removeMenu();
    const wc = win.webContents;
    if (!visible) {
      wc.setAudioMuted(true);
      const blockDownload = (
        event: Electron.Event,
        _item: Electron.DownloadItem,
        source: Electron.WebContents
      ) => {
        if (source === wc) event.preventDefault();
      };
      const store = wc.session;
      store.on('will-download', blockDownload);
      win.once('closed', () =>
        store.removeListener('will-download', blockDownload)
      );
    }
    if (publicGuest) {
      const loopback = providerLoopbackOrigin(provider);
      wc.session.webRequest.onBeforeRequest(({ url }, respond) => {
        let loopbackAllowed = false;
        try {
          loopbackAllowed = !!loopback && new URL(url).origin === loopback;
        } catch {
          loopbackAllowed = false;
        }
        const allowed =
          loopbackAllowed ||
          (https(url) &&
            [
              'https://www.courtlistener.com',
              'https://courtlistener.com',
            ].includes(new URL(url).origin));
        respond({ cancel: !allowed });
      });
    }
    wc.session.setPermissionRequestHandler((_wc, _permission, respond) =>
      respond(false)
    );
    wc.session.setPermissionCheckHandler(() => false);
    // Only the user-facing window can complete federated sign-in. A hidden
    // worker may navigate on its own registered source and nowhere else.
    const permitted = (url: string) =>
      visible
        ? allowedNavigation(provider, url)
        : ['provider-page', 'sign-in'].includes(
            providerPageStatus(url, provider)
          );
    const guard = (event: Electron.Event, url: string) => {
      if (!permitted(url)) event.preventDefault();
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.setWindowOpenHandler(({ url }) => {
      if (visible && permitted(url)) wc.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
    wc.on('page-title-updated', event => event.preventDefault());
    wc.on('did-navigate', (_event, url) => {
      if (permitted(url))
        win.setTitle('Research source  |  ' + new URL(url).origin);
    });
    wc.on('did-start-navigation', ({ isSameDocument, isMainFrame }) => {
      if (!isSameDocument && isMainFrame) loadFailed.delete(win);
    });
    wc.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
      if (mainFrame && code !== -3) loadFailed.add(win);
    });
    return win;
  }
  function providerWindow(provider: ResearchProvider, visible: boolean) {
    let win = windows.get(provider);
    if (!win || win.isDestroyed()) {
      win = newBrowser(provider, visible);
      windows.set(provider, win);
      win.once('closed', () => {
        if (windows.get(provider) === win) windows.delete(provider);
      });
    }
    return win;
  }
  function open(provider: ResearchProvider, url?: string) {
    if (clearing.has(provider))
      throw new ResearchError(
        'The browser session is clearing. Try again shortly.'
      );
    const win = providerWindow(provider, true);
    if (
      url ||
      (!win.webContents.isLoadingMainFrame() &&
        (!allowedNavigation(provider, win.webContents.getURL()) ||
          loadFailed.has(win)))
    )
      win.webContents.loadURL(url || providerHome(provider)).catch(() => {});
    win.show();
    win.focus();
    return true;
  }
  // After an expired session, only an explicit sign-in can restore that
  // source. Neither a queued request nor a later issue may open a window.
  const expired = new Set<ResearchProvider>();
  // Status polling is read-only, including on consent and billing pages.
  async function sessionStatus(
    provider: ResearchProvider
  ): Promise<ResearchPortalSessionStatus> {
    const win = windows.get(provider);
    if (!win || win.isDestroyed()) return 'not-open';
    if (win.webContents.isLoadingMainFrame()) return 'loading';
    if (loadFailed.has(win)) return 'load-failed';
    const status = providerPageStatus(win.webContents.getURL(), provider);
    if (status !== 'provider-page') return status;
    if (provider === 'courtlistener') {
      const access = await interruptible(AbortSignal.timeout(5000), () =>
        courtListenerAccess(win.webContents)
      ).catch(() => undefined);
      if (access === 'verification' || access === 'sign-in') return 'sign-in';
      return access === 'guest' || access === 'signed-in'
        ? 'provider-page'
        : 'load-failed';
    }
    return interruptible(AbortSignal.timeout(5000), () =>
      inspectProviderSession(win.webContents, provider)
    ).catch(() => 'load-failed' as const);
  }
  async function run<T>(
    lane: ResearchLane,
    id: string,
    timeout: number,
    task: (signal: AbortSignal) => Promise<T>
  ) {
    if (
      !parent() ||
      webRequests.has(id) ||
      (lane !== 'statutes' && clearing.has(lane))
    )
      throw new ResearchError('This source is unavailable. Try again shortly.');
    if (
      lane !== 'statutes' &&
      researchProviderDefinition(lane).automation !== 'browser'
    )
      throw new ResearchError(
        'This source requires manual research. Open its browser in Settings.'
      );
    return workers.run(lane, id, async cancelled => {
      if (lane !== 'statutes' && expired.has(lane))
        throw new ResearchError(optionalSourceSkipped);
      const deadline = AbortSignal.timeout(timeout);
      const signal = AbortSignal.any([cancelled, deadline]);
      try {
        return await interruptible(signal, () => task(signal));
      } catch (error) {
        if (cancelled.aborted) throw stopped();
        if (deadline.aborted)
          throw new ResearchError(
            'The source took too long. No results were verified.'
          );
        if (error instanceof PublicSourceBlocked) {
          workers.pause(lane, id);
          throw new ResearchError(
            'The source restricted access. Check access before retrying later.'
          );
        }
        if (error instanceof ResearchError || error instanceof WebResearchError)
          throw error;
        if (
          error instanceof ProviderSessionExpiredError &&
          lane === error.provider
        ) {
          expired.add(error.provider);
          workers.skipWaiting(lane, id, optionalSourceSkipped);
          throw new ResearchError(optionalSourceSkipped);
        }
        throw new ResearchError(
          'Could not complete this request. Check source access in Settings and retry.'
        );
      }
    });
  }

  async function withBrowser<T>(
    provider: ResearchProvider,
    guest: boolean,
    signal: AbortSignal,
    work: (window: BrowserWindow) => Promise<T>
  ) {
    if (guest)
      await session
        .fromPartition('ordin-public-research-guest')
        .clearStorageData();
    signal.throwIfAborted();
    const win = newBrowser(provider, false, guest);
    const destroy = () => {
      if (!win.isDestroyed()) win.destroy();
    };
    signal.addEventListener('abort', destroy, { once: true });
    try {
      return await interruptible(signal, () => work(win));
    } finally {
      signal.removeEventListener('abort', destroy);
      destroy();
    }
  }

  async function searchOnce(
    input: ResearchBot,
    query: string,
    id: string,
    allowArchiveFallback: boolean | undefined,
    deepRead = 2
  ) {
    const bot = checkedBot(input),
      provider = providerFor(bot);
    if (typeof query !== 'string' || !query.trim() || query.length > 2000)
      throw new ResearchError(
        'Enter a research question of up to 2,000 characters.'
      );
    if (
      allowArchiveFallback !== undefined &&
      typeof allowArchiveFallback !== 'boolean'
    )
      throw new ResearchError('Choose an available source.');
    const archiveFallback = allowArchiveFallback !== false;
    const section = bot.federalStatute ? exactUSCodeSection(query) : undefined;
    if (bot.federalStatute && !section)
      throw new ResearchError('Enter one exact U.S. Code title and section.');
    return run(
      section ? 'statutes' : provider,
      id,
      provider === 'westlaw' ? 180000 : 60000,
      async signal => {
        if (section) {
          const source = await publicStatuteSource(
            { ...section, subsection: requestedSubsection(query) },
            signal
          );
          signal.throwIfAborted();
          if (!source)
            throw new ResearchError(
              'No public source returned a readable section. No statutory text was verified.'
            );
          return {
            sources: [source],
            federalStatute: true as const,
            notice: source.incomplete
              ? 'Only part of the section fits this source record. Check the full section, exceptions, amendments and effective dates before relying on it.'
              : source.excerpt
                ? 'The cited source provides the displayed section text. No opinion search, current-law check, independent edition verification, or treatment check was performed.'
                : 'Lookup link only. Statutory text and source edition were not verified. No opinion search was performed.',
          };
        }
        if (
          archiveFallback &&
          provider === 'courtlistener' &&
          (!bot.courtId || bot.courtId.split(' ').includes('scotus'))
        ) {
          const archive = await archiveOpinions(
            query,
            AbortSignal.any([signal, AbortSignal.timeout(12000)])
          ).catch(() => []);
          signal.throwIfAborted();
          if (archive.length)
            return {
              sources: archive,
              notice:
                'Only the exact U.S. Reports citation was searched in the public archive. Subsequent treatment was not checked.',
            };
        }
        return withBrowser(provider, !!bot.courtId, signal, async win => {
          const sources: ResearchSource[] = [];
          try {
            sources.push(
              ...(await publicSearch(
                win.webContents,
                provider,
                query.trim(),
                bot.jurisdiction,
                signal,
                bot.courtId,
                deepRead
              ))
            );
          } catch (error) {
            signal.throwIfAborted();
            if (
              !(error instanceof PublicSourceBlocked) ||
              provider !== 'courtlistener'
            )
              throw error;
            workers.pause(provider, id);
            return {
              sources: [],
              courtListenerBlocked: true as const,
              notice:
                'The public source blocked or limited this request. No opinion results were verified. Relevant cases may still exist.',
            };
          }
          signal.throwIfAborted();
          const access =
            provider === 'courtlistener' && !bot.courtId && !sources.length
              ? await courtListenerAccess(win.webContents)
              : undefined;
          if (sources.length) return { sources };
          const notice =
            access === 'sign-in' || access === 'verification'
              ? 'The source requires sign-in or browser verification. Complete it in Settings before retrying.'
              : provider === 'courtlistener'
                ? 'No readable opinion links were returned. Try shorter search terms or an exact U.S. Reports citation. Relevant cases may still exist.'
                : 'No readable opinion links were returned. Check sign-in and jurisdiction in Settings before retrying.';
          return { sources, notice };
        });
      }
    );
  }
  async function verifyOnce(
    rawProvider: unknown,
    rawUrl: unknown,
    id: unknown,
    rawIssue: unknown
  ) {
    if (
      typeof rawProvider !== 'string' ||
      !Object.hasOwn(homes, rawProvider) ||
      typeof rawUrl !== 'string' ||
      typeof id !== 'string'
    )
      throw new ResearchError('Choose an authority returned by research.');
    const provider = rawProvider as ResearchProvider;
    const url = trustedSourceUrl(
      rawUrl,
      provider,
      providerLoopbackOrigin(provider)
    );
    if (!url)
      throw new ResearchError('Choose an authority returned by research.');
    const issue = typeof rawIssue === 'string' ? rawIssue.slice(0, 2000) : '';
    return run(
      provider,
      id,
      provider === 'westlaw' ? 120000 : 60000,
      async signal =>
        withBrowser(provider, false, signal, async win => {
          const result = await readDocument(
            win.webContents,
            provider,
            { title: '', url },
            issue,
            signal
          );
          if (!result.excerpt && !result.keyCite && !result.treatment)
            throw new ResearchError(
              'The authority did not return readable text or treatment information.'
            );
          return result;
        })
    );
  }
  async function webTask<T>(id: string, task: () => Promise<T>) {
    if (
      typeof id !== 'string' ||
      !id ||
      id.length > 128 ||
      webRequests.has(id) ||
      workers.has(id)
    )
      throw new ResearchError('Choose a unique research request.');
    const pending = webRequests;
    pending.add(id);
    try {
      return await task();
    } finally {
      pending.delete(id);
    }
  }
  const actions = {
    open: (input: ResearchBot) => open(providerFor(checkedBot(input))),
    openSource: async (raw: string) => {
      // The public archive has no account relationship with the opinion
      // database. Keep its pages out of that signed-in browser partition.
      const external =
        houseSourceUrl(raw) ??
        govInfoSourceUrl(raw) ??
        cornellSourceUrl(raw) ??
        archiveSourceUrl(raw);
      if (external) {
        await shell.openExternal(external);
        return true;
      }
      for (const provider of ['westlaw', 'courtlistener', 'lexis'] as const) {
        const url = trustedSourceUrl(
          raw,
          provider,
          providerLoopbackOrigin(provider)
        );
        if (url) return open(provider, url);
      }
      // Public research replies use the same citation viewer as subscription
      // authorities. Keep its public links on the selected-page path.
      return web.open(raw);
    },
    providerSessionStatus: async (provider: ResearchProvider) => {
      if (typeof provider !== 'string' || !Object.hasOwn(homes, provider))
        throw new ResearchError('Choose a research provider.');
      // A previously completed session may still have a hidden window.
      // Offer Open in Settings instead of telling the user to finish there.
      if (expired.has(provider) && !windows.get(provider)?.isVisible())
        return 'not-open';
      const status = await sessionStatus(provider);
      return expired.has(provider) && status === 'provider-page'
        ? 'sign-in'
        : status;
    },
    finishProviderSignIn: async (provider: ResearchProvider) => {
      if (typeof provider !== 'string' || !Object.hasOwn(homes, provider))
        throw new ResearchError('Choose a research provider.');
      // Counsel says sign-in is done: give the provider up to ten seconds to
      // settle. Leave all decisions and form submissions to the user.
      let status: ResearchPortalSessionStatus = 'loading';
      const started = generation;
      const until = Date.now() + 10_000;
      do {
        if (started !== generation) throw stopped();
        status = await sessionStatus(provider);
        if (started !== generation) throw stopped();
        if (status !== 'loading') break;
        await new Promise(resolve => setTimeout(resolve, 1000));
      } while (Date.now() < until);
      const win = windows.get(provider);
      // Signed in: send counsel back to Ordin; the window stays signed in.
      if (status === 'provider-page' && win && !win.isDestroyed()) {
        expired.delete(provider);
        win.hide();
      }
      return status;
    },
    recoverProviderSession: (provider: ResearchProvider) => {
      if (typeof provider !== 'string' || !Object.hasOwn(homes, provider))
        throw new ResearchError('Choose a research provider.');
      return open(provider, providerHome(provider));
    },
    westlawSessionStatus: async () => {
      const status = await sessionStatus('westlaw');
      if (status === 'client-id' || expired.has('westlaw')) return 'sign-in';
      return status === 'provider-page' ? 'westlaw-page' : status;
    },
    openWestlawInBrowser: async () => {
      await shell.openExternal(homes.westlaw);
      return true;
    },
    hasLegacyWestlawLogin: () =>
      existsSync(legacyLogin) || existsSync(legacyLogin + '.tmp'),
    forgetLegacyWestlawLogin: () => {
      rmSync(legacyLogin, { force: true });
      rmSync(legacyLogin + '.tmp', { force: true });
      return true;
    },
    clearSession: async (provider: ResearchProvider) => {
      if (typeof provider !== 'string' || !Object.hasOwn(homes, provider))
        throw new ResearchError('Choose a research provider.');
      if (clearing.has(provider))
        throw new ResearchError('The browser session is already clearing.');
      clearing.add(provider);
      try {
        workers.stop(provider);
        windows.get(provider)?.destroy();
        if (provider === 'courtlistener') {
          const guest = session.fromPartition('ordin-public-research-guest');
          await guest.clearStorageData();
          await guest.clearCache();
        }
        const store = session.fromPartition(partition(provider));
        await store.clearStorageData();
        await store.clearCache();
        return true;
      } finally {
        clearing.delete(provider);
      }
    },
    cancel: (id: string) => {
      return workers.cancel(id) || (webRequests.has(id) && web.cancel(id));
    },
    webSearch: (query: string, id: string, scope?: 'web' | 'docket') => {
      if (scope !== undefined && scope !== 'web' && scope !== 'docket')
        throw new ResearchError('Choose a supported search scope.');
      return webTask(id, () => web.search(query, id, scope));
    },
    webRead: (url: string, id: string) => webTask(id, () => web.read(url, id)),
    openWeb: (url: string) => web.open(url),
    verify: verifyOnce,
    search: (
      input: ResearchBot,
      query: string,
      id: string,
      allowArchiveFallback?: boolean,
      deepRead?: unknown
    ) => {
      const deep =
        typeof deepRead === 'number' && Number.isInteger(deepRead)
          ? Math.max(0, Math.min(deepRead, 10))
          : 2;
      return searchOnce(input, query, id, allowArchiveFallback, deep);
    },
  };
  function handle(
    channel: string,
    key: keyof ResearchBridge,
    settingsOnly = false
  ) {
    ipcMain.handle(
      'ordin-research:' + channel,
      async (event, ...args: unknown[]) => {
        const win = parent();
        if (!isModelCaller(event, win?.webContents))
          return {
            ok: false,
            error: 'Open the workspace to use research.',
          };
        if (
          settingsOnly &&
          !/^#\/settings(?:\?|$)/.test(
            new URL(event.senderFrame?.url || 'about:blank').hash
          )
        )
          return {
            ok: false,
            error: 'Open Settings to manage provider sessions.',
          };
        try {
          return {
            ok: true,
            value: await (actions[key] as (...args: unknown[]) => unknown)(
              ...args
            ),
          };
        } catch (error) {
          return {
            ok: false,
            error:
              error instanceof ResearchError ||
              error instanceof WebResearchError
                ? error.message
                : 'Could not complete the research request. Check source settings and retry.',
          };
        }
      }
    );
  }
  handle('search', 'search');
  handle('verify', 'verify');
  handle('cancel', 'cancel');
  handle('web-search', 'webSearch');
  handle('web-read', 'webRead');
  handle('web-open', 'openWeb');
  handle('open', 'open');
  handle('source', 'openSource');
  handle('provider-session', 'providerSessionStatus');
  handle('recover-provider', 'recoverProviderSession');
  handle('finish-sign-in', 'finishProviderSignIn');
  handle('westlaw-session', 'westlawSessionStatus');
  handle('westlaw-default-browser', 'openWestlawInBrowser');
  handle('legacy-westlaw-login', 'hasLegacyWestlawLogin', true);
  handle('forget-legacy-westlaw-login', 'forgetLegacyWestlawLogin', true);
  handle('clear', 'clearSession', true);
  return () => {
    // Called on initial navigation, reload and renderer replacement. Retire
    // only the outgoing workspace's work, retaining provider rate limits.
    generation++;
    workers.cancelAll();
    web.close();
    web = createWebResearch(parent);
    webRequests = new Set<string>();

    for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
    windows.clear();
  };
}
