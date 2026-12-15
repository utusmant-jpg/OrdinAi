import {
  AllDocsIcon,
  ArrowLeftSmallIcon,
  CloseIcon,
  ExpandCloseIcon,
  ExpandWideIcon,
  ImageIcon,
  MicrophoneIcon,
  PageIcon,
  PlayIcon,
  QuoteIcon,
  RightSidebarIcon,
  SidebarIcon,
  SplitViewIcon,
} from '@blocksuite/icons/rc';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { QuickViewer } from './assistant/quick-viewer';
import { WorkViewer } from './assistant/work-viewer';
import { CaseOverview } from './case-overview';
import {
  type DocumentDockActions,
  DocumentDockContext,
  type DocumentQuote,
} from './document-dock';
import { fileKind } from './file-kind';
import { type Layout, PaneDivider } from './pane-layout';
import {
  DocumentInspector,
  type PaneAction,
} from './sections/document-inspector';
import { appendHearingExhibits } from './sections/hearing-selection';
import { fileVersionLabels, mergeFiles } from './sections/library-files';
import { viewerKind } from './sections/original-viewer';
import { plainLocator } from './sections/source-label';
import type {
  Attachment,
  EvidenceMark,
  LibraryFile,
  Thread,
  WorkProductRef,
  WorkspaceState,
} from './workspace-state';

/** The dock tab that holds the case overview; file ids are UUIDs. */
const overviewTab = 'case-overview';
const quickPrefix = 'quick:';
const workTabPrefix = 'work:';
type DocumentTab = {
  id: string;
  /** A work product Ordin made, shown page by page. */
  work?: WorkProductRef;
  quick?: {
    thread: string;
    file: string;
    at?: number;
    playback?: 'play' | 'pause';
    until?: number;
  };
  locator?: string;
  quote?: DocumentQuote;
  returnTo?: HTMLElement;
  revision: number;
};
/** A small picture that tells a document, a recording and a photo apart. */
function TabGlyph({ name }: { name: string }) {
  const kind = fileKind(name);
  return kind === 'Video' ? (
    <PlayIcon aria-hidden="true" />
  ) : kind === 'Audio' ? (
    <MicrophoneIcon aria-hidden="true" />
  ) : kind === 'Image' ? (
    <ImageIcon aria-hidden="true" />
  ) : (
    <PageIcon aria-hidden="true" />
  );
}
type Props = {
  routeKey: string;
  dockRef: Ref<DocumentDockActions>;
  children: ReactNode;
  projectId?: string;
  /** The matter's name, which tells the case overview who is who. */
  matterName?: string;
  conversationId?: string;
  quickThread?: Thread;
  resumeFileId?: string;
  resumeLocator?: string;
  evidenceMarks?: EvidenceMark[];
  files: LibraryFile[];
  layout: Layout;
  change: (patch: Partial<Layout>, save?: boolean) => void;
  update: (fn: (s: WorkspaceState) => WorkspaceState) => void;
  /**
   * Finds or starts the chat about this one file and returns its ID; the
   * chat is shown under the file in the side pane.
   */
  onChatAboutFile?: (file: LibraryFile) => string | undefined;
  renderSourceChat?: (threadId: string) => ReactNode;
};
export function CaseWorkbench({
  dockRef,
  routeKey,
  children,
  projectId,
  matterName,
  conversationId,
  quickThread,
  resumeFileId,
  resumeLocator,
  evidenceMarks,
  files,
  layout,
  change,
  update,
  onChatAboutFile,
  renderSourceChat,
}: Props) {
  const [tabs, setTabs] = useState<DocumentTab[]>([]);
  // Open file chats, by tab.
  const [fileChats, setFileChats] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string>();
  const [comparison, setComparison] = useState<{
    primary: string;
    other: string;
    temporary?: boolean;
  }>();
  const comparePicker = useRef<HTMLSelectElement>(null);
  const compareTrigger = useRef<HTMLButtonElement | null>(null);
  function stopComparing() {
    setComparison(undefined);
    compareTrigger.current?.focus({ preventScroll: true });
  }
  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(window.innerWidth);
  const main = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState(false);
  const pendingFocus = useRef<'source' | HTMLElement | null>(null);
  const reader = useRef<HTMLElement>(null);
  const quickClock = useRef<(() => number | undefined) | null>(null);
  const tabStrip = useRef<HTMLDivElement>(null);
  const tab = tabs.find(t => t.id === active);
  const quickFiles = useMemo(() => {
    const files = new Map<string, Attachment>();
    if (!projectId && quickThread && quickThread.id === conversationId) {
      for (const f of quickThread.attachments)
        if (f.original) files.set(f.id, f);
      for (const message of quickThread.messages) {
        for (const f of message.attachments) if (f.original) files.set(f.id, f);
      }
    }
    return files;
  }, [projectId, quickThread, conversationId]);
  const quick =
    tab?.quick?.thread === conversationId && tab?.quick
      ? quickFiles.get(tab.quick.file)
      : undefined;
  // Close on removal or navigation, including when another thread has
  // inherited the same attachment through an explicit branch.
  useLayoutEffect(() => {
    const kept = tabs.filter(
      t =>
        !t.quick ||
        (t.quick.thread === conversationId && quickFiles.has(t.quick.file))
    );
    if (kept.length !== tabs.length) setTabs(kept);
    if (active?.startsWith(quickPrefix) && !kept.some(t => t.id === active))
      setActive(kept.at(-1)?.id);
  }, [active, conversationId, tabs, quickFiles]);
  const originals = useMemo(
    () =>
      new Map(files.filter(f => f.projectId === projectId).map(f => [f.id, f])),
    [files, projectId]
  );
  const file = active ? originals.get(active) : undefined;
  const candidates = useMemo(() => {
    const comparable = (f: LibraryFile) =>
      !!f.sourceStatus && !['audio', 'video'].includes(viewerKind(f));
    if (!file || !comparable(file)) return [];
    return [...originals.values()].filter(
      f => f.id !== file.id && comparable(f)
    );
  }, [originals, file]);
  const comparing =
    !!active && comparison?.primary === active && candidates.length > 0;
  const compared = comparing
    ? candidates.find(f => f.id === comparison?.other)
    : undefined;
  useLayoutEffect(() => {
    if (comparison && !comparing) setComparison(undefined);
    else if (comparing && !comparison?.other) comparePicker.current?.focus();
  }, [comparing, comparison]);
  const overviewActive = active === overviewTab && !!projectId;
  const workActive = !!tab?.work && !!projectId;
  const showing = !!quick || !!file || overviewActive || workActive;
  const versions = useMemo(
    () => fileVersionLabels([...originals.values()]),
    [originals]
  );
  const overlay = available < 780;
  const visible = showing && (!overlay || !hidden);
  const previousOverlay = useRef(overlay);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const read = () => setAvailable(el.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const openDocument = useCallback(
    (
      f: LibraryFile,
      locator?: string,
      quote?: DocumentQuote,
      returnTo?: HTMLElement
    ) => {
      if (f.projectId !== projectId || !originals.has(f.id)) return;
      const prior = tabs.find(t => t.id === f.id);
      const rememberedLocator =
        resumeFileId === f.id ? resumeLocator : undefined;
      const effectiveLocator = locator ?? prior?.locator ?? rememberedLocator;
      const from = returnTo ?? document.activeElement;
      const scrollHost =
        from instanceof HTMLElement
          ? from.closest<HTMLElement>('.ordin-assistant-scroll')
          : null;
      const trigger =
        from instanceof HTMLElement && main.current?.contains(from)
          ? from
          : undefined;
      pendingFocus.current = 'source';
      setHidden(false);
      setTabs(previous => {
        const existing = previous.find(t => t.id === f.id);
        // Reopening a file without a new citation should keep the live reader.
        const next =
          existing && !locator && !quote
            ? { ...existing, returnTo: trigger ?? existing.returnTo }
            : {
                id: f.id,
                locator: effectiveLocator,
                quote,
                returnTo: trigger ?? existing?.returnTo,
                revision: (existing?.revision ?? 0) + 1,
              };
        return existing
          ? previous.map(t => (t === existing ? next : t))
          : [...previous, next];
      });
      setActive(f.id);
      update(state => ({
        ...state,
        projects: state.projects.map(project => {
          if (project.id !== projectId) return project;
          const prior =
            project.lastExhibit?.fileId === f.id
              ? project.lastExhibit
              : undefined;
          const keptLocator = effectiveLocator ?? prior?.locator;
          const keptThread = conversationId ?? prior?.threadId;
          const keptScroll = scrollHost?.scrollTop ?? prior?.scrollTop;
          return {
            ...project,
            lastExhibit: {
              fileId: f.id,
              ...(keptLocator ? { locator: keptLocator } : {}),
              ...(keptThread ? { threadId: keptThread } : {}),
              ...(keptScroll !== undefined ? { scrollTop: keptScroll } : {}),
              updatedAt: Date.now(),
            },
          };
        }),
      }));
    },
    [
      projectId,
      conversationId,
      originals,
      resumeFileId,
      resumeLocator,
      tabs,
      update,
    ]
  );
  const recordViewedLocator = useCallback(
    (fileId: string, locator: string) => {
      if (!projectId) return;
      update(state => ({
        ...state,
        projects: state.projects.map(project => {
          if (project.id !== projectId) return project;
          const prior =
            project.lastExhibit?.fileId === fileId
              ? project.lastExhibit
              : undefined;
          const threadId = conversationId ?? prior?.threadId;
          return {
            ...project,
            lastExhibit: {
              fileId,
              locator,
              ...(threadId ? { threadId } : {}),
              ...(prior?.scrollTop !== undefined
                ? { scrollTop: prior.scrollTop }
                : {}),
              updatedAt: Date.now(),
            },
          };
        }),
      }));
    },
    [projectId, conversationId, update]
  );
  const openOverview = useCallback(
    (returnTo?: HTMLElement) => {
      if (!projectId) return;
      const from = returnTo ?? document.activeElement;
      const trigger =
        from instanceof HTMLElement && main.current?.contains(from)
          ? from
          : undefined;
      pendingFocus.current = 'source';
      setHidden(false);
      setTabs(previous => {
        const existing = previous.find(t => t.id === overviewTab);
        const next = {
          id: overviewTab,
          returnTo: trigger ?? existing?.returnTo,
          revision: (existing?.revision ?? 0) + 1,
        };
        return existing
          ? previous.map(t => (t === existing ? next : t))
          : [next, ...previous];
      });
      setActive(overviewTab);
    },
    [projectId]
  );
  const openWork = useCallback(
    (work: WorkProductRef, returnTo?: HTMLElement) => {
      if (!projectId) return;
      const from = returnTo ?? document.activeElement;
      const trigger =
        from instanceof HTMLElement && main.current?.contains(from)
          ? from
          : undefined;
      const id = workTabPrefix + work.id;
      pendingFocus.current = 'source';
      setHidden(false);
      setTabs(previous => {
        const existing = previous.find(t => t.id === id);
        const next = {
          id,
          work,
          returnTo: trigger ?? existing?.returnTo,
          revision: (existing?.revision ?? 0) + 1,
        };
        return existing
          ? previous.map(t => (t === existing ? next : t))
          : [next, ...previous];
      });
      setActive(id);
    },
    [projectId]
  );
  // Let the case overview check this matter for new passages when it opens,
  // and know the matter's name so roles are read relative to this case.
  useEffect(() => {
    if (projectId)
      void window.ordinCaseBrain
        ?.status(projectId, matterName)
        .catch(() => undefined);
  }, [projectId, matterName]);
  const openQuick = useCallback(
    (
      file: Attachment,
      at?: number,
      playback?: 'play' | 'pause',
      until?: number
    ) => {
      if (!conversationId || !quickFiles.has(file.id)) return;
      const id = quickPrefix + file.id;
      const from = document.activeElement;
      const trigger =
        from instanceof HTMLElement && main.current?.contains(from)
          ? from
          : undefined;
      pendingFocus.current = 'source';
      setHidden(false);
      setTabs(previous => {
        const existing = previous.find(t => t.id === id);
        const next: DocumentTab = {
          id,
          quick: { thread: conversationId, file: file.id, at, playback, until },
          returnTo: trigger ?? existing?.returnTo,
          revision: (existing?.revision ?? 0) + 1,
        };
        return existing
          ? previous.map(t => (t === existing ? next : t))
          : [...previous, next];
      });
      setActive(id);
    },
    [conversationId, quickFiles]
  );
  const closeQuick = useCallback(
    (id?: string) => {
      setTabs(previous =>
        previous.filter(
          t => !t.quick || (id !== undefined && t.quick.file !== id)
        )
      );
      setActive(previous =>
        previous?.startsWith(quickPrefix) &&
        (!id || previous === quickPrefix + id)
          ? tabs.find(t => t.quick && id && t.quick.file !== id)?.id
          : previous
      );
    },
    [tabs]
  );
  const actions = useMemo(
    (): DocumentDockActions => ({
      openDocument,
      openQuick: quickThread ? openQuick : undefined,
      closeQuick: quickThread ? closeQuick : undefined,
      activeQuickId: quick?.id,
      activeQuickTime: () => quickClock.current?.(),
      openOverview,
      openWork,
      addHearingExhibits: (matter, exhibits) => {
        if (projectId === matter)
          update(state => appendHearingExhibits(state, matter, exhibits));
      },
    }),
    [
      openDocument,
      openOverview,
      openWork,
      projectId,
      update,
      quickThread,
      openQuick,
      closeQuick,
      quick,
    ]
  );
  useImperativeHandle(dockRef, () => actions, [actions]);
  const focusInWorkspace = useCallback((target: HTMLElement) => {
    const element = target.isConnected ? target : main.current;
    element?.focus({ preventScroll: true });
    if (element !== main.current)
      element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);
  const goBack = (closing: boolean) => {
    if (!tab) return;
    const nextFocus = tab.returnTo?.isConnected ? tab.returnTo : main.current;
    if (overlay || closing) pendingFocus.current = nextFocus;
    else if (nextFocus) focusInWorkspace(nextFocus);
    if (overlay) setHidden(true);
  };
  const close = (all = false, id = active) => {
    const closing = tabs.find(t => t.id === id);
    if (!tab || !closing) return;
    if (all || id === comparison?.other || id === comparison?.primary)
      setComparison(undefined);
    const remaining = all ? [] : tabs.filter(t => t !== closing);
    if (all || closing === tab) {
      goBack(true);
      setActive(
        remaining[Math.min(tabs.indexOf(closing), remaining.length - 1)]?.id
      );
    }
    setTabs(remaining);
  };
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const enteringOverlay = overlay && !previousOverlay.current;
    previousOverlay.current = overlay;
    const selected = tabStrip.current?.querySelector<HTMLButtonElement>(
      '[aria-selected="true"]'
    );
    if (visible)
      selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (target === 'source' || (enteringOverlay && !target)) {
      if (visible)
        (
          reader.current?.querySelector<HTMLElement>(
            '.os-reader-body:not([hidden]):not([data-compared]) .os-quote summary'
          ) ?? selected
        )?.focus({ preventScroll: true });
    } else if (target) {
      focusInWorkspace(target);
    }
  }, [focusInWorkspace, overlay, tab, visible]);
  const previousRoute = useRef(routeKey);
  useLayoutEffect(() => {
    if (previousRoute.current !== routeKey && overlay) setHidden(true);
    previousRoute.current = routeKey;
  }, [routeKey, overlay]);
  useEffect(() => {
    reader.current
      ?.querySelectorAll<HTMLMediaElement>('video, audio')
      .forEach(media => {
        if (media.closest('[hidden]') && !media.paused) media.pause();
      });
  }, [active, visible]);
  const limit = Math.max(300, available - 360);
  const width = Math.min(layout.viewerWidth, limit);
  // Wide view gives a bodycam or long exhibit all the room the window has
  // while keeping the chat or review column beside it.
  const wide = layout.viewerWidth >= limit && limit > 300;
  // In a small window the pane already has all the room there is, so there
  // is no second width to offer.
  const narrowWidth = useRef(510);
  // Opened from a citation: the way back sits with the cited text.
  const fromCitation = !!tab?.quote?.excerpt && !!tab.returnTo?.isConnected;
  // What the pane adds to the open file's More menu.
  const paneActions: PaneAction[] = [
    ...(file && candidates.length && !comparing
      ? [
          {
            id: 'compare',
            label: 'Compare with another file',
            hint: 'Show a second file from this case beside this one',
            icon: <SplitViewIcon />,
            onSelect: (trigger: HTMLButtonElement | null) => {
              compareTrigger.current = trigger;
              setComparison({ primary: file.id, other: '' });
            },
          },
        ]
      : []),
    ...(!overlay
      ? [
          {
            id: 'side',
            label:
              'Move viewer to the ' +
              (layout.viewerLeft ? 'right' : 'left') +
              ' side',
            hint: 'Show open files on the other side of the window',
            icon: layout.viewerLeft ? <RightSidebarIcon /> : <SidebarIcon />,
            onSelect: () => change({ viewerLeft: !layout.viewerLeft }),
          },
        ]
      : []),
  ];
  const openTab = (
    id: string,
    name: string,
    label: string,
    glyph: ReactNode,
    version?: string
  ) => (
    <div
      key={id}
      className="os-tab"
      data-selected={id === active || undefined}
      role="presentation"
    >
      <button
        type="button"
        id={'os-source-tab-' + id}
        title={label}
        role="tab"
        aria-label={label === name ? undefined : label}
        tabIndex={id === active ? 0 : -1}
        aria-selected={id === active}
        aria-controls={'os-source-panel-' + id}
        onClick={() => setActive(id)}
      >
        {glyph}
        {version && <span className="os-tab-version">{version}</span>}
        <span className="os-tab-name">{name}</span>
      </button>
      <button
        type="button"
        className="os-tab-close"
        tabIndex={-1}
        aria-label={'Close ' + label}
        title={'Close ' + name}
        onClick={() => close(false, id)}
      >
        <CloseIcon aria-hidden="true" />
      </button>
    </div>
  );
  return (
    <DocumentDockContext.Provider value={actions}>
      <div
        ref={host}
        className="os-workbench"
        data-reader={visible || undefined}
        data-overlay={overlay || undefined}
        data-reader-minimized={(showing && !visible) || undefined}
        data-reader-left={layout.viewerLeft || undefined}
      >
        <main
          ref={main}
          className="os-main"
          id="main-content"
          tabIndex={-1}
          inert={overlay && visible ? true : undefined}
        >
          {children}
        </main>
        {showing && !visible && (
          <button
            type="button"
            className="os-reopen-reader"
            aria-label="Show document viewer"
            onClick={() => {
              pendingFocus.current = 'source';
              setHidden(false);
            }}
          >
            <PageIcon aria-hidden="true" />
            <span className="os-reopen-text">
              <strong>Show document viewer</strong>
              <small>
                {tabs.length === 1
                  ? (file?.name ??
                      quick?.name ??
                      tab?.work?.title ??
                      'Case overview') + ' is still open'
                  : tabs.length + ' files are still open'}
              </small>
            </span>
          </button>
        )}
        {showing && tab && (
          <aside
            ref={reader}
            id="os-original-reader"
            className="os-reader"
            hidden={!visible}
            aria-label="Document viewer"
            onKeyDown={e => {
              if (e.key === 'Escape' && !e.defaultPrevented) {
                e.stopPropagation();
                if (comparing) stopComparing();
                else close();
              } else if (
                (e.ctrlKey || e.metaKey) &&
                !e.altKey &&
                e.key.toLowerCase() === 'f' &&
                !e.defaultPrevented
              ) {
                // The initial focus can be a tab or citation summary outside the inspector.
                const panel =
                  (e.target as HTMLElement).closest('.os-reader-body') ??
                  e.currentTarget.querySelector(
                    '.os-reader-body:not([hidden]):not([data-compared])'
                  );
                const trigger = panel?.querySelector<HTMLButtonElement>(
                  '[data-document-find]'
                );
                if (!trigger) return;
                e.preventDefault();
                e.stopPropagation();
                const input =
                  panel?.querySelector<HTMLInputElement>('.odi-find input');
                if (input) {
                  input.focus();
                  input.select();
                } else trigger.click();
              }
            }}
            style={{ width: overlay ? '100%' : width }}
          >
            <div className="os-reader-chrome">
              {overlay && (
                <button
                  type="button"
                  className="o-btn os-back"
                  data-size="sm"
                  title="Go back without closing this file"
                  onClick={() => goBack(false)}
                >
                  <ArrowLeftSmallIcon aria-hidden="true" />
                  {fromCitation ? 'Back to citation' : 'Back'}
                </button>
              )}
              {/* With a keyboard, return to where the file was opened from
                  without closing it; with a mouse the page is still in view. */}
              {!overlay && !fromCitation && tab.returnTo?.isConnected && (
                <button
                  type="button"
                  className="o-btn os-back os-back-keys"
                  data-size="sm"
                  onClick={() => goBack(false)}
                >
                  <ArrowLeftSmallIcon aria-hidden="true" />
                  Back to where you were
                </button>
              )}
              {/* Shown once more than one file is open, above the tabs. */}
              <span className="os-open-count" aria-hidden="true">
                {tabs.length} files open
              </span>
              <div
                className="os-open-files"
                ref={tabStrip}
                role="tablist"
                aria-label="Open documents"
                onKeyDown={event => {
                  const ids = tabs
                    .filter(
                      t =>
                        !!t.quick ||
                        originals.has(t.id) ||
                        (!!t.work && !!projectId) ||
                        (t.id === overviewTab && !!projectId)
                    )
                    .map(t => t.id);
                  const index = ids.indexOf(active ?? '');
                  if (
                    event.key === 'Delete' &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.altKey &&
                    index !== -1
                  ) {
                    event.preventDefault();
                    close();
                    if (ids.length > 1) {
                      pendingFocus.current = 'source';
                      setHidden(false);
                    }
                    return;
                  }
                  const next =
                    event.key === 'ArrowRight'
                      ? (index + 1) % ids.length
                      : event.key === 'ArrowLeft'
                        ? (index + ids.length - 1) % ids.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? ids.length - 1
                            : -1;
                  if (
                    next < 0 ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey
                  )
                    return;
                  event.preventDefault();
                  setActive(ids[next]);
                  tabStrip.current
                    ?.querySelectorAll<HTMLElement>('[role="tab"]')
                    [next]?.focus();
                }}
              >
                {tabs.map(t => {
                  if (t.quick) {
                    const source = quickFiles.get(t.quick.file);
                    return source && t.quick.thread === conversationId
                      ? openTab(
                          t.id,
                          source.name,
                          source.name,
                          <TabGlyph name={source.name} />
                        )
                      : null;
                  }
                  if (t.work)
                    return projectId
                      ? openTab(
                          t.id,
                          t.work.title,
                          t.work.title,
                          <PageIcon aria-hidden="true" />
                        )
                      : null;
                  if (t.id === overviewTab)
                    return projectId
                      ? openTab(
                          t.id,
                          'Case overview',
                          'Case overview',
                          <AllDocsIcon aria-hidden="true" />
                        )
                      : null;
                  const source = originals.get(t.id);
                  if (!source) return null;
                  const version = versions.get(source.id);
                  return openTab(
                    t.id,
                    source.name,
                    version ? source.name + ', ' + version : source.name,
                    <TabGlyph name={source.name} />,
                    version
                  );
                })}
              </div>
              <div className="os-reader-actions">
                {!overlay && !(wide && narrowWidth.current >= limit) && (
                  <button
                    type="button"
                    className="o-btn"
                    data-size="sm"
                    aria-label={
                      wide ? 'Make viewer narrower' : 'Make viewer wider'
                    }
                    title={
                      wide
                        ? 'Give the rest of the window its room back'
                        : 'Give this file more of the window'
                    }
                    onClick={() => {
                      if (wide)
                        change({ viewerWidth: narrowWidth.current }, true);
                      else {
                        narrowWidth.current = width;
                        change({ viewerWidth: 1400 }, true);
                      }
                    }}
                  >
                    {wide ? (
                      <ExpandCloseIcon aria-hidden="true" />
                    ) : (
                      <ExpandWideIcon aria-hidden="true" />
                    )}
                    {wide ? 'Narrower' : 'Wider'}
                  </button>
                )}
                <button
                  type="button"
                  className="o-btn os-close-viewer"
                  data-size="sm"
                  aria-label="Close document viewer"
                  title={
                    tabs.length > 1
                      ? 'Close the viewer and all ' +
                        tabs.length +
                        ' open files'
                      : 'Close the viewer'
                  }
                  onClick={() => close(true)}
                >
                  <CloseIcon aria-hidden="true" />
                  Close
                </button>
              </div>
            </div>
            {comparing && (
              <div className="os-compare-bar">
                <label className="os-compare-picker">
                  <span>Compare with</span>
                  <select
                    ref={comparePicker}
                    className="odi-select"
                    value={compared?.id ?? ''}
                    onChange={e => {
                      const id = e.currentTarget.value;
                      if (!file) return;
                      // Arrowing through a long list must not leave a viewer and
                      // a decoded page mounted for every option passed over.
                      const replace =
                        comparison?.temporary && !fileChats[comparison.other]
                          ? comparison.other
                          : undefined;
                      const temporary =
                        !!id &&
                        !tabs.some(t => t.id === id && t.id !== replace);
                      setComparison({ primary: file.id, other: id, temporary });
                      setTabs(previous => {
                        const kept = replace
                          ? previous.filter(t => t.id !== replace)
                          : previous;
                        return id && !kept.some(t => t.id === id)
                          ? [...kept, { id, revision: 1 }]
                          : kept;
                      });
                    }}
                  >
                    <option value="">Choose a file in this case</option>
                    {candidates.map(f => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                        {versions.get(f.id) ? ' · ' + versions.get(f.id) : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  onClick={stopComparing}
                >
                  Stop comparing
                </button>
              </div>
            )}
            <div
              className="os-reader-pair"
              data-split={
                compared
                  ? (overlay ? available : width) >= 720
                    ? 'across'
                    : 'down'
                  : undefined
              }
            >
              {tabs.map(t => {
                if (t.quick) {
                  const source = quickFiles.get(t.quick.file);
                  if (!source || t.quick.thread !== conversationId) return null;
                  return (
                    <div
                      key={t.id}
                      id={'os-source-panel-' + t.id}
                      aria-labelledby={'os-source-tab-' + t.id}
                      role="tabpanel"
                      className="os-reader-body"
                      hidden={t.id !== active}
                    >
                      <QuickViewer
                        file={source}
                        clockRef={t.id === active ? quickClock : undefined}
                        at={t.quick.at}
                        playback={t.quick.playback}
                        until={t.quick.until}
                        revision={t.revision}
                        active={visible && t.id === active}
                        move={
                          overlay
                            ? undefined
                            : () => change({ viewerLeft: !layout.viewerLeft })
                        }
                        left={layout.viewerLeft}
                      />
                    </div>
                  );
                }
                if (t.work)
                  return projectId ? (
                    <div
                      key={t.id}
                      id={'os-source-panel-' + t.id}
                      aria-labelledby={'os-source-tab-' + t.id}
                      role="tabpanel"
                      className="os-reader-body"
                      hidden={t.id !== active}
                    >
                      <WorkViewer
                        files={files}
                        key={'work-' + t.revision}
                        projectId={projectId}
                        work={t.work}
                      />
                    </div>
                  ) : null;
                if (t.id === overviewTab)
                  return projectId ? (
                    <div
                      key={t.id}
                      id={'os-source-panel-' + t.id}
                      aria-labelledby={'os-source-tab-' + t.id}
                      role="tabpanel"
                      className="os-reader-body"
                      hidden={t.id !== active}
                    >
                      <CaseOverview
                        projectId={projectId}
                        files={files}
                        update={update}
                      />
                    </div>
                  ) : null;
                const source = originals.get(t.id);
                if (!source) return null;
                return (
                  <div
                    key={t.id}
                    id={'os-source-panel-' + t.id}
                    aria-labelledby={'os-source-tab-' + t.id}
                    role="tabpanel"
                    className="os-reader-body"
                    hidden={t.id !== active && t.id !== compared?.id}
                    data-compared={t.id === compared?.id || undefined}
                  >
                    <DocumentInspector
                      key={'viewer-' + t.revision}
                      file={source}
                      locator={t.locator}
                      pinpoint={t.quote?.excerpt}
                      pinpointQuotes={
                        t.quote?.pinpointQuotes ??
                        t.quote?.wording?.map(check => check.quote)
                      }
                      mediaActive={t.id === active && visible}
                      autoplay={!!t.quote?.autoplay}
                      onViewedLocator={recordViewedLocator}
                      moreActions={t.id === active ? paneActions : undefined}
                      banner={
                        t.quote?.excerpt ? (
                          <div className="os-cite" key={'quote-' + t.revision}>
                            <details className="os-quote">
                              <summary>
                                <QuoteIcon aria-hidden="true" />
                                <span className="os-quote-title">
                                  {t.quote.label ?? 'Cited text'}
                                  {t.locator
                                    ? ' · ' + plainLocator(t.locator)
                                    : ''}
                                </span>
                              </summary>
                              <blockquote>{t.quote.excerpt}</blockquote>
                              {t.quote.provenance && (
                                <p>{t.quote.provenance}</p>
                              )}
                              {!!t.quote.wording?.length && (
                                <ul aria-label="Wording Ordin checked against this text">
                                  {t.quote.wording.map(check => (
                                    <li key={check.quote}>
                                      <q>{check.quote}</q> — {check.result}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </details>
                            <div className="os-cite-foot">
                              <p>
                                Ordin relied on this part of the file. Check it
                                yourself below before you quote it.
                              </p>
                              {!overlay &&
                                t.id === active &&
                                t.returnTo?.isConnected && (
                                  <button
                                    type="button"
                                    className="o-btn"
                                    data-size="sm"
                                    title="Go back to the answer that cited this"
                                    onClick={() => goBack(false)}
                                  >
                                    <ArrowLeftSmallIcon aria-hidden="true" />
                                    Back to citation
                                  </button>
                                )}
                            </div>
                          </div>
                        ) : undefined
                      }
                      evidenceMarks={evidenceMarks?.filter(
                        item => item.fileId === t.id
                      )}
                      onSaveMark={
                        projectId
                          ? mark =>
                              update(state => ({
                                ...state,
                                projects: state.projects.map(project =>
                                  project.id === projectId
                                    ? {
                                        ...project,
                                        evidenceMarks: [
                                          ...(
                                            project.evidenceMarks ?? []
                                          ).filter(item => item.id !== mark.id),
                                          mark,
                                        ],
                                        updatedAt: Date.now(),
                                      }
                                    : project
                                ),
                              }))
                          : undefined
                      }
                      onChatAboutFile={
                        onChatAboutFile && source.sourceStatus
                          ? () => {
                              if (fileChats[t.id]) {
                                setFileChats(
                                  ({ [t.id]: _closed, ...rest }) => rest
                                );
                                return;
                              }
                              const threadId = onChatAboutFile(source);
                              if (threadId)
                                setFileChats(old => ({
                                  ...old,
                                  [t.id]: threadId,
                                }));
                            }
                          : undefined
                      }
                      sourceChat={
                        fileChats[t.id] && renderSourceChat
                          ? renderSourceChat(fileChats[t.id])
                          : undefined
                      }
                      onProcessed={latest => {
                        if (
                          latest.projectId === projectId &&
                          latest.id === t.id
                        )
                          update(s => mergeFiles(s, [latest]));
                      }}
                    />
                  </div>
                );
              })}
            </div>
            {!overlay && (
              <PaneDivider
                name="Resize document viewer"
                controls="os-original-reader"
                edge={layout.viewerLeft ? 'right' : 'left'}
                value={width}
                min={300}
                max={limit}
                change={(viewerWidth, save) => change({ viewerWidth }, save)}
              />
            )}
          </aside>
        )}
      </div>
    </DocumentDockContext.Provider>
  );
}
