import './theme/tokens.css';
import './theme/primitives.css';
import './ordin-shell.css';
import './case-workbench.css';
import './shell-nav.css';
import './theme/kit.css';

import {
  AllDocsIcon,
  ArrowDownSmallIcon,
  CalendarPanelIcon,
  CommentIcon,
  DeleteIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  HomeIcon,
  MindmapIcon,
  PageIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  TableIcon,
  TimelineIcon,
} from '@blocksuite/icons/rc';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { recentChat } from './agents/routing';
import { DiscoveryWorkspace } from './assistant/discovery-workspace';
import { type AuditInput, AuditRecorderContext } from './audit-recorder';
import { CaseWorkbench } from './case-workbench';
import { registerCompanionCommands } from './companion-commands';
import {
  deleteChat,
  deleteMatter,
  matterRemovalWarning,
} from './delete-records';
import type { DocumentDockActions } from './document-dock';
import { OrdinMark } from './ordin-mark';
import { PaneDivider, usePaneLayout } from './pane-layout';
import {
  applyAppearance,
  type GeneralPreferences,
  PREFERENCES_KEY,
  readPreferences,
} from './preferences';
import { createAuditEvent } from './protection';
import { RecordingTools, ToolsIcon } from './recording-tools';
import { SectionPage } from './sections';
import { mergeFiles } from './sections/library-files';
import { initials } from './sections/matter-format';
import { PresentationPage } from './sections/presentation-page';
import { SettingsPage } from './settings';
import { useOrdinUpdates } from './settings/updates';
import { loadWorkspace, saveWorkspace } from './workspace-persistence';
import {
  emptyWorkspace,
  type LibraryFile,
  type Project,
  readRoute,
  routeHash,
  type Section,
  SECTIONS,
  type ShellRoute,
  type Thread,
  type WorkspaceState,
} from './workspace-state';

const isMac = /Mac/i.test(navigator.platform);
const modifier = isMac ? '⌘' : 'Ctrl+';
const searchShortcut = modifier + 'K';
const destinations = {
  assistant: ['Ask Ordin', CommentIcon],
  projects: ['All cases', FolderIcon],
  library: ['Files', AllDocsIcon],
  tabular: ['Compare documents', TableIcon],
  workflows: ['Saved prompts', MindmapIcon],
} as const;

const resultKinds: Record<string, [string, typeof FolderIcon]> = {
  Page: ['Pages', PageIcon],
  Settings: ['Settings', SettingsIcon],
  Project: ['Cases', FolderIcon],
  Conversation: ['Chats', CommentIcon],
  File: ['Files', FileIcon],
  Review: ['Comparisons', TableIcon],
};

/** What each kind of result is called beside its name. */
const resultLabels: Record<string, string> = {
  Project: 'Case',
  Conversation: 'Chat',
  Review: 'Table',
};

/** Wraps the first case-insensitive match in <mark>; text content is unchanged. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLocaleLowerCase();
  const at = q ? text.toLocaleLowerCase().indexOf(q) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

function formatHearing(date?: string) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((day.getTime() - today.getTime()) / 86400000);
  const label = day.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
  const relative =
    days === 0
      ? 'today'
      : days === 1
        ? 'tomorrow'
        : days > 1 && days <= 30
          ? `in ${days} days`
          : undefined;
  return { label, relative, soon: days >= 0 && days <= 14 };
}

const threadRoute = (t: Thread): ShellRoute => ({
  section: 'assistant',
  id: t.id,
  projectId: t.projectId,
  botId: t.botId,
});

/** The five places inside a case, in the order a lawyer works. */
function caseDestinations(projectId: string) {
  return [
    ['Case home', HomeIcon, { section: 'projects', id: projectId }],
    ['Ask Ordin', CommentIcon, { section: 'assistant', projectId }],
    ['Files', AllDocsIcon, { section: 'library', projectId }],
    [
      'Review',
      TimelineIcon,
      { section: 'projects', id: 'review', projectId, tab: 'brief' },
    ],
    ['Drafts', PageIcon, { section: 'projects', id: 'drafts', projectId }],
  ] as const satisfies readonly (readonly [
    string,
    typeof FolderIcon,
    ShellRoute,
  ])[];
}

// Keep earlier names searchable while routing directly to the requested tool.
// The brief comes first for a generic "Review" search.
const reviewCommands = [
  ['brief', 'Case brief', 'review', 'case summary', 'case overview'],
  ['timeline', 'Timeline', 'chronology', 'sequence of events'],
  ['people', 'People', 'person', 'participants'],
  [
    'findings',
    'My work',
    'defense review',
    'my findings',
    'saved findings',
    'findings and notes',
  ],
  ['all', 'All entries', 'full index'],
  ['more', 'Review tools', 'more tools'],
  ['events', 'All timeline events', 'raw events'],
  ['names', 'All names', 'raw people'],
  [
    'hearing',
    'Hearing preparation',
    'defense & binder',
    'trial',
    'presentation',
  ],
  ['accounts', 'Compare accounts', 'compare statements'],
  ['conflicts', 'Conflicts', 'contradictions', 'disagreements'],
  ['facts', 'Key facts'],
  ['questions', 'Open questions', 'leads'],
  [
    'check',
    'Source notes and decisions',
    'source checks',
    'review queue',
    'double-check',
  ],
  ['witnesses', 'Witness preparation'],
  ['charges', 'Charges and elements'],
  ['suggestions', 'Suggestions', 'issues'],
  ['places', 'Places', 'locations'],
  ['connections', 'Connections', 'relationships'],
  ['byfile', 'Findings by file'],
  ['document', 'Make a document from findings', 'hearing packet'],
] as const;

/** Pages that belong to Review, whichever of its tabs they open. */
const reviewPages = new Set(['review', 'defense-review', 'client-team']);

function caseDestinationActive(route: ShellRoute, target: ShellRoute) {
  if (target.section === 'library') return route.section === 'library';
  if (target.section === 'assistant') return route.section === 'assistant';
  if (route.section === 'tabular') return target.id === 'review';
  if (route.section !== 'projects') return false;
  if (target.id === 'review') return reviewPages.has(route.id ?? '');
  if (target.id === 'drafts') return route.id === 'drafts';
  return route.id === target.id;
}

function Group({
  name,
  children,
  action,
  initiallyOpen = true,
}: {
  name: string;
  children: ReactNode;
  action?: ReactNode;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section className="os-group" aria-label={name}>
      <div className="os-group-header">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="os-group-chevron" data-open={open || undefined}>
            <ArrowDownSmallIcon />
          </span>
          {name}
        </button>
        {action}
      </div>
      {open && children}
    </section>
  );
}

function NavEntry({
  name,
  icon,
  active,
  run,
  remove,
  activity,
  shortcut,
}: {
  shortcut?: number;
  activity?: string;
  name: string;
  icon: ReactNode;
  active?: boolean;
  run: () => void;
  remove?: { label: string; run: () => void };
}) {
  return (
    <div className={'os-entry' + (active ? ' current' : '')}>
      <button
        type="button"
        title={
          activity ||
          (shortcut ? name + ' (' + modifier + shortcut + ')' : name)
        }
        aria-keyshortcuts={
          shortcut ? (isMac ? 'Meta+' : 'Control+') + shortcut : undefined
        }
        aria-description={activity}
        aria-current={active ? 'page' : undefined}
        onClick={run}
      >
        {activity ? <span className="o-spinner" aria-hidden="true" /> : icon}
        <span>{name}</span>
        {shortcut && (
          <kbd className="os-shortcut" aria-hidden="true">
            {modifier}
            {shortcut}
          </kbd>
        )}
      </button>
      {remove && (
        <button
          type="button"
          className="os-icon os-remove"
          aria-label={remove.label}
          title={remove.label}
          onClick={remove.run}
        >
          <DeleteIcon />
        </button>
      )}
    </div>
  );
}

/** A chat about one file that lives under that file in the side pane. */
const isFileChat = (thread: Thread) => thread.focusFileIds?.length === 1;

/** Ordin's mark: a heavy ring with a square notch and the red block in it. */
export function OrdinShell() {
  const [initial, setInitial] =
    useState<Awaited<ReturnType<typeof loadWorkspace>>>();
  useEffect(() => {
    let mounted = true;
    if (location.hash.startsWith('#/presentation')) {
      setInitial({
        state: emptyWorkspace(),
        readable: false,
        revision: 0,
        setAside: [],
      });
      return () => {
        mounted = false;
      };
    }
    loadWorkspace()
      .then(value => {
        if (mounted) setInitial(value);
      })
      .catch(() => {
        if (mounted)
          setInitial({
            state: emptyWorkspace(),
            readable: false,
            revision: 0,
            setAside: [],
          });
      });
    return () => {
      mounted = false;
    };
  }, []);
  return initial ? (
    <LoadedShell initial={initial} />
  ) : (
    <main className="os-splash" aria-busy="true">
      <OrdinMark />
      <span className="os-splash-text">Opening workspace…</span>
    </main>
  );
}

function LoadedShell({
  initial,
}: {
  initial: Awaited<ReturnType<typeof loadWorkspace>>;
}) {
  const [state, setState] = useState(initial.state);
  const current = useRef(initial.state);
  const revision = useRef(initial.revision ?? 0);
  const persistenceEnabled = useRef(initial.readable);
  const [saveFailed, setSaveFailed] = useState(false);
  const updates = useOrdinUpdates();
  const [preferences, setPreferences] = useState(readPreferences);
  const [preferencesError, setPreferencesError] = useState(false);
  const { layout, change: changeLayout } = usePaneLayout();
  const presentationWindow = useRef(
    location.hash.startsWith('#/presentation')
  ).current;
  const [savedRoute, setRoute] = useState<ShellRoute>(() =>
    location.hash ? readRoute(location.hash) : { section: preferences.startup }
  );
  // Old bookmarks may only carry a record ID. A saved record's owner determines its scope.
  const owner =
    savedRoute.section === 'assistant'
      ? state.threads.find(t => t.id === savedRoute.id)
      : savedRoute.section === 'tabular'
        ? state.reviews.find(r => r.id === savedRoute.id)
        : savedRoute.section === 'library'
          ? state.files.find(f => f.id === savedRoute.id)
          : undefined;
  const route = owner
    ? { ...savedRoute, projectId: owner.projectId }
    : savedRoute.section === 'projects' &&
        savedRoute.id === 'defense-review' &&
        savedRoute.projectId
      ? { ...savedRoute, id: 'review', tab: 'findings' }
      : savedRoute;
  const caseId =
    route.section === 'projects' && state.projects.some(p => p.id === route.id)
      ? route.id
      : route.projectId;
  const project = state.projects.find(p => p.id === caseId);
  const hearing = formatHearing(project?.hearingDate);
  const openMatter = project?.id;
  useEffect(() => {
    // The open matter's PDFs are read before other matters' PDFs.
    if (openMatter) window.ordinDiscovery?.focus?.(openMatter).catch(() => {});
  }, [openMatter]);
  useLayoutEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => applyAppearance(preferences.appearance, system.matches);
    apply();
    system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [preferences.appearance]);
  function changePreferences(next: GeneralPreferences) {
    setPreferences(next);
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next));
      setPreferencesError(false);
    } catch {
      setPreferencesError(true);
    }
  }
  const [expanded, setExpanded] = useState(() => window.innerWidth > 800);
  const [modal, setModal] = useState<'search'>();
  const [query, setQuery] = useState('');
  const dockRef = useRef<DocumentDockActions>(null);
  const quickHistoryRef = useRef<() => void>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [removal, setRemoval] = useState<Project>();
  const [removing, setRemoving] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<string>();
  const removeDialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const newest = useMemo(
    () =>
      state.threads
        .filter(t => !t.taskFrom)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.threads]
  );
  const scopedThreads = useMemo(
    () => newest.filter(t => t.projectId === project?.id),
    [newest, project?.id]
  );
  const recentChats = scopedThreads.filter(t => !t.botId);
  const projects = useMemo(() => {
    const activity = new Map(state.projects.map(p => [p.id, p.updatedAt]));
    for (const items of [state.files, state.threads])
      for (const { projectId: id, updatedAt } of items) {
        if (id) activity.set(id, Math.max(activity.get(id) ?? 0, updatedAt));
      }
    return [...state.projects].sort(
      (a, b) => (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0)
    );
  }, [state.projects, state.files, state.threads]);
  const recentProjects = projects.filter(p => p.id !== project?.id).slice(0, 8);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 800px)');
    const resize = () => setExpanded(!narrow.matches);
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, []);
  const updatePersisted = useCallback(
    (
      change: (previous: WorkspaceState) => WorkspaceState,
      options?: { enablePersistence?: boolean }
    ): Promise<number> => {
      const next = change(current.current);
      if (next === current.current) return Promise.resolve(revision.current);
      current.current = next;
      setState(next);
      if (options?.enablePersistence) persistenceEnabled.current = true;
      if (!persistenceEnabled.current)
        return Promise.reject(
          new Error('Workspace persistence is unavailable.')
        );
      try {
        return saveWorkspace(next, reserved => {
          revision.current = Math.max(revision.current, reserved);
        }).then(
          savedRevision => {
            revision.current = Math.max(revision.current, savedRevision);
            if (current.current === next) setSaveFailed(false);
            return savedRevision;
          },
          error => {
            if (current.current === next) setSaveFailed(true);
            throw error;
          }
        );
      } catch (error) {
        setSaveFailed(true);
        return Promise.reject(error);
      }
    },
    []
  );
  const update = useCallback(
    (
      change: (previous: WorkspaceState) => WorkspaceState,
      options?: { enablePersistence?: boolean }
    ) => {
      void updatePersisted(change, options).catch(() => {});
    },
    [updatePersisted]
  );
  useEffect(
    () =>
      registerCompanionCommands({
        state: () => current.current,
        revision: () => revision.current,
        update,
        updatePersisted,
      }),
    [update, updatePersisted]
  );
  const auditQueue = useRef<Promise<void>>(Promise.resolve());
  const recordAudit = useCallback(
    (input: AuditInput) => {
      const queued = auditQueue.current.then(async () => {
        const event = await createAuditEvent(
          current.current.auditLog ?? [],
          input
        );
        update(previous => ({
          ...previous,
          auditLog: [...(previous.auditLog ?? []), event].slice(-1000),
        }));
        return true;
      });
      auditQueue.current = queued.then(
        () => undefined,
        () => undefined
      );
      return queued.catch(() => false);
    },
    [update]
  );
  useEffect(() => {
    const bridge = window.ordinDiscovery;
    return bridge?.onFileUpdated?.(file => {
      update(previous =>
        previous.projects.some(p => p.id === file.projectId)
          ? mergeFiles(previous, [file])
          : previous
      );
    });
  }, [update]);
  useEffect(() => {
    const bridge = window.ordinDiscovery;
    if (!bridge?.onFileUpdated || !project?.id) return;
    const projectId = project.id;
    let live = true;
    void bridge
      .list(projectId)
      .then(result => {
        if (live && result.ok)
          update(previous =>
            mergeFiles(
              previous,
              result.value.filter(file => file.projectId === projectId)
            )
          );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [project?.id, update]);

  const navigate = useCallback((next: ShellRoute) => {
    const hash = routeHash(next);
    if (location.hash !== hash) history.pushState(null, '', hash);
    setRoute(next);
    if (window.innerWidth <= 800) setExpanded(false);
  }, []);
  useEffect(() => {
    // Giving the launch page a location also makes Back return to the
    // original page after the startup preference changes.
    if (!location.hash)
      history.replaceState(
        null,
        '',
        routeHash({ section: readPreferences().startup })
      );
    const read = () => setRoute(readRoute(location.hash));
    window.addEventListener('popstate', read);
    window.addEventListener('hashchange', read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener('hashchange', read);
    };
  }, []);
  const show = useCallback((value: 'search') => {
    setQuery('');
    setModal(value);
  }, []);
  const openSection = useCallback(
    (target: ShellRoute) => {
      navigate(
        target.section === 'assistant'
          ? {
              ...target,
              id: recentChat(state.threads, undefined, target.projectId),
            }
          : target
      );
    },
    [navigate, state.threads]
  );
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const section =
        openMatter &&
        !e.altKey &&
        !e.shiftKey &&
        !e.defaultPrevented &&
        (isMac ? e.metaKey : e.ctrlKey) &&
        /^[1-5]$/.test(key)
          ? caseDestinations(openMatter)[Number(key) - 1]
          : undefined;
      if (
        section &&
        e.target instanceof Element &&
        e.target.closest(
          'input, textarea, select, [contenteditable], [role="menu"]'
        )
      )
        return;
      if (
        section ||
        ((e.ctrlKey || e.metaKey) && (key === 'k' || key === ','))
      ) {
        e.preventDefault();
        if (presentationWindow) return;
        if (
          document.querySelector(
            'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
          )
        )
          return;
        if (section) openSection(section[2]);
        else if (key === ',') navigate({ section: 'settings' });
        else show('search');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [navigate, openMatter, openSection, presentationWindow, show]);
  useEffect(() => {
    if (modal && dialog.current) {
      if (!dialog.current.open) dialog.current.showModal();
      input.current?.focus();
    } else dialog.current?.close();
  }, [modal]);
  useEffect(() => {
    const box = removeDialog.current;
    if (!box) return;
    if (removal) {
      if (!box.open) box.showModal();
      // Start on the safe choice, so Enter never deletes by accident.
      box.querySelector<HTMLButtonElement>('[data-keep]')?.focus();
    } else if (box.open) box.close();
  }, [removal]);
  function confirmRemoval() {
    if (!removal || removing) return;
    const { id } = removal;
    setRemoving(true);
    deleteMatter(update, current.current.threads, id)
      .then(({ copiesRemoved }) => {
        if (!copiesRemoved) setCleanupNotice(removal.name);
        setRemoving(false);
        setRemoval(undefined);
        if (caseId === id) navigate({ section: 'projects' });
      })
      .catch(() => {
        setRemoving(false);
        setSaveFailed(true);
      });
  }
  // A chat about one file, shown under it in the side pane: continue the
  // latest one for that file, else start one tied to the main chat open now.
  function chatAboutFile(file: LibraryFile) {
    if (!file.projectId) return;
    const projectId = file.projectId;
    const mainThread =
      route.section === 'assistant' && route.id
        ? current.current.threads.find(
            t => t.id === route.id && t.projectId === projectId
          )
        : undefined;
    const mainId =
      mainThread && !isFileChat(mainThread) ? mainThread.id : undefined;
    const existing = current.current.threads
      .filter(
        t =>
          t.projectId === projectId &&
          isFileChat(t) &&
          t.focusFileIds?.[0] === file.id
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (existing) {
      if (mainId && existing.contextThreadId !== mainId)
        update(previous => ({
          ...previous,
          threads: previous.threads.map(t =>
            t.id === existing.id ? { ...t, contextThreadId: mainId } : t
          ),
        }));
      return existing.id;
    }
    const id = crypto.randomUUID();
    const name = Array.from(file.name);
    update(previous => ({
      ...previous,
      threads: [
        {
          id,
          title:
            'About ' +
            (name.length > 58 ? name.slice(0, 57).join('') + '…' : file.name),
          messages: [],
          draft: '',
          attachments: [],
          projectId,
          focusFileIds: [file.id],
          ...(mainId ? { contextThreadId: mainId } : {}),
          updatedAt: Date.now(),
        },
        ...previous.threads,
      ],
    }));
    return id;
  }
  // The file chat keeps its own route, so the main chat stays where it is.
  const renderSourceChat = (threadId: string) => (
    <DiscoveryWorkspace
      state={state}
      update={update}
      route={{ section: 'assistant', id: threadId, projectId: project?.id }}
      navigate={next => {
        if (next.section !== 'assistant') navigate(next);
      }}
      sourcePane
    />
  );
  function openRoute(next: ShellRoute) {
    setModal(undefined);
    if (modal === 'search' && next.section === 'library' && next.id) {
      const file = state.files.find(
        f => f.id === next.id && f.projectId === project?.id
      );
      if (file && dockRef.current) {
        dockRef.current.openDocument(file, next.locator);
        return;
      }
    }
    navigate(next);
  }
  const renderThreads = (threads: Thread[]) =>
    threads.map(t => (
      <NavEntry
        key={t.id}
        name={t.title}
        icon={<CommentIcon />}
        active={route.section === 'assistant' && route.id === t.id}
        run={() => navigate(threadRoute(t))}
        remove={{
          label: 'Delete chat ' + t.title,
          run: () => {
            deleteChat(update, t.id, state.threads);
            if (route.section === 'assistant' && route.id === t.id)
              navigate({
                section: 'assistant',
                projectId: t.projectId,
                botId: t.botId,
              });
          },
        }}
      />
    ));
  const none = (label: string) => <p className="os-empty">{label}</p>;
  const chatList = expanded && (
    <Group
      key={project?.id ?? 'quick'}
      name="Recent chats"
      action={
        <button
          type="button"
          className="os-chat-index"
          aria-label="All chats"
          title={
            project ? 'See every chat in this case' : 'See all Quick chats'
          }
          aria-current={
            route.section === 'projects' && route.id === 'chats'
              ? 'page'
              : undefined
          }
          onClick={() => {
            if (project) {
              navigate({
                section: 'projects',
                id: 'chats',
                projectId: project.id,
              });
            } else {
              if (window.innerWidth <= 800) setExpanded(false);
              quickHistoryRef.current?.();
            }
          }}
        >
          See all
        </button>
      }
    >
      {recentChats.length
        ? renderThreads(recentChats.slice(0, 5))
        : none('Your questions will be saved here.')}
    </Group>
  );
  const pageProps = { state, update, route, navigate };
  const searchItems: { name: string; kind: string; target: ShellRoute }[] =
    modal === 'search'
      ? [
          ...(project && query.trim()
            ? [
                {
                  name: 'Case home',
                  aliases: ['matter home', 'overview', 'start'],
                  target: { section: 'projects' as const, id: project.id },
                },
                {
                  name: 'Drafts',
                  aliases: ['work products', 'documents', 'memos'],
                  target: {
                    section: 'projects' as const,
                    id: 'drafts',
                    projectId: project.id,
                  },
                },
                ...reviewCommands.map(([tab, name, ...aliases]) => ({
                  name,
                  aliases,
                  target: {
                    section: 'projects' as const,
                    id: 'review',
                    projectId: project.id,
                    tab,
                  },
                })),
              ]
                .filter(item =>
                  [item.name, ...item.aliases].some(name =>
                    name.toLowerCase().includes(query.trim().toLowerCase())
                  )
                )
                .map(item => ({ ...item, kind: 'Page', matched: true }))
            : []),
          ...SECTIONS.map(section => ({
            matched:
              !!query.trim() &&
              {
                assistant: ['chat', 'assistant', 'question'],
                library: ['library', 'evidence', 'discovery', 'documents'],
                tabular: ['table', 'tabular', 'spreadsheet'],
                projects: ['matters', 'projects'],
                workflows: ['workflows', 'automation'],
              }[section].some(alias =>
                alias.includes(query.trim().toLowerCase())
              ),
            name: destinations[section][0],
            kind: 'Page',
            target: {
              section,
              projectId: section === 'projects' ? undefined : project?.id,
            },
          })),
          {
            name: 'Tools · Audio transcription',
            kind: 'Page',
            target: { section: 'tools' as const },
          },
          {
            name: 'Tools · Video analyzer',
            kind: 'Page',
            target: { section: 'tools' as const, tab: 'video' },
          },
          {
            name: 'Settings',
            kind: 'Page',
            target: { section: 'settings' as const },
          },
          {
            name: 'Models and API keys',
            kind: 'Settings',
            target: { section: 'settings' as const, id: 'models' },
          },
          ...(project ? [project] : projects).map(p => ({
            name: p.name,
            kind: 'Project',
            target: { section: 'assistant' as Section, projectId: p.id },
          })),
          ...newest
            .filter(t => t.projectId === project?.id)
            .map(t => ({
              name: t.title,
              kind: 'Conversation',
              target: threadRoute(t),
            })),
          ...state.files
            .filter(f => f.projectId === project?.id)
            .map(f => ({
              name: f.name,
              kind: 'File',
              target: {
                section: 'library' as Section,
                id: f.id,
                projectId: f.projectId,
              },
            })),
          ...state.reviews
            .filter(r => r.projectId === project?.id)
            .map(r => ({
              name: r.name,
              kind: 'Review',
              target: {
                section: 'tabular' as Section,
                id: r.id,
                projectId: r.projectId,
              },
            })),
        ].filter(
          x =>
            ('matched' in x && x.matched) ||
            x.name
              .toLocaleLowerCase()
              .includes(query.trim().toLocaleLowerCase())
        )
      : [];
  if (presentationWindow) return <PresentationPage route={route} />;
  return (
    <AuditRecorderContext.Provider value={recordAudit}>
      <div
        className={'ordin-shell' + (expanded ? '' : ' os-compact')}
        data-nav-right={layout.navRight || undefined}
        style={{ '--os-nav-width': layout.navWidth + 'px' } as CSSProperties}
      >
        <div className="os-titlebar" aria-hidden="true" />
        <aside className="os-sidebar" id="os-navigation" aria-label="Sidebar">
          <div className="os-brand">
            <OrdinMark />
            {expanded && <span className="os-wordmark">Ordin</span>}
            <button
              type="button"
              className="os-icon os-toggle"
              title={expanded ? 'Make the sidebar smaller' : 'Open the sidebar'}
              aria-label={expanded ? 'Close sidebar' : 'Open sidebar'}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <SidebarIcon />
            </button>
          </div>
          <div className="os-tools">
            <button
              type="button"
              className="os-search"
              aria-label="Search"
              title={`Search (${searchShortcut})`}
              onClick={() => show('search')}
            >
              <SearchIcon />
              <span>{project ? 'Search this case' : 'Search'}</span>
              {expanded && <kbd aria-hidden="true">{searchShortcut}</kbd>}
            </button>
          </div>
          <div className="os-scroll">
            <nav aria-label="Main navigation">
              <NavEntry
                name="Tools"
                icon={<ToolsIcon />}
                active={route.section === 'tools'}
                run={() => navigate({ section: 'tools' })}
              />
              <NavEntry
                name="All cases"
                icon={<FolderIcon />}
                active={route.section === 'projects' && !project}
                run={() => navigate({ section: 'projects' })}
              />
              {!project && (
                <NavEntry
                  name="Quick chat"
                  icon={<CommentIcon />}
                  active={route.section === 'assistant'}
                  run={() =>
                    navigate({
                      section: 'assistant',
                      id: recentChat(state.threads, undefined, undefined),
                    })
                  }
                />
              )}
            </nav>
            {(expanded || project) && (
              <div className="os-groups">
                {!project &&
                  !route.projectId &&
                  !route.botId &&
                  route.section === 'assistant' &&
                  chatList}
                {project && (
                  <section
                    className="os-current-project"
                    aria-label="Open case"
                  >
                    <button
                      type="button"
                      className="os-matter"
                      hidden={!expanded}
                      title={project.name}
                      aria-label={project.name}
                      onClick={() =>
                        navigate({ section: 'projects', id: project.id })
                      }
                    >
                      <span className="os-monogram" aria-hidden="true">
                        {initials(project.name)}
                      </span>
                      <span className="os-eyebrow" aria-hidden="true">
                        Open case
                      </span>
                      <strong>{project.name}</strong>
                      {hearing && (
                        <span
                          className="os-matter-hearing"
                          data-soon={hearing.soon || undefined}
                        >
                          <CalendarPanelIcon />
                          <span data-tnum>
                            {project.hearingTitle
                              ? project.hearingTitle + ' · '
                              : ''}
                            {hearing.label}
                            {hearing.relative ? ' · ' + hearing.relative : ''}
                          </span>
                        </span>
                      )}
                    </button>
                    <nav aria-label="Project navigation">
                      {caseDestinations(project.id).map(
                        ([label, Icon, target], index) => (
                          <NavEntry
                            key={label}
                            name={label}
                            icon={<Icon />}
                            active={caseDestinationActive(route, target)}
                            shortcut={index + 1}
                            run={() => openSection(target)}
                          />
                        )
                      )}
                    </nav>
                    {chatList}
                  </section>
                )}
                {!project && (
                  <Group key="home" name="Recent cases">
                    {recentProjects.length
                      ? recentProjects.map(p => (
                          <NavEntry
                            key={p.id}
                            name={p.name}
                            icon={<FolderIcon />}
                            run={() =>
                              navigate({ section: 'projects', id: p.id })
                            }
                          />
                        ))
                      : none('No cases yet')}
                  </Group>
                )}
              </div>
            )}
          </div>
          <nav className="os-settings-link" aria-label="Preferences">
            {updates.status?.version && (
              <NavEntry
                name={
                  updates.status.phase === 'ready'
                    ? 'Update downloaded'
                    : updates.status.phase === 'downloading'
                      ? 'Downloading · ' + updates.status.percent + '%'
                      : 'Update available'
                }
                icon={<DownloadIcon />}
                run={() => navigate({ section: 'settings', id: 'updates' })}
              />
            )}
            <NavEntry
              name="Settings"
              icon={<SettingsIcon />}
              active={route.section === 'settings'}
              run={() => navigate({ section: 'settings' })}
            />
          </nav>
          {expanded && (
            <PaneDivider
              name="Resize navigation"
              controls="os-navigation"
              value={layout.navWidth}
              min={220}
              max={380}
              edge={layout.navRight ? 'left' : 'right'}
              change={(navWidth, save) => changeLayout({ navWidth }, save)}
            />
          )}
        </aside>
        {expanded && (
          <button
            type="button"
            className="os-scrim"
            aria-label="Dismiss sidebar"
            onClick={() => setExpanded(false)}
          />
        )}
        <CaseWorkbench
          routeKey={routeHash(route)}
          dockRef={dockRef}
          key={project?.id ?? 'outside-project'}
          projectId={project?.id}
          matterName={project?.name}
          quickThread={
            !project && route.section === 'assistant'
              ? state.threads.find(
                  t => t.id === route.id && !t.projectId && !t.botId
                )
              : undefined
          }
          conversationId={route.section === 'assistant' ? route.id : undefined}
          resumeFileId={project?.lastExhibit?.fileId}
          resumeLocator={project?.lastExhibit?.locator}
          evidenceMarks={project?.evidenceMarks}
          files={state.files}
          layout={layout}
          change={changeLayout}
          update={update}
          onChatAboutFile={chatAboutFile}
          renderSourceChat={renderSourceChat}
        >
          {cleanupNotice && (
            <div role="alert" className="os-warning" data-tone="warning">
              Ordin removed “{cleanupNotice}” from the workspace but could not
              confirm that all local evidence copies were deleted.
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                onClick={() => setCleanupNotice(undefined)}
              >
                Dismiss
              </button>
            </div>
          )}
          {(!initial.readable || saveFailed) && (
            <p role="alert" className="os-warning" data-tone="danger">
              {initial.readable
                ? 'Device storage is unavailable. Recent changes are only in this window.'
                : 'Saved data could not be opened. Changes in this window are temporary.'}
            </p>
          )}
          {initial.readable && !!initial.setAside?.length && !saveFailed && (
            <p role="status" className="os-warning" data-tone="warning">
              {'Some saved items could not be read and were left out: ' +
                initial.setAside
                  .map(
                    item =>
                      item.count +
                      ' ' +
                      item.label +
                      (item.count === 1 ? '' : 's')
                  )
                  .join(', ') +
                '. Everything else loaded and is saved as usual.'}
            </p>
          )}
          {preferencesError && (
            <p role="alert" className="os-warning" data-tone="warning">
              Device storage is unavailable. Your preferences apply to this
              session only.
            </p>
          )}
          {route.section === 'tools' ? (
            <RecordingTools route={route} navigate={navigate} />
          ) : route.section === 'settings' ? (
            <SettingsPage
              updates={updates}
              state={state}
              update={update}
              route={route}
              navigate={navigate}
              preferences={preferences}
              onPreferencesChange={changePreferences}
              navRight={!!layout.navRight}
              onNavRightChange={navRight => changeLayout({ navRight })}
            />
          ) : route.section === 'assistant' ? (
            <DiscoveryWorkspace {...pageProps} historyRef={quickHistoryRef} />
          ) : (
            <SectionPage
              // Review owns in-progress edits, comparisons and selections.
              // Keep them across its tabs. Switching cases still remounts it.
              key={
                route.section === 'projects' && route.id === 'review'
                  ? routeHash({ ...route, tab: undefined })
                  : routeHash(route)
              }
              {...pageProps}
              requestMatterRemoval={setRemoval}
            />
          )}
        </CaseWorkbench>
        <dialog
          ref={dialog}
          className={
            modal === 'search' ? 'os-dialog os-search-dialog' : 'os-dialog'
          }
          aria-labelledby="os-dialog-title"
          aria-describedby={modal === 'search' ? 'os-search-scope' : undefined}
          onClose={() => setModal(undefined)}
          onClick={e => {
            if (e.target === dialog.current) dialog.current?.close();
          }}
        >
          <div>
            <h2
              id="os-dialog-title"
              className={modal === 'search' ? 'o-visually-hidden' : undefined}
            >
              Search Ordin
            </h2>
            <form
              onSubmit={e => {
                e.preventDefault();
                if (modal === 'search') {
                  if (searchItems[0]) openRoute(searchItems[0].target);
                  return;
                }
              }}
            >
              <div
                className={modal === 'search' ? 'os-search-input' : undefined}
              >
                {modal === 'search' && <SearchIcon aria-hidden="true" />}
                <input
                  ref={input}
                  className="ordin-field"
                  aria-label="Search pages and records"
                  placeholder={
                    project ? 'Search this case…' : 'Search pages and records…'
                  }
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={event => {
                    if (
                      modal !== 'search' ||
                      event.key !== 'ArrowDown' ||
                      event.nativeEvent.isComposing
                    )
                      return;
                    const firstResult =
                      dialog.current?.querySelector<HTMLButtonElement>(
                        '.os-results button'
                      );
                    if (!firstResult) return;
                    event.preventDefault();
                    firstResult.focus();
                  }}
                />
                {modal === 'search' && (
                  <p id="os-search-scope" className="os-search-scope">
                    {project
                      ? `Searching in ${project.name}`
                      : 'Pages, cases and chats'}
                  </p>
                )}
              </div>
            </form>
            {modal === 'search' && (
              <>
                {searchItems.length ? (
                  <ul className="os-results" aria-label="Search results">
                    {searchItems.map((i, index) => {
                      const [group, KindIcon] = resultKinds[i.kind] ?? [
                        i.kind,
                        PageIcon,
                      ];
                      const first =
                        index === 0 || searchItems[index - 1].kind !== i.kind;
                      return (
                        <li
                          key={i.kind + routeHash(i.target)}
                          data-group={first ? group : undefined}
                        >
                          <button
                            type="button"
                            onClick={() => openRoute(i.target)}
                            onKeyDown={event => {
                              if (
                                event.key !== 'ArrowDown' &&
                                event.key !== 'ArrowUp'
                              )
                                return;
                              event.preventDefault();
                              const row = event.currentTarget.parentElement;
                              const next =
                                event.key === 'ArrowDown'
                                  ? row?.nextElementSibling
                                  : row?.previousElementSibling;
                              if (next) next.querySelector('button')?.focus();
                              else if (event.key === 'ArrowUp')
                                input.current?.focus();
                            }}
                          >
                            <span className="os-result-icon" aria-hidden="true">
                              <KindIcon />
                            </span>
                            <span className="os-result-name">
                              <Highlight text={i.name} query={query} />
                            </span>
                            <small> {resultLabels[i.kind] ?? i.kind}</small>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="os-search-empty" role="status">
                    <SearchIcon aria-hidden="true" />
                    <span>
                      No matches. Try a different name.
                      <small>
                        Search covers page names, cases, chats, files and
                        reviews. Use Find in document for text.
                      </small>
                    </span>
                  </p>
                )}
                <div className="os-search-keys" aria-hidden="true">
                  <span>Click a result to open it.</span>
                  <span>
                    Or use <kbd>↑</kbd> <kbd>↓</kbd> and <kbd>Enter</kbd>.
                  </span>
                  <span>
                    <kbd>Esc</kbd> closes this.
                  </span>
                </div>
              </>
            )}
          </div>
        </dialog>
        <dialog
          ref={removeDialog}
          className="os-dialog"
          aria-labelledby="os-remove-title"
          aria-describedby="os-remove-text"
          onCancel={e => {
            if (removing) e.preventDefault();
          }}
          onClose={() => {
            if (!removing) setRemoval(undefined);
          }}
          onClick={e => {
            if (e.target === removeDialog.current && !removing)
              setRemoval(undefined);
          }}
        >
          {removal && (
            <div>
              <h2 id="os-remove-title">Delete this case?</h2>
              <p id="os-remove-text" className="os-dialog-lede">
                {matterRemovalWarning(removal.name)}
              </p>
              <footer>
                <button
                  type="button"
                  className="o-btn"
                  data-variant="ghost"
                  data-keep
                  disabled={removing}
                  onClick={() => setRemoval(undefined)}
                >
                  Keep case
                </button>
                <button
                  type="button"
                  className="o-btn"
                  data-variant="danger"
                  disabled={removing}
                  onClick={confirmRemoval}
                >
                  {removing ? 'Deleting…' : 'Delete case'}
                </button>
              </footer>
            </div>
          )}
        </dialog>
      </div>
    </AuditRecorderContext.Provider>
  );
}
