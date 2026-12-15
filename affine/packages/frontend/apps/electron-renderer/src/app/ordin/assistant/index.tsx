import './assistant.css';

import { Menu, MenuItem, MenuSub } from '@affine/component/ui/menu';
import {
  AllDocsIcon,
  ArrowDownSmallIcon,
  AttachmentIcon,
  BanIcon,
  CloseIcon,
  EditIcon,
  FilterIcon,
  FolderIcon,
  ImportIcon,
  InformationIcon,
  MoreHorizontalIcon,
  PageIcon,
  PlusIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import {
  Fragment,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { deepAssignment } from '../agents/assignment';
import { agentAttachmentAccept, readNotes } from '../agents/attachments';
import { BackgroundTask } from '../agents/background-task';
import { previousAssignmentTurn, startTask, taskOrder } from '../agents/tasks';
import { deleteChat, discardEmptyChat } from '../delete-records';
import { useDocumentDock } from '../document-dock';
import { FileViewContext } from '../file-view';
import { shortModelName } from '../model-menu';
import { OrdinMark } from '../ordin-mark';
import { mergeFiles } from '../sections/library-files';
import {
  type AssistantPageProps,
  type Attachment,
  type Project,
  type Thread,
} from '../workspace-state';
import { AnswerDetails } from './answer-details';
import { ProjectFiles } from './case-record';
import {
  type CaseSelection,
  fullySearchable,
  indexedCaseFiles,
  MAX_FILES,
  projectSourceCounts,
} from './case-retrieval';
import { CaseSourcePicker } from './case-source-picker';
import { ChatModelPicker, useChatModel } from './chat-model-picker';
import {
  AttachmentList,
  CaseDraftDialog,
  ChatHeader,
  ChatHistoryDialog,
  RenameChatDialog,
  StartIntro,
  StartSuggestions,
} from './chat-parts';
import { CitationView } from './citation-view';
import {
  providerName,
  sendThread,
  stopThread,
  useThreadRequest,
} from './conversation';
import {
  cleanCitationAside,
  isConversationalReply,
  socialReply,
} from './conversational-reply';
import { recallPreferences, standingPreference } from './counsel-memory';
import { branchThread, editThread, hasContent, savePrompt } from './draft';
import { ImportCaseFiles } from './import-case-files';
import { IssueScanDialog } from './issue-scan-dialog';
import { LearnedNotice } from './learned-notice';
import {
  ApplyReplyToDraft,
  DraftContextControl,
  selectProjectDraft,
} from './project-context';
import { SavedPromptsDialog } from './quick-actions';
import {
  answerTarget,
  applyViewer,
  quickSources,
  viewerAction,
} from './quick-control';
import {
  pastedTextThreshold,
  QuickUploads,
  useQuickUploads,
} from './quick-uploads';
import { CopyReply, ReplyOrigin, subscriptionSource } from './reply-actions';
import { ReplyContent } from './reply-content';
import { SharingDialog } from './sharing-dialog';
import { SlashActions } from './slash-actions';
import { priorReading, sourceOnlyPaste } from './supplied-law';
import { ThinkingState } from './thinking-state';
import { TranscriptCard } from './transcript-card';
import { WorkConsentDialog } from './work-consent';
import { GENERAL_WORK_ID, standaloneWorkId } from './work-tools';
import { WorkCard } from './work-viewer';

export { AnswerDetails, notReadYet } from './answer-details';

/** In the Options menu: move this chat to another case, or to none. */
function ContextChoices({
  options,
  value,
  onChange,
}: {
  options: { id: string; name: string }[];
  value?: string;
  onChange: (id?: string) => void;
}) {
  return (
    <MenuSub
      triggerOptions={{ prefixIcon: <FolderIcon /> }}
      items={
        <>
          <MenuItem checked={!value} onSelect={() => onChange()}>
            No case
          </MenuItem>
          {options.map(option => (
            <MenuItem
              key={option.id}
              checked={option.id === value}
              onSelect={() => onChange(option.id)}
            >
              {option.name}
            </MenuItem>
          ))}
        </>
      }
    >
      Switch case
    </MenuSub>
  );
}

function retryBranch(
  thread: Thread,
  prompt: string,
  attachments: Thread['attachments']
): Thread {
  return {
    ...thread,
    id: crypto.randomUUID(),
    title: 'Retry · ' + thread.title.slice(0, 100),
    draft: prompt,
    attachments,
    updatedAt: Date.now(),
  };
}

function nearLatest(list: HTMLDivElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 96;
}

export function AssistantPage({
  state,
  update,
  route,
  navigate,
  embedded = false,
  projectDraft,
  sourcePane = false,
  historyRef,
}: AssistantPageProps & {
  historyRef?: Ref<() => void>;
  embedded?: boolean;
  projectDraft?: Project;
  /** A chat about one file, shown under that file in the side pane. */
  sourcePane?: boolean;
}) {
  const dock = useDocumentDock();
  const thread = state.threads.find(
    item =>
      item.id === route.id &&
      (!route.projectId || item.projectId === route.projectId)
  );
  const projectId = thread ? thread.projectId : route.projectId;
  const botId = thread ? thread.botId : route.botId;
  const formerAgent = !!botId;
  // Only main chat can start background work without leaving its thread.
  const mainChat =
    !botId && !sourcePane && !embedded && !thread?.contextThreadId;
  const background =
    mainChat && thread
      ? state.threads
          .filter(
            t =>
              t.taskFrom === thread.id &&
              t.projectId === projectId &&
              !!t.botId &&
              !t.messages.length
          )
          .sort(taskOrder)
      : [];
  const [blankInput, setBlankInput] = useState('');
  const value = thread?.draft ?? (blankInput || route.prompt || '');
  const attachments = thread?.attachments ?? [];
  const delegate = mainChat ? deepAssignment(value) : undefined;
  const promptText = delegate?.prompt ?? value.trim();
  const backgroundJob = !!delegate && mainChat;

  const requestedView =
    mainChat && !projectId && dock?.openQuick && value.trim()
      ? viewerAction(
          value,
          quickSources(thread),
          dock.activeQuickId,
          !thread?.attachments.length
            ? thread?.messages.at(-1)?.playback
            : undefined
        )
      : undefined;
  const localReply =
    !!requestedView?.local ||
    recallPreferences(promptText) ||
    !!standingPreference(promptText, projectId, undefined) ||
    (!!delegate && !!socialReply(promptText));
  const canSend = localReply || !!delegate;

  const hasMessages = Boolean(thread?.messages.length);
  const model = useChatModel(thread, route, update);
  // Settings loaded and no provider is connected yet: guide counsel to connect
  // one instead of offering a send button that cannot answer.
  const needsProvider =
    !!model.settings &&
    !Object.values(model.settings.providers).some(
      item => item.connected && item.models.length > 0
    );
  const openModelSettings = () =>
    navigate({ section: 'settings', id: 'models' });
  const request = useThreadRequest(thread?.id);
  const pending = !!request && 'pending' in request;
  const stopLabel =
    pending && request.selection ? 'Stop generating' : 'Stop search';
  const active = hasMessages || pending || !!background.length;
  const projectLocked =
    pending ||
    !!background.length ||
    thread?.messages.some(message => !!message.role);
  const composerValue = pending && value.trim() === request.prompt ? '' : value;
  // A pending turn still owns its files through the saved draft. Display
  // them once on the question and only allow removing newly queued files.
  const composerAttachments = pending
    ? attachments.filter(
        file => !request.attachments.some(sent => sent.id === file.id)
      )
    : attachments;
  const eligible = embedded
    ? projectDraft?.id === projectId
      ? projectDraft
      : undefined
    : state.projects.find(project => project.id === projectId);
  const [draftChoice, setDraftChoice] = useState<{
    projectId: string;
    threadId?: string;
  }>();
  const shareDraft =
    !!eligible &&
    draftChoice?.projectId === eligible.id &&
    draftChoice.threadId === thread?.id;
  const [caseChoice, setCaseChoice] = useState<
    CaseSelection & { threadId?: string }
  >();
  const caseFiles = indexedCaseFiles(state.files, eligible?.id, true);
  // Keep an unavailable selection scoped. Only the user can widen it.
  const readFileView = useContext(FileViewContext);
  const focused = thread?.focusFileIds;
  const choice = useMemo(
    () =>
      caseChoice &&
      caseChoice.projectId === eligible?.id &&
      caseChoice.threadId === thread?.id
        ? caseChoice
        : eligible && focused?.length
          ? { projectId: eligible.id, threadId: thread?.id, fileIds: focused }
          : undefined,
    [caseChoice, eligible, thread?.id, focused]
  );
  const canSearchCase = !!eligible && !!window.ordinDiscovery?.list;
  const previousMaterial =
    mainChat && !choice?.fileIds.length && value.trim()
      ? priorReading(thread, value)
      : undefined;
  const withNotes =
    attachments.some(f => !!f.note) ||
    !!sourceOnlyPaste(value) ||
    !!previousMaterial;
  const notesOnly = withNotes && !choice;
  const wholeCase =
    canSearchCase && !notesOnly && (!choice || !!choice.wholeCase);
  const caseSharing =
    request && 'pending' in request ? request.caseSharing : undefined;
  const selectedFiles = (choice?.fileIds ?? []).filter(
    id =>
      caseFiles.some(file => file.id === id) ||
      (focused?.length === 1 &&
        focused[0] === id &&
        state.files.some(
          file =>
            file.projectId === eligible?.id &&
            file.id === id &&
            !!file.sourceStatus
        ))
  );
  const caseSearchOff = canSearchCase && !wholeCase && !selectedFiles.length;
  const showComposerContext =
    shareDraft ||
    selectedFiles.length > 0 ||
    (withNotes && wholeCase) ||
    caseSearchOff;
  const [dialog, setDialog] = useState<
    | 'rename'
    | 'history'
    | 'sources'
    | 'import'
    | 'files'
    | 'issue-scan'
    | 'draft'
    | 'prompts'
    | null
  >(null);
  const [sendError, setSendError] = useState('');
  const [suggestion, setSuggestion] = useState<{
    projectId: string;
    threadId?: string;
    ids: string[];
    notice?: string;
  }>();
  const proposed =
    suggestion?.projectId === eligible?.id &&
    suggestion?.threadId === thread?.id
      ? suggestion
      : undefined;
  const rememberSourceSelection = (ids: string[]) => {
    if (eligible)
      setSuggestion({
        projectId: eligible.id,
        threadId: thread?.id,
        ids,
        notice: proposed?.notice,
      });
  };
  const resumeImport = useRef<{ projectId: string; threadId?: string }>(
    undefined
  );
  const [renameValue, setRenameValue] = useState('');
  const [query, setQuery] = useState('');
  const showHistory = useCallback(() => {
    setQuery('');
    setDialog('history');
  }, []);
  useImperativeHandle(historyRef, () => showHistory, [showHistory]);
  const [announcement, setAnnouncement] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastMessage = useRef<HTMLLIElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [aboveLatest, setAboveLatest] = useState(false);
  useEffect(() => {
    const list = timeline.current;
    if (!active || !list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setAboveLatest(!nearLatest(list));
    });
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    return () => observer.disconnect();
  }, [active]);
  const lastThread = useRef<string>(undefined);
  const resumedExhibit = useRef<string>(undefined);
  const startingPrompt = useRef(false);
  const justCreated = useRef<string>(undefined);
  const focusInput = () => requestAnimationFrame(() => input.current?.focus());
  useEffect(() => {
    startingPrompt.current = false;
    if (route.id !== justCreated.current) {
      setDraftChoice(undefined);
      setCaseChoice(undefined);
      setSuggestion(undefined);
    }
    justCreated.current = undefined;
    setBlankInput('');
    setAnnouncement('');
    setSendError('');
    setDialog(null);
  }, [route.id, route.projectId, route.botId, route.prompt]);
  useEffect(() => {
    setDraftChoice(undefined);
    // Switching the chat model while typing must
    // never widen a selection of exhibits to the entire matter.
    setDialog(previous => (previous === 'sources' ? null : previous));
  }, [model.selection?.provider, model.selection?.model]);
  useEffect(() => {
    if (
      resumeImport.current &&
      eligible?.id === resumeImport.current.projectId &&
      thread?.id === resumeImport.current.threadId
    ) {
      resumeImport.current = undefined;
      setDialog('import');
    }
  }, [eligible?.id, thread?.id, route.projectId]);
  useEffect(() => {
    const key = JSON.stringify([thread?.id, route.resumeFileId, route.locator]);
    if (
      !dock ||
      !thread ||
      !eligible ||
      !route.resumeFileId ||
      resumedExhibit.current === key
    )
      return;
    const file = state.files.find(
      item =>
        item.id === route.resumeFileId &&
        item.projectId === eligible.id &&
        item.sourceStatus
    );
    if (!file) return;
    resumedExhibit.current = key;
    requestAnimationFrame(() => {
      if (
        timeline.current &&
        typeof eligible.lastExhibit?.scrollTop === 'number'
      )
        timeline.current.scrollTop = eligible.lastExhibit.scrollTop;
      dock.openDocument(file, route.locator ?? eligible.lastExhibit?.locator);
    });
  }, [dock, thread, eligible, route.resumeFileId, route.locator, state.files]);
  // Clean up previously saved replies for display and copy without changing
  // the saved record or concealing warnings on substantive answers.
  const visibleMessages = useMemo(
    () =>
      thread?.messages.map(message => {
        if (message.role !== 'assistant' || !message.model) return message;
        const text = cleanCitationAside(message.text);
        if (
          !message.sourceCoverage?.caseReview &&
          !message.workProducts?.length &&
          !message.researchSources?.length &&
          isConversationalReply(text)
        )
          return {
            ...message,
            text,
            sourceCoverage: undefined,
            sources: undefined,
            suggestedResearch: undefined,
          };
        return text === message.text ? message : { ...message, text };
      }),
    [thread?.messages]
  );
  const pendingAt = (position: number) =>
    background
      .filter(
        child =>
          Math.min(
            child.taskPosition ?? Infinity,
            visibleMessages?.length ?? 0
          ) === position
      )
      .map(child => (
        <BackgroundTask
          key={child.id}
          child={child}
          name="Deep analysis"
          sharing={<SharingDialog thread={child} />}
          update={update}
        />
      ));
  const newest = thread?.messages.at(-1)?.id;
  // The reply that was already there when this chat was opened is not shown
  // again in the side pane; a reply that arrives while it is open is.
  const previousResponse = useRef({ thread: thread?.id, newest });
  const locating = useRef<AbortController | null>(null);
  useEffect(() => () => locating.current?.abort(), [thread?.id, newest]);
  useEffect(() => {
    const previous = previousResponse.current;
    previousResponse.current = { thread: thread?.id, newest };
    if (
      !mainChat ||
      projectId ||
      !thread ||
      !dock?.openQuick ||
      thread.id !== previous.thread ||
      !newest ||
      previous.newest === newest
    )
      return;
    const reply = thread.messages.at(-1);
    const prompt = thread.messages.at(-2);
    if (reply?.role !== 'assistant' || prompt?.role !== 'user') return;
    const controller = new AbortController();
    locating.current = controller;
    void answerTarget(
      prompt.text,
      reply.text,
      quickSources(thread),
      dock.activeQuickId,
      controller.signal
    )
      .then(target => {
        if (target && !controller.signal.aborted) applyViewer(target, dock);
      })
      .catch(() => {
        // Locating a cited moment is optional. Keep the written answer intact
        // if the saved reading has been removed or the chat was switched.
      });
  }, [thread, newest, dock, mainChat, projectId]);
  const answerSeen = useRef<{ thread?: string; newest?: string }>({});
  if (answerSeen.current.thread !== thread?.id)
    answerSeen.current = { thread: thread?.id, newest };
  useLayoutEffect(() => {
    const list = timeline.current;
    if (list && (follow.current || lastThread.current !== thread?.id)) {
      const last = lastMessage.current;
      list.scrollTop =
        !background.length && last && last.offsetHeight > list.clientHeight
          ? last.offsetTop
          : list.scrollHeight;
    }
    setAboveLatest(!!list && !nearLatest(list));
    lastThread.current = thread?.id;
  }, [thread?.id, newest, pending, background.length]);

  const keepUploadDraft = useRef(false);
  const change = useCallback(
    (apply: (previous: Thread, now: number) => Thread) => {
      const now = Date.now();
      const id = thread?.id ?? crypto.randomUUID();
      const empty: Thread = {
        id,
        title: 'Untitled draft',
        draft: '',
        messages: [],
        attachments: [],
        projectId,
        botId,
        modelOverride: model.selectedOverride,
        ...(selectedFiles.length && !wholeCase
          ? { focusFileIds: selectedFiles }
          : {}),
        updatedAt: now,
      };
      const initial =
        thread ?? (value ? editThread(empty, { draft: value }, now) : empty);
      const next = apply(initial, now);
      if (
        !keepUploadDraft.current &&
        !pending &&
        !background.length &&
        !hasContent(next)
      ) {
        setBlankInput(next.draft);
        if (thread) {
          discardEmptyChat(update, id);
          navigate({ section: 'assistant', projectId, botId });
        }
        return;
      }
      update(previous => {
        const current = previous.threads.find(item => item.id === id);
        return {
          ...previous,
          threads: current
            ? previous.threads.map(item =>
                item.id === id ? apply(item, now) : item
              )
            : [next, ...previous.threads],
        };
      });
      if (!thread) {
        justCreated.current = id;
        if (eligible && shareDraft)
          setDraftChoice({ projectId: eligible.id, threadId: id });
        if (eligible && choice)
          setCaseChoice({
            projectId: eligible.id,
            threadId: id,
            fileIds: selectedFiles,
            wholeCase: wholeCase ? true : undefined,
          });
        navigate({ section: 'assistant', id, projectId, botId });
      }
      return next;
    },
    [
      thread,
      projectId,
      botId,
      model.selectedOverride,
      value,
      pending,
      background.length,
      update,
      navigate,
      eligible,
      shareDraft,
      selectedFiles,
      wholeCase,
      choice,
    ]
  );
  const edit = (draft: string) =>
    change((current, now) => editThread(current, { draft }, now));
  const [oversize, offerImport] = useState<File[]>();
  const importing = useRef<File[] | undefined>(undefined);
  const quick = !projectId && !botId && !sourcePane;
  const transfers = useQuickUploads(quick, route.id, justCreated, merge => {
    change((current, now) =>
      editThread(current, { attachments: merge(current.attachments) }, now)
    );
  });
  useLayoutEffect(() => {
    keepUploadDraft.current = transfers.reading;
  }, [transfers.reading]);
  const [caseReading, setReading] = useState(false);
  const reading = caseReading || transfers.reading;
  const upload = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    offerImport(undefined);
    importing.current = undefined;
    setReading(false);
    return () => {
      upload.current?.abort();
      upload.current = undefined;
    };
  }, [projectId, botId, route.id]);
  const attach = (files: FileList | null) => {
    readAttachments(files).catch(() =>
      setSendError(
        'Ordin could not attach the selected files. Please try again.'
      )
    );
  };
  const readAttachments = async (files: FileList | null) => {
    if (!files?.length) return;
    const selected = Array.from(files);
    let added: Attachment[];
    if (upload.current || formerAgent) return;
    setSendError('');
    offerImport(undefined);
    if (quick) {
      transfers.add(selected);
      focusInput();
      return;
    }
    const controller = new AbortController();
    upload.current = controller;
    setReading(true);
    try {
      added = await readNotes(selected, attachments, controller.signal);
      if (controller.signal.aborted) return;
      if (!focused?.length) setCaseChoice(undefined);
      setSendError('');
    } catch (e) {
      if (controller.signal.aborted) return;
      if (
        eligible &&
        !sourcePane &&
        window.ordinDiscovery?.importSelection &&
        e instanceof Error &&
        /use import case files for (?:larger|longer)/i.test(e.message)
      ) {
        offerImport(selected);
        setSendError(
          'These files are too large to attach to one question. Add them to ' +
            eligible.name +
            ' instead, and Ordin will keep them and read them.'
        );
      } else
        setSendError(
          e instanceof Error ? e.message : 'Ordin could not read that file.'
        );
      return;
    } finally {
      if (upload.current === controller) {
        upload.current = undefined;
        setReading(false);
      }
    }
    change((current, now) =>
      editThread(
        current,
        { attachments: [...current.attachments, ...added] },
        now
      )
    );
    focusInput();
  };
  const save = () => {
    if (!value.trim() && !attachments.length) return;
    transfers.reset();
    const messageId = crypto.randomUUID();
    change((current, now) => savePrompt(current, messageId, now));
    setCaseChoice(undefined);
    setAnnouncement('Prompt saved to this device.');
    requestAnimationFrame(() => {
      lastMessage.current?.scrollIntoView({ block: 'nearest' });
      input.current?.focus();
    });
  };
  function restoreAutomaticSearch() {
    setCaseChoice(undefined);
    if (withNotes && eligible) {
      setCaseChoice({
        projectId: eligible.id,
        threadId: thread?.id,
        fileIds: [],
        wholeCase: true,
      });
    } else if (thread?.focusFileIds?.length && !sourcePane) {
      update(previous => ({
        ...previous,
        threads: previous.threads.map(item =>
          item.id === thread.id
            ? { ...item, focusFileIds: undefined, updatedAt: Date.now() }
            : item
        ),
      }));
    } else if (eligible && sourcePane)
      setCaseChoice({
        projectId: eligible.id,
        threadId: thread?.id,
        fileIds: [],
        wholeCase: true,
      });
    focusInput();
  }
  function openBranch(next: Thread) {
    update(previous => ({
      ...previous,
      threads: [next, ...previous.threads],
    }));
    navigate({
      section: 'assistant',
      id: next.id,
      projectId: next.projectId,
      botId: next.botId,
    });
    focusInput();
  }
  function forkAt(index: number, now: number) {
    if (!thread || pending) return;
    const next = branchThread(thread, index, now);
    if (next) openBranch(next);
  }
  const failed = request && 'error' in request ? request : undefined;
  const retrying = useRef<string | undefined>(undefined);
  const newerDraft =
    !!thread && !!value.trim() && value.trim() !== failed?.prompt?.trim();
  const retryAsBranch = newerDraft && !sourcePane && !embedded;
  // "Try again" puts the failed question back in the composer if it was
  // changed, then sends it once the composer holds it.
  const retry = () => {
    const prompt = failed?.prompt;
    if (!prompt || value.trim() === prompt.trim()) {
      submit();
      return;
    }
    if (thread && retryAsBranch) {
      openBranch(retryBranch(thread, prompt, failed?.attachments ?? []));
      return;
    }
    retrying.current = thread?.id;
    change((current, now) => editThread(current, { draft: prompt }, now));
  };
  useEffect(() => {
    if (
      !retrying.current ||
      retrying.current !== thread?.id ||
      value.trim() !== failed?.prompt?.trim()
    )
      return;
    retrying.current = undefined;
    submit();
  });
  const submit = (confirmRecording = false) => {
    if (formerAgent || reading || pending) return;
    if (
      confirmRecording &&
      (!thread?.messages.at(-1)?.recordingSuggestion ||
        value.trim() ||
        attachments.length ||
        shareDraft)
    )
      return;
    if (requestedView && dock && thread) {
      const response = applyViewer(requestedView, dock);
      if (requestedView.local) {
        setSendError('');
        follow.current = true;
        const questionId = crypto.randomUUID();
        const responseId = crypto.randomUUID();
        change((current, now) =>
          editThread(
            current,
            {
              draft: '',
              attachments: [],
              messages: [
                ...current.messages,
                {
                  id: questionId,
                  role: 'user',
                  text: value.trim(),
                  attachments: current.attachments,
                },
                {
                  id: responseId,
                  role: 'assistant',
                  text: response,
                  ...(requestedView.playback === 'play' &&
                  requestedView.at !== undefined &&
                  requestedView.until !== undefined &&
                  requestedView.files.length === 1
                    ? {
                        playback: {
                          fileId: requestedView.files[0].id,
                          start: requestedView.at,
                          end: requestedView.until,
                        },
                      }
                    : {}),
                  attachments: [],
                },
              ],
            },
            now
          )
        );
        return;
      }
    }
    if (withNotes && !model.selection && !model.loading) {
      setSendError(
        'Connect an AI service in Settings so Ordin can read attached files.'
      );
      return;
    }
    setSendError('');
    if (pending) return;
    if (/^\/browser\b/i.test(promptText)) {
      setSendError('Attach a file or choose case sources to analyze.');
      return;
    }
    const previousTurn =
      backgroundJob && (!choice || wholeCase) && !notesOnly
        ? previousAssignmentTurn(thread)
        : undefined;
    if (model.loading && !localReply) return;
    const caseSearch = wholeCase || selectedFiles.length > 0;
    if (!model.selection && !caseSearch && !localReply) {
      if (delegate) {
        setSendError('Connect an AI service in Settings to do this.');
        return;
      }
      save();
      return;
    }
    const bridge = window.ordinModels;
    if (
      (!bridge && !caseSearch && !localReply) ||
      (!confirmRecording && !value.trim()) ||
      (!thread && startingPrompt.current)
    )
      return;
    // A workflow can prefill a prompt before the user types in it.
    const current = thread ?? change(previous => previous);
    if (!current) return;
    transfers.reset();
    if (!thread) startingPrompt.current = true;
    follow.current = true;
    const context = selectProjectDraft(eligible, current.projectId, shareDraft);
    const caseSelection =
      eligible && (wholeCase || selectedFiles.length)
        ? {
            projectId: eligible.id,
            fileIds: selectedFiles,
            ...(wholeCase ? { wholeCase: true as const } : {}),
          }
        : undefined;
    setDraftChoice(undefined);
    setCaseChoice(undefined);
    const job = delegate
      ? startTask(current, delegate.id, promptText, update)
      : undefined;
    if (backgroundJob) focusInput();
    sendThread(
      confirmRecording
        ? { ...current, draft: 'Use this recording' }
        : (job?.target ?? current),
      model.selection,
      bridge,
      job?.relay ?? update,
      {
        ...context,
        caseSelection,
        projectSourceCounts: caseSelection ? currentCoverage.counts : undefined,
        agentState: state,
        discoveryState: !sourcePane && !job && wholeCase ? state : undefined,
        previousMaterial,
        omitHistory:
          eligible && (caseSearchOff || notesOnly) ? true : undefined,
        memory: { lessons: state.lessons, learningOff: !!state.learningOff },
        project: eligible,
        projectFiles,
        fileView: sourcePane && !job ? readFileView?.() : undefined,
        mainThread:
          previousTurn ??
          (current.contextThreadId
            ? state.threads.find(
                item =>
                  item.id === current.contextThreadId &&
                  item.projectId === current.projectId
              )
            : undefined),
        openSource: (file, locator, autoplay) => {
          if (backgroundJob || !dock || file.projectId !== eligible?.id)
            return false;
          dock.openDocument(
            file,
            locator,
            autoplay ? { excerpt: '', autoplay } : undefined
          );
          return true;
        },
        sharingApproved:
          state.projects.find(item => item.id === current.projectId)
            ?.alwaysShareWithAssistant === true,
      }
    ).catch(() => {
      setAnnouncement('Unable to send the prompt. Please try again.');
    });
  };

  const context = (id?: string) => {
    setDraftChoice(undefined);
    setCaseChoice(undefined);
    if (id !== projectId)
      navigate({
        section: 'assistant',
        projectId: id,
      });
  };
  const newThread = () => {
    transfers.reset();
    setBlankInput('');
    setDraftChoice(undefined);
    setCaseChoice(undefined);
    navigate({ section: 'assistant', projectId, botId });
    focusInput();
  };
  const removeChat = (id: string) => {
    deleteChat(update, id, state.threads);
    if (thread?.id === id) {
      setDialog(null);
      newThread();
    }
  };
  const projectChats = state.threads.filter(
    item =>
      item.projectId === projectId && item.botId === botId && !item.taskFrom
  );
  const eligibleId = eligible?.id;
  const projectFiles = useMemo(
    () =>
      eligibleId
        ? state.files.filter(file => file.projectId === eligibleId)
        : [],
    [eligibleId, state.files]
  );
  const currentCoverage = useMemo(
    () => ({
      counts: projectSourceCounts(projectFiles),
      searchable: new Map(
        projectFiles.filter(fullySearchable).map(file => [file.id, file.name])
      ),
    }),
    [projectFiles]
  );
  const history = projectChats
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter(item =>
      item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())
    );
  const currentLabel =
    active && thread?.title.trim() ? thread.title : 'Ask Ordin';
  const modelLabel = model.selection
    ? shortModelName(model.selection.model)
    : model.selectedOverride
      ? 'not available'
      : 'choose one';
  const modelAnchor = useRef<HTMLSpanElement>(null);
  // Open the answer's list of sources and bring it into view.
  const showSources = (from: HTMLElement) => {
    const list = from
      .closest('li')
      ?.querySelector<HTMLDetailsElement>('details.ordin-reply-sources');
    if (!list) return;
    list.open = true;
    list.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    list.querySelector<HTMLElement>('summary')?.focus();
  };
  const pick = (prompt: string) => {
    edit(prompt);
    focusInput();
  };

  const composerContext = showComposerContext && (
    <div className="ordin-assistant-composer-context">
      {withNotes && wholeCase && (
        <button
          type="button"
          className="ordin-composer-chip"
          title="Stop looking in the case files for this question"
          onClick={() => setCaseChoice(undefined)}
        >
          <AllDocsIcon aria-hidden="true" />
          Also looking in the case files
          <CloseIcon aria-hidden="true" />
        </button>
      )}
      {shareDraft && (
        <button
          type="button"
          className="ordin-composer-chip"
          onClick={() => setDialog('draft')}
        >
          <PageIcon aria-hidden="true" />
          Case draft included
        </button>
      )}
      {selectedFiles.length > 0 && (
        <button
          type="button"
          className="ordin-composer-chip"
          title="Change which files Ordin looks in"
          onClick={() => setDialog('sources')}
        >
          <AllDocsIcon aria-hidden="true" />
          {sourcePane && selectedFiles.length === 1
            ? 'Looking only in this file'
            : `Looking only in ${selectedFiles.length} ${selectedFiles.length === 1 ? 'chosen file' : 'chosen files'}`}
        </button>
      )}
      {caseSearchOff && (
        <button
          type="button"
          className="ordin-composer-chip"
          data-tone={withNotes ? undefined : 'warning'}
          aria-label={
            withNotes
              ? 'Include case files'
              : 'Case search off. Restore automatic case search'
          }
          title="Look in the case files again"
          onClick={restoreAutomaticSearch}
        >
          <SearchIcon aria-hidden="true" />
          {withNotes
            ? 'Also look in the case files'
            : focused?.length && !caseChoice
              ? 'The chosen files are not available. Look in all case files'
              : 'Not looking in the case files. Turn back on'}
        </button>
      )}
    </div>
  );
  const question = (
    text: string,
    files: Attachment[],
    extra?: { saved?: boolean; draft?: boolean; actions?: ReactNode }
  ) => (
    <>
      <span
        className="ordin-assistant-message-author"
        data-saved={extra?.saved || undefined}
      >
        {extra?.saved ? 'Saved prompt' : 'You'}
      </span>
      <div className="oc-bubble">
        {text && <p>{text}</p>}
        <AttachmentList files={files} originals={projectFiles} />
        {extra?.draft && <small>Sent with the case draft</small>}
      </div>
      {extra?.actions}
    </>
  );
  return (
    <section
      className="ordin-assistant"
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={e => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        if (!formerAgent) attach(e.dataTransfer.files);
      }}
      data-embedded={embedded || undefined}
      data-source-pane={sourcePane || undefined}
      aria-label={embedded ? 'Project assistant' : 'Assistant'}
      onKeyDown={event => {
        // Esc stops a running turn, like the Stop button. Keys from dialogs
        // and menus (portaled outside this section) keep their own meaning.
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          !pending ||
          caseSharing ||
          !thread ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        stopThread(thread.id);
        focusInput();
      }}
    >
      {!sourcePane && (
        <ChatHeader
          caseName={eligible?.name}
          title={currentLabel}
          archived={formerAgent}
          canManage={!!thread}
          canScan={!!eligible && !embedded}
          onBack={() => navigate({ section: 'assistant', projectId })}
          onCaseFiles={() => setDialog('files')}
          onBrief={
            eligible && !embedded
              ? () =>
                  navigate({
                    section: 'projects',
                    id: 'review',
                    projectId: eligible.id,
                    tab: 'brief',
                  })
              : undefined
          }
          onHistory={showHistory}
          onRename={() => {
            if (!thread) return;
            setRenameValue(thread.title);
            setDialog('rename');
          }}
          onDelete={() => thread && removeChat(thread.id)}
          onIssueScan={() => setDialog('issue-scan')}
          onNew={newThread}
        />
      )}
      <div className="ordin-assistant-body" data-active={active || undefined}>
        {active && (
          <div
            className="ordin-assistant-scroll"
            tabIndex={0}
            ref={timeline}
            onScroll={event => {
              const el = event.currentTarget;
              follow.current = nearLatest(el);
              setAboveLatest(!follow.current);
            }}
          >
            <ol className="ordin-assistant-messages" aria-label="Conversation">
              {visibleMessages?.map((message, index) => (
                <Fragment key={message.id}>
                  {pendingAt(index)}
                  <li
                    data-role={
                      message.role === 'assistant' ? 'assistant' : 'user'
                    }
                    ref={
                      !pending && index === visibleMessages.length - 1
                        ? lastMessage
                        : undefined
                    }
                  >
                    {message.role === 'assistant' ? (
                      <>
                        <span className="ordin-assistant-sr-only">
                          {message.agentResearch
                            ? 'Research reply'
                            : message.researchNotice && !message.model
                              ? (subscriptionSource(message) ?? 'Public') +
                                ' research'
                              : 'Assistant reply'}
                        </span>
                        <span className="oc-answer-by" aria-hidden="true">
                          <OrdinMark /> Ordin
                        </span>
                        <ReplyOrigin message={message} />
                        <CitationView
                          replyText={message.text}
                          checkCaseCitations={
                            !!message.model &&
                            !!message.sourceCoverage &&
                            !message.agentResearch
                          }
                          checkCaseReview={
                            !!message.model &&
                            !!message.sourceCoverage?.caseReview
                          }
                          displayEvidence={message.displayEvidence === true}
                          displayRequest={message.displayRequest}
                          mediaInPane
                          autoShow={
                            message.id === newest &&
                            newest !== answerSeen.current.newest
                          }
                          sources={
                            message.sources?.every(
                              source => source.projectId === projectId
                            )
                              ? message.sources
                              : undefined
                          }
                          authorities={message.researchSources}
                          researchSupport={message.researchSupport}
                          worksheet={
                            eligible
                              ? {
                                  project: eligible,
                                  files: state.files,
                                  update,
                                }
                              : undefined
                          }
                        >
                          <ReplyContent text={message.text} />
                          {message.transcriptFiles &&
                            message.sources
                              ?.filter(
                                file =>
                                  file.projectId === projectId &&
                                  file.filenameMatch
                              )
                              .map(file => (
                                <TranscriptCard
                                  key={file.projectId + file.sourceId}
                                  file={file}
                                  initial={
                                    message.id === newest &&
                                    message.sources?.length === 1
                                  }
                                />
                              ))}
                          {message.serviceNotice &&
                            !(
                              message.agentResearch &&
                              message.workProducts?.length &&
                              message.serviceNotice ===
                                'The editable research memo includes supporting passages and source links for review.'
                            ) && (
                              <p className="ordin-service-notice" role="note">
                                <InformationIcon aria-hidden="true" />
                                <span>{message.serviceNotice}</span>
                              </p>
                            )}
                          {message.workProducts?.map(work => (
                            <WorkCard
                              key={work.id + ':' + work.updatedAt}
                              projectId={
                                projectId ??
                                (thread && formerAgent
                                  ? standaloneWorkId(thread.id)
                                  : GENERAL_WORK_ID)
                              }
                              work={work}
                            />
                          ))}
                          <AnswerDetails
                            message={message}
                            current={currentCoverage}
                          />
                          {!!message.learned?.length && (
                            <LearnedNotice
                              notes={message.learned}
                              onOpenMemory={() =>
                                navigate({ section: 'settings', id: 'memory' })
                              }
                              onUndo={() => {
                                const ids = new Set(
                                  message.learned?.map(note => note.id)
                                );
                                update(previous => ({
                                  ...previous,
                                  lessons: previous.lessons?.filter(
                                    lesson => !ids.has(lesson.id)
                                  ),
                                  threads: previous.threads.map(item =>
                                    item.id === thread?.id
                                      ? {
                                          ...item,
                                          messages: item.messages.map(entry =>
                                            entry.id === message.id
                                              ? {
                                                  ...entry,
                                                  learned: undefined,
                                                }
                                              : entry
                                          ),
                                        }
                                      : item
                                  ),
                                }));
                              }}
                            />
                          )}
                        </CitationView>
                        {message.recordingSuggestion &&
                          !message.model &&
                          message.id === newest &&
                          message.contextProjectId === projectId &&
                          projectId &&
                          !sourcePane &&
                          message.sources?.length === 1 &&
                          message.sources[0].projectId === projectId &&
                          message.sources[0].filenameMatch &&
                          (wholeCase ||
                            selectedFiles.includes(
                              message.sources[0].sourceId
                            )) &&
                          !shareDraft &&
                          !value.trim() &&
                          !attachments.length && (
                            <button
                              type="button"
                              className="ordin-reply-action-button"
                              disabled={pending || reading || model.loading}
                              onClick={() => submit(true)}
                            >
                              Use this recording
                            </button>
                          )}
                        <AttachmentList
                          files={message.attachments}
                          originals={projectFiles}
                        />
                        {message.includedProjectDraft && (
                          <small>Sent with the case draft</small>
                        )}
                        {message.text.trim() &&
                          !message.learned?.length &&
                          !recallPreferences(
                            thread?.messages[index - 1]?.text ?? ''
                          ) && (
                            <div className="ordin-reply-actions">
                              <CopyReply text={message.text} />
                              {!!(
                                message.sources?.length ||
                                message.researchSources?.length
                              ) && (
                                <button
                                  type="button"
                                  className="ordin-reply-action-button"
                                  aria-label="Show the sources for this answer"
                                  onClick={event =>
                                    showSources(event.currentTarget)
                                  }
                                >
                                  <AllDocsIcon aria-hidden="true" />
                                  <span aria-hidden="true">Sources</span>
                                </button>
                              )}
                              {eligible &&
                                thread &&
                                !isConversationalReply(message.text) && (
                                  <ApplyReplyToDraft
                                    project={eligible}
                                    threadId={thread.id}
                                    message={message}
                                    update={update}
                                  />
                                )}
                              {!formerAgent && !sourcePane && !embedded && (
                                <Menu
                                  contentOptions={{
                                    align: 'start',
                                    'aria-label': 'More',
                                  }}
                                  items={
                                    <MenuItem
                                      prefixIcon={<PlusIcon />}
                                      disabled={pending}
                                      onSelect={() => forkAt(index, Date.now())}
                                    >
                                      Start a new chat from this answer
                                    </MenuItem>
                                  }
                                >
                                  <button
                                    type="button"
                                    className="ordin-reply-action-button"
                                    aria-label="More for this answer"
                                  >
                                    <MoreHorizontalIcon aria-hidden="true" />
                                    <span aria-hidden="true">More</span>
                                  </button>
                                </Menu>
                              )}
                            </div>
                          )}
                      </>
                    ) : (
                      question(message.text, message.attachments, {
                        saved: message.role !== 'user',
                        draft: message.includedProjectDraft,
                        actions: message.role === 'user' &&
                          !formerAgent &&
                          !sourcePane &&
                          !embedded && (
                            <div className="ordin-reply-actions">
                              <button
                                type="button"
                                className="ordin-reply-action-button"
                                disabled={pending}
                                title="Opens a new chat with this question so you can change it"
                                onClick={() => forkAt(index, Date.now())}
                              >
                                <EditIcon aria-hidden="true" />
                                Edit and ask again
                              </button>
                            </div>
                          ),
                      })
                    )}
                  </li>
                </Fragment>
              ))}
              {pendingAt(visibleMessages?.length ?? 0)}
              {failed?.prompt && (
                <li data-role="user" data-failed>
                  {question(failed.prompt, failed.attachments ?? [])}
                </li>
              )}
              {pending && (
                <li data-role="user">
                  {question(request.prompt, request.attachments, {
                    draft: request.includedProjectDraft,
                  })}
                </li>
              )}
            </ol>
            {pending && (
              <ThinkingState
                turn={request.cancel}
                activity={request.activity ?? 'Preparing a reply…'}
                awaitingReview={!!caseSharing}
              />
            )}
          </div>
        )}
        {active && aboveLatest && (
          <div className="oc-jump">
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              onClick={() => {
                const list = timeline.current;
                if (!list) return;
                list.scrollTop = list.scrollHeight;
                follow.current = true;
                setAboveLatest(false);
                list.focus({ preventScroll: true });
              }}
            >
              <ArrowDownSmallIcon aria-hidden="true" /> Latest message
            </button>
          </div>
        )}
        {formerAgent ? (
          <div className="ordin-assistant-dock">
            <p className="oc-note">
              <InformationIcon aria-hidden="true" />
              <span>
                This chat is archived and read-only. Start a new chat to ask
                more.
              </span>
            </p>
            {thread?.draft && (
              <p className="oc-note">Unsent draft — {thread.draft}</p>
            )}
          </div>
        ) : (
          <div className="ordin-assistant-dock">
            {!active && sourcePane && (
              <p className="ordin-source-chat-hint">
                Ask about{' '}
                <strong>
                  {projectFiles.find(
                    file => file.id === thread?.focusFileIds?.[0]
                  )?.name ?? 'this file'}
                </strong>
                . Ordin answers from this file, can look at it again, and knows
                what you asked in the main chat.
              </p>
            )}
            {!active && !sourcePane && (
              <StartIntro
                project={eligible}
                fileCount={projectFiles.length}
                needsProvider={needsProvider}
                onOpenCases={() => navigate({ section: 'projects' })}
                onAddFiles={() => {
                  setSuggestion(undefined);
                  importing.current = undefined;
                  setDialog('import');
                }}
              />
            )}
            <div
              className="ordin-assistant-composer"
              data-pending={pending || undefined}
            >
              {previousMaterial && (
                <div className="oc-composer-note">
                  Using{' '}
                  {previousMaterial.notes.length > 2
                    ? previousMaterial.notes.length + ' earlier files'
                    : previousMaterial.notes.map(f => f.name).join(', ') ||
                      'the pasted excerpt'}{' '}
                  from this chat
                </div>
              )}
              {quick && (
                <QuickUploads
                  uploads={transfers}
                  ready={composerAttachments.length}
                />
              )}
              <AttachmentList
                originals={projectFiles}
                files={composerAttachments}
                onRemove={id => {
                  // A retry must not resurrect an attachment the user removed.
                  if (thread && failed?.attachments?.some(f => f.id === id))
                    stopThread(thread.id, true);
                  change((current, now) =>
                    editThread(
                      current,
                      {
                        attachments: current.attachments.filter(
                          file => file.id !== id
                        ),
                      },
                      now
                    )
                  );
                }}
              />
              <textarea
                ref={input}
                aria-label="Draft prompt"
                placeholder={
                  pending
                    ? 'Type your next question while Ordin works…'
                    : needsProvider
                      ? wholeCase
                        ? 'Search case files for a name or phrase…'
                        : 'Choose Connect OpenAI below and add your key to start getting answers.'
                      : active
                        ? 'Ask a follow-up question…'
                        : sourcePane
                          ? 'Type your question about this file…'
                          : 'Type your question here…'
                }
                value={composerValue}
                rows={active || sourcePane ? 1 : 3}
                readOnly={caseReading}
                onPaste={e => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault();
                    attach(e.clipboardData.files);
                  } else if (quick) {
                    const text = e.clipboardData.getData('text/plain');
                    if (text.length >= pastedTextThreshold) {
                      e.preventDefault();
                      setSendError('');
                      transfers.paste(text);
                    }
                  }
                }}
                onChange={event => {
                  setSendError('');
                  const draft = event.target.value;
                  // Some editors insert large blocks without a paste event.
                  if (quick && draft.length >= pastedTextThreshold) {
                    if (
                      composerValue &&
                      draft.startsWith(composerValue) &&
                      draft.length - composerValue.length >= pastedTextThreshold
                    ) {
                      transfers.paste(draft.slice(composerValue.length));
                    } else {
                      transfers.paste(draft);
                      if (composerValue) {
                        keepUploadDraft.current = true;
                        edit('');
                      }
                    }
                    return;
                  }
                  edit(draft);
                }}
                onKeyDown={event => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.altKey &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229
                  ) {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
              <SlashActions
                value={composerValue}
                actions={state.quickActions}
                onApply={edit}
                inputRef={input}
              />
              {composerContext}
              <div className="ordin-assistant-composer-tools">
                <input
                  ref={fileInput}
                  hidden
                  type="file"
                  multiple
                  accept={agentAttachmentAccept}
                  aria-label="Attach files"
                  onChange={event => {
                    attach(event.target.files);
                    event.target.value = '';
                  }}
                />
                {caseReading ? (
                  <span className="oc-reading" role="status">
                    <span className="o-spinner" aria-hidden="true" />
                    Reading the attached file…
                    <button
                      type="button"
                      className="o-btn"
                      data-size="sm"
                      onClick={() => upload.current?.abort()}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <>
                    <Menu
                      contentOptions={{
                        align: 'start',
                        'aria-label': 'Add to message',
                      }}
                      items={
                        <>
                          <MenuItem
                            prefixIcon={<AttachmentIcon />}
                            onSelect={() => fileInput.current?.click()}
                          >
                            <span>
                              {quick
                                ? 'Attach files to this chat'
                                : 'Attach a file to this question'}
                              <small className="ordin-attachment-hint">
                                {quick
                                  ? 'Keep originals and readings with this chat.'
                                  : 'Ordin reads it for this chat only.'}
                              </small>
                            </span>
                          </MenuItem>
                          <MenuItem
                            prefixIcon={<ImportIcon />}
                            onSelect={() => {
                              setSuggestion(undefined);
                              importing.current = undefined;
                              setDialog('import');
                            }}
                          >
                            <span>
                              {eligible
                                ? 'Add files to this case'
                                : 'Add files to a case'}
                              <small className="ordin-attachment-hint">
                                Ordin keeps them with the case and reads them.
                              </small>
                            </span>
                          </MenuItem>
                        </>
                      }
                    >
                      <button
                        type="button"
                        className="o-btn ordin-assistant-add"
                        data-variant="ghost"
                        aria-label="Add to message"
                        title="Attach a file or add files to the case"
                      >
                        <AttachmentIcon aria-hidden="true" />
                        Attach
                      </button>
                    </Menu>
                    <Menu
                      contentOptions={{
                        align: 'start',
                        'aria-label': 'Options',
                      }}
                      items={
                        <>
                          {!pending && !needsProvider && (
                            <MenuItem
                              prefixIcon={<SettingsIcon />}
                              onSelect={() =>
                                // The model list opens from its own button,
                                // which sits out of sight beside Options.
                                window.setTimeout(
                                  () =>
                                    modelAnchor.current
                                      ?.querySelector('button')
                                      ?.click(),
                                  80
                                )
                              }
                            >
                              AI model: {modelLabel}
                            </MenuItem>
                          )}
                          {eligible && model.selection && (
                            <MenuItem
                              prefixIcon={<FilterIcon />}
                              onSelect={() => setDialog('sources')}
                            >
                              Choose which files to look in
                            </MenuItem>
                          )}
                          {canSearchCase && !wholeCase && (
                            <MenuItem
                              prefixIcon={<SearchIcon />}
                              onSelect={restoreAutomaticSearch}
                            >
                              Look in all case files
                            </MenuItem>
                          )}
                          {canSearchCase && !caseSearchOff && (
                            <MenuItem
                              prefixIcon={<BanIcon />}
                              onSelect={() => {
                                setCaseChoice({
                                  projectId: eligible.id,
                                  threadId: thread?.id,
                                  fileIds: [],
                                });
                                focusInput();
                              }}
                            >
                              Don’t look in the case files this time
                            </MenuItem>
                          )}
                          {eligible && (
                            <MenuItem
                              prefixIcon={<PageIcon />}
                              onSelect={() => setDialog('draft')}
                            >
                              Case draft
                            </MenuItem>
                          )}
                          <MenuItem
                            prefixIcon={<EditIcon />}
                            onSelect={() => setDialog('prompts')}
                          >
                            Saved questions
                          </MenuItem>
                          {!embedded && !projectLocked && (
                            <>
                              <div
                                role="separator"
                                className="ordin-menu-separator"
                              />
                              <ContextChoices
                                options={state.projects}
                                value={projectId}
                                onChange={id => context(id)}
                              />
                            </>
                          )}
                        </>
                      }
                    >
                      <button
                        type="button"
                        className="o-btn oc-options"
                        data-variant="ghost"
                        title="AI model, which files to look in, saved questions"
                      >
                        <SettingsIcon aria-hidden="true" />
                        Options
                      </button>
                    </Menu>
                    <span className="oc-model-anchor" ref={modelAnchor}>
                      {!pending && !needsProvider && (
                        <ChatModelPicker
                          model={model}
                          onSettings={() =>
                            navigate({
                              section: 'settings',
                              id: 'models',
                              details: true,
                            })
                          }
                        />
                      )}
                    </span>
                  </>
                )}
                <div className="ordin-assistant-delivery">
                  {!pending && (model.selection || canSend) && (
                    <span className="oc-send-hint" aria-hidden="true">
                      <kbd>Enter</kbd> to send
                    </span>
                  )}
                  {pending ? (
                    <button
                      type="button"
                      className="o-btn ordin-assistant-send"
                      data-variant="primary"
                      data-size="sm"
                      data-stop
                      aria-label={stopLabel}
                      title={stopLabel + ' (Esc)'}
                      onClick={() => {
                        if (thread) stopThread(thread.id);
                        focusInput();
                      }}
                    >
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <rect
                          x="3.5"
                          y="3.5"
                          width="9"
                          height="9"
                          rx="1.5"
                          fill="currentColor"
                        />
                      </svg>
                      Stop
                    </button>
                  ) : model.selection || canSend ? (
                    <button
                      type="button"
                      className="o-btn ordin-assistant-send"
                      data-variant="primary"
                      data-size="sm"
                      title="Send your question (Enter)"
                      disabled={
                        reading || (!canSend && model.loading) || !value.trim()
                      }
                      onClick={() => submit()}
                    >
                      Ask
                      <ArrowDownSmallIcon
                        className="oc-send-arrow"
                        aria-hidden="true"
                      />
                    </button>
                  ) : (
                    <>
                      {(!needsProvider ||
                        wholeCase ||
                        value.trim() ||
                        attachments.length > 0) && (
                        <button
                          type="button"
                          className="o-btn ordin-assistant-save"
                          data-variant={
                            needsProvider && !wholeCase ? undefined : 'primary'
                          }
                          data-size="sm"
                          disabled={
                            reading ||
                            model.loading ||
                            (!value.trim() &&
                              (wholeCase || !attachments.length))
                          }
                          onClick={() => submit()}
                        >
                          {wholeCase ? (
                            <SearchIcon aria-hidden="true" />
                          ) : (
                            <SaveIcon aria-hidden="true" />
                          )}
                          {wholeCase ? 'Search case' : 'Save prompt'}
                        </button>
                      )}
                      {needsProvider && !wholeCase && (
                        <button
                          type="button"
                          className="o-btn ordin-assistant-save"
                          data-variant="primary"
                          data-size="sm"
                          onClick={openModelSettings}
                        >
                          Connect OpenAI
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
            {sendError && (
              <div role="alert" className="ordin-assistant-request">
                <WarningIcon aria-hidden="true" />
                <span>{sendError}</span>
                {oversize?.length && eligible && (
                  <button
                    type="button"
                    className="o-btn"
                    onClick={() => {
                      importing.current = oversize;
                      offerImport(undefined);
                      setSendError('');
                      setSuggestion(undefined);
                      setDialog('import');
                    }}
                  >
                    Add to this case
                  </button>
                )}
              </div>
            )}
            {delegate ? (
              <p className="ordin-assistant-local-note">
                Ordin will run two reviews in the background and bring back one
                answer here.
              </p>
            ) : (
              !model.selection &&
              !model.loading &&
              model.error && (
                <p className="ordin-assistant-local-note" role="status">
                  {model.error}
                </p>
              )
            )}
            {request && 'stopped' in request && (
              <p className="ordin-assistant-request" role="status">
                Response stopped.
              </p>
            )}
            {dialog === 'issue-scan' && eligible && (
              <IssueScanDialog
                projectId={eligible.id}
                projectName={eligible.name}
                findings={eligible.findings ?? []}
                files={caseFiles}
                close={() => setDialog(null)}
              />
            )}
            {failed && (
              <div className="ordin-assistant-request" role="alert">
                <WarningIcon aria-hidden="true" />
                <div className="oc-failed">
                  <strong>Ordin could not answer that.</strong>
                  <p>{failed.error}</p>
                  {failed.prompt && newerDraft && !retryAsBranch && (
                    <p>
                      Your new draft is saved. Clear it to retry the earlier
                      question.
                    </p>
                  )}
                </div>
                {failed.prompt && !(newerDraft && !retryAsBranch) && (
                  <button type="button" className="o-btn" onClick={retry}>
                    {retryAsBranch
                      ? 'Review failed prompt in new chat'
                      : 'Try again'}
                  </button>
                )}
              </div>
            )}
            {!active &&
              !sourcePane &&
              eligible &&
              projectFiles.length > 0 &&
              !attachments.length &&
              !composerValue && (
                <StartSuggestions
                  latestDelivery={!!eligible.productions?.length}
                  onPick={pick}
                />
              )}
          </div>
        )}
      </div>
      <span className="ordin-assistant-sr-only" role="status">
        {announcement}
      </span>
      {thread && <SharingDialog thread={thread} />}
      {dialog === 'import' && (
        <ImportCaseFiles
          initialFiles={importing.current}
          key={(eligible?.id ?? 'choose') + ':' + (thread?.id ?? 'new')}
          project={eligible}
          projects={state.projects}
          update={update}
          newChat={!!thread}
          onClose={() => {
            importing.current = undefined;
            setDialog(null);
          }}
          onProject={id => {
            resumeImport.current = {
              projectId: id,
              threadId: undefined,
            };
            context(id);
          }}
          onReview={(ids, notice) => {
            importing.current = undefined;
            if (!eligible) return;
            const combined = [...new Set([...selectedFiles, ...ids])];
            setSuggestion({
              projectId: eligible.id,
              threadId: thread?.id,
              ids: combined.slice(0, MAX_FILES),
              notice:
                notice +
                (combined.length > MAX_FILES
                  ? ' Select up to ' + MAX_FILES + ' files for this message.'
                  : ''),
            });
            setDialog('sources');
          }}
          onLibrary={() => eligible && setDialog('files')}
        />
      )}
      {dialog === 'files' && eligible && (
        <ProjectFiles
          key={eligible.id}
          project={eligible}
          files={projectFiles}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'prompts' && (
        <SavedPromptsDialog
          actions={state.quickActions}
          onChange={quickActions =>
            update(previous => ({ ...previous, quickActions }))
          }
          onOpenChange={open => {
            if (!open) setDialog(null);
          }}
        />
      )}
      {dialog === 'draft' && eligible && (
        <CaseDraftDialog project={eligible} onClose={() => setDialog(null)}>
          {model.selection && (
            <DraftContextControl
              project={eligible}
              selected={shareDraft}
              onChange={checked =>
                setDraftChoice(
                  checked
                    ? { projectId: eligible.id, threadId: thread?.id }
                    : undefined
                )
              }
              providerName={providerName(model.selection.provider)}
              disabled={pending}
            />
          )}
        </CaseDraftDialog>
      )}
      {dialog === 'sources' && eligible && (
        <CaseSourcePicker
          project={eligible}
          files={caseFiles}
          preparationFiles={projectFiles}
          projectCounts={currentCoverage.counts}
          selected={(proposed?.ids ?? selectedFiles).filter(id =>
            caseFiles.some(file => file.id === id)
          )}
          importNotice={proposed?.notice}
          onOpenOriginal={
            dock
              ? (file, ids) => {
                  rememberSourceSelection(ids);
                  setDialog(null);
                  dock.openDocument(
                    file,
                    undefined,
                    undefined,
                    input.current ?? undefined
                  );
                }
              : undefined
          }
          onOpenFiles={ids => {
            rememberSourceSelection(ids);
            setDialog('files');
          }}
          onPrepared={file => update(previous => mergeFiles(previous, [file]))}
          onClose={() => {
            setSuggestion(undefined);
            setDialog(null);
          }}
          onApply={fileIds => {
            setSuggestion(undefined);
            if (thread && !sourcePane && fileIds.length)
              update(previous => ({
                ...previous,
                threads: previous.threads.map(item =>
                  item.id === thread.id && item.projectId === eligible.id
                    ? { ...item, focusFileIds: fileIds, updatedAt: Date.now() }
                    : item
                ),
              }));
            setCaseChoice({
              projectId: eligible.id,
              threadId: thread?.id,
              fileIds,
            });
            setDialog(null);
            focusInput();
          }}
        />
      )}
      <ChatHistoryDialog
        open={dialog === 'history'}
        chats={history}
        anySaved={projectChats.length > 0}
        currentId={thread?.id}
        query={query}
        onQuery={setQuery}
        onClose={() => setDialog(null)}
        onDelete={removeChat}
        onOpen={item => {
          setDialog(null);
          setDraftChoice(undefined);
          navigate({
            section: 'assistant',
            id: item.id,
            projectId: item.projectId,
            botId: item.botId,
          });
          focusInput();
        }}
        deleted={{ state, update, projectId, botId }}
      />
      <RenameChatDialog
        open={dialog === 'rename' && !!thread}
        value={renameValue}
        onChange={setRenameValue}
        onClose={() => setDialog(null)}
        onSave={() => {
          change((current, now) => ({
            ...current,
            title: renameValue.trim(),
            updatedAt: now,
          }));
          setDialog(null);
        }}
      />
      {!sourcePane && <WorkConsentDialog />}
    </section>
  );
}
