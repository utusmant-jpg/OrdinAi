import { Menu, MenuItem } from '@affine/component/ui/menu';
import { Modal } from '@affine/component/ui/modal';
import {
  ArrowRightSmallIcon,
  AttachmentIcon,
  CloseIcon,
  CommentIcon,
  DeleteIcon,
  EditIcon,
  FolderIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  PageIcon,
  PlusIcon,
  SearchIcon,
  TableIcon,
  TimelineIcon,
} from '@blocksuite/icons/rc';
import type { ReactNode } from 'react';

import { DeletedChats } from '../deleted-chats';
import { useDocumentDock } from '../document-dock';
import { OrdinMark } from '../ordin-mark';
import { starterQuestions } from '../sections/case-home';
import type {
  AssistantPageProps,
  Attachment,
  LibraryFile,
  Project,
  Thread,
} from '../workspace-state';
import { displaySize } from './draft';

/*
 * The presentational pieces of the chat: its header, the first screen of a
 * new chat, the chips for attached files and the small dialogs. They hold no
 * request or thread logic; AssistantPage owns that and passes handlers down.
 */

/** Files attached to a question, as chips. In the composer each has a remove (×). */
export function AttachmentList({
  files,
  originals,
  onRemove,
}: {
  files: Attachment[];
  originals: LibraryFile[];
  onRemove?: (id: string) => void;
}) {
  const dock = useDocumentDock();
  if (!files.length) return null;
  return (
    <ul className="ordin-assistant-files" aria-label="File references">
      {files.map(file => {
        const original = originals.find(
          f => f.id === file.id && f.sourceStatus
        );
        return (
          <li key={file.id}>
            <AttachmentIcon aria-hidden="true" />
            {file.original && dock?.openQuick ? (
              <button
                type="button"
                className="ordin-reference-open"
                title={'Open ' + file.name}
                aria-label={'Open ' + file.name}
                aria-current={dock.activeQuickId === file.id || undefined}
                onClick={() => dock.openQuick?.(file)}
              >
                {file.name} <small>· {displaySize(file.size)}</small>
              </button>
            ) : file.note ? (
              <details className="am-text">
                <summary>
                  {file.name} · {displaySize(file.size)}
                </summary>
                <pre>{file.note}</pre>
              </details>
            ) : original && dock ? (
              <button
                type="button"
                className="ordin-reference-open"
                title={'Open ' + file.name}
                onClick={() => dock.openDocument(original)}
              >
                {file.name}
              </button>
            ) : (
              <span>
                {file.name} <small>{displaySize(file.size)}</small>
              </span>
            )}
            {onRemove && (
              <button
                type="button"
                className="oc-chip-remove"
                aria-label={`Remove ${file.name}`}
                title={`Remove ${file.name}`}
                onClick={() => onRemove(file.id)}
              >
                <CloseIcon aria-hidden="true" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The bar above a chat: what this chat is, and four labelled buttons. */
export function ChatHeader({
  caseName,
  title,
  archived,
  canManage,
  canScan,
  onBack,
  onCaseFiles,
  onBrief,
  onHistory,
  onRename,
  onDelete,
  onIssueScan,
  onNew,
}: {
  caseName?: string;
  title: string;
  /** A read-only chat from an earlier version: only a way back is offered. */
  archived: boolean;
  /** A saved chat is open, so it can be renamed or deleted. */
  canManage: boolean;
  canScan: boolean;
  onBack: () => void;
  onCaseFiles: () => void;
  onBrief?: () => void;
  onHistory: () => void;
  onRename: () => void;
  onDelete: () => void;
  onIssueScan: () => void;
  onNew: () => void;
}) {
  return (
    <header className="ordin-assistant-header oc-head">
      <div className="oc-head-text">
        {caseName && (
          <span className="oc-head-case" title={caseName}>
            {caseName}
          </span>
        )}
        <h1 className="ordin-assistant-title oc-head-title" title={title}>
          {title}
        </h1>
      </div>
      {archived ? (
        <button type="button" className="o-btn" onClick={onBack}>
          Back to chat
        </button>
      ) : (
        <div className="ordin-assistant-tools oc-head-actions">
          {caseName && (
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              aria-haspopup="dialog"
              onClick={onCaseFiles}
            >
              <FolderIcon aria-hidden="true" />
              Case files
            </button>
          )}
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            aria-label="Chat history"
            aria-haspopup="dialog"
            onClick={onHistory}
          >
            <HistoryIcon aria-hidden="true" />
            History
          </button>
          {(canManage || canScan) && (
            <Menu
              contentOptions={{ align: 'end', 'aria-label': 'More' }}
              items={
                <>
                  {canManage && (
                    <MenuItem prefixIcon={<EditIcon />} onSelect={onRename}>
                      Rename chat
                    </MenuItem>
                  )}
                  {onBrief && (
                    <MenuItem prefixIcon={<PageIcon />} onSelect={onBrief}>
                      Open case brief
                    </MenuItem>
                  )}
                  {canScan && (
                    <MenuItem
                      prefixIcon={<SearchIcon />}
                      onSelect={onIssueScan}
                    >
                      Look for issues in this case
                    </MenuItem>
                  )}
                  {canManage && (
                    <MenuItem
                      type="danger"
                      prefixIcon={<DeleteIcon />}
                      onSelect={onDelete}
                    >
                      Delete chat
                    </MenuItem>
                  )}
                </>
              }
            >
              <button
                type="button"
                className="o-btn"
                data-variant="ghost"
                aria-label="Chat options"
              >
                <MoreHorizontalIcon aria-hidden="true" />
                More
              </button>
            </Menu>
          )}
          <button
            type="button"
            className="o-btn ordin-assistant-new"
            onClick={onNew}
          >
            <PlusIcon aria-hidden="true" />
            New chat
          </button>
        </div>
      )}
    </header>
  );
}

/** Things Ordin can write or build, offered under the starter questions. */
const makeChoices = [
  {
    label: 'A timeline',
    icon: <TimelineIcon />,
    prompt:
      'Build a timeline of the key events with links to the original sources.',
  },
  {
    label: 'A memo',
    icon: <PageIcon />,
    prompt:
      'Write a one-page memo in Word on the most important issue in this case, with a citation for each point.',
  },
  {
    label: 'An exhibit list',
    icon: <TableIcon />,
    prompt:
      'Make an exhibit list of the files in this case as a spreadsheet, with a short description of each file.',
  },
  {
    label: 'Hearing preparation',
    icon: <CommentIcon />,
    prompt:
      'Prepare a full analysis for my next hearing. Compare accounts, find gaps and suggest questions with original citations.',
  },
] as const;

/** The words that open a new chat. */
export function StartIntro({
  project,
  fileCount,
  needsProvider,
  onOpenCases,
  onAddFiles,
}: {
  project?: Project;
  fileCount: number;
  needsProvider: boolean;
  onOpenCases: () => void;
  onAddFiles: () => void;
}) {
  if (!project)
    return (
      <div className="ordin-assistant-hero oc-start-intro">
        <OrdinMark />
        <h2 className="oc-start-title">What can Ordin help with?</h2>
        <p className="ordin-assistant-hero-sub oc-start-lede">
          Ask a question or attach a file. Open a case to include its evidence.
        </p>
        <button
          type="button"
          className="o-btn oc-start-cta"
          onClick={onOpenCases}
        >
          <FolderIcon aria-hidden="true" />
          Open a case
        </button>
      </div>
    );
  return (
    <div className="ordin-assistant-hero oc-start-intro">
      <OrdinMark />
      <h2 className="oc-start-title">Ask anything about {project.name}</h2>
      {fileCount > 0 ? (
        <p className="ordin-assistant-hero-sub oc-start-lede">
          {needsProvider
            ? 'Search your files now, or connect an AI account for written answers.'
            : `Ask across ${fileCount === 1 ? 'one file' : fileCount + ' files'} and follow citations to the original page or moment.`}
        </p>
      ) : (
        <>
          <p className="ordin-assistant-hero-sub oc-start-lede">
            This case has no files yet. Add the police reports, statements,
            photos and recordings, and Ordin will read them.
          </p>
          <button
            type="button"
            className="o-btn oc-start-cta"
            data-variant="primary"
            onClick={onAddFiles}
          >
            <PlusIcon aria-hidden="true" />
            Add files to this case
          </button>
        </>
      )}
    </div>
  );
}

/** Under the composer of a new case chat: questions to try, things to make. */
export function StartSuggestions({
  latestDelivery,
  onPick,
}: {
  /** The case has had a later delivery, so "What changed?" has an answer. */
  latestDelivery: boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <div className="ordin-start-actions oc-start-ideas">
      <section aria-label="Questions to try">
        <h3 className="oc-start-label">Try asking</h3>
        <div className="oc-shortcuts">
          {latestDelivery && (
            <button
              type="button"
              className="oc-shortcut"
              onClick={() => onPick('What changed in the latest delivery?')}
            >
              <span>What changed?</span>
              <ArrowRightSmallIcon aria-hidden="true" />
            </button>
          )}
          {starterQuestions.map(question => (
            <button
              key={question}
              type="button"
              className="oc-shortcut"
              onClick={() => onPick(question)}
            >
              <span>{question}</span>
              <ArrowRightSmallIcon aria-hidden="true" />
            </button>
          ))}
        </div>
      </section>
      <section aria-label="Things Ordin can make">
        <h3 className="oc-start-label">Or have Ordin make</h3>
        <div className="oc-shortcuts">
          {makeChoices.map(choice => (
            <button
              key={choice.label}
              type="button"
              className="oc-shortcut"
              onClick={() => onPick(choice.prompt)}
            >
              {choice.icon}
              <span>{choice.label}</span>
              <ArrowRightSmallIcon aria-hidden="true" />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function historyDate(time: number) {
  const date = new Date(time);
  const today = new Date();
  if (date.toDateString() === today.toDateString())
    return (
      'Today, ' +
      date.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      })
    );
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === today.getFullYear()
      ? {}
      : { year: 'numeric' as const }),
  });
}

/** Every saved chat for this case, newest first, with a way to find one. */
export function ChatHistoryDialog({
  open,
  chats,
  anySaved,
  currentId,
  query,
  onQuery,
  onOpen,
  onDelete,
  onClose,
  deleted,
}: {
  open: boolean;
  chats: Thread[];
  /** There are saved chats, even if none match the search. */
  anySaved: boolean;
  currentId?: string;
  query: string;
  onQuery: (value: string) => void;
  onOpen: (chat: Thread) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  deleted: Pick<AssistantPageProps, 'state' | 'update'> & {
    projectId?: string;
    botId?: string;
  };
}) {
  return (
    <Modal
      open={open}
      onOpenChange={next => !next && onClose()}
      title="Chat history"
      description="Your earlier questions and answers. Choose one to open it again."
      descriptionClassName="ordin-dialog-description"
      width={560}
      contentOptions={{ className: 'oc-history-dialog' }}
    >
      <label className="oc-search">
        <SearchIcon aria-hidden="true" />
        <input
          aria-label="Search chat history"
          placeholder="Find a chat by its title"
          value={query}
          onChange={event => onQuery(event.target.value)}
        />
      </label>
      <ul className="ordin-assistant-history" aria-label="Chats">
        {chats.map(item => (
          <li key={item.id} data-current={item.id === currentId || undefined}>
            <button
              type="button"
              className="oc-history-open"
              onClick={() => onOpen(item)}
            >
              <span className="oc-history-icon" aria-hidden="true">
                <CommentIcon />
              </span>
              <span className="oc-history-text">
                <span className="ordin-history-title">{item.title}</span>
                <time
                  aria-hidden="true"
                  dateTime={new Date(item.updatedAt).toISOString()}
                >
                  {item.id === currentId ? 'Open now · ' : ''}
                  {historyDate(item.updatedAt)}
                </time>
              </span>
            </button>
            <button
              type="button"
              className="o-btn oc-history-delete"
              data-variant="ghost"
              data-size="sm"
              title="Delete chat"
              aria-label={'Delete chat ' + item.title}
              onClick={() => onDelete(item.id)}
            >
              <DeleteIcon aria-hidden="true" />
              Delete
            </button>
          </li>
        ))}
      </ul>
      {!chats.length && (
        <p className="ordin-assistant-history-empty">
          {anySaved
            ? 'No chat has that title. Try a different word.'
            : 'No saved chats yet. Your questions will be kept here.'}
        </p>
      )}
      <DeletedChats {...deleted} />
    </Modal>
  );
}

export function RenameChatDialog({
  open,
  value,
  onChange,
  onSave,
  onClose,
}: {
  open: boolean;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={next => !next && onClose()}
      title="Rename chat"
      width={440}
    >
      <label
        className="ordin-assistant-field-label"
        htmlFor="ordin-draft-title"
      >
        Title
      </label>
      <input
        id="ordin-draft-title"
        className="ordin-assistant-input"
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (
            event.key === 'Enter' &&
            !event.nativeEvent.isComposing &&
            value.trim()
          )
            onSave();
        }}
      />
      <div className="ordin-assistant-dialog-footer">
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          disabled={!value.trim()}
          onClick={onSave}
        >
          Save title
        </button>
      </div>
    </Modal>
  );
}

/** The case's running draft, and whether to send it along with a question. */
export function CaseDraftDialog({
  project,
  onClose,
  children,
}: {
  project: Project;
  onClose: () => void;
  /** The "include with my next question" control, when a model is connected. */
  children?: ReactNode;
}) {
  return (
    <Modal
      open
      onOpenChange={next => {
        if (!next) onClose();
      }}
      title="Project draft"
      width={600}
      contentOptions={{ style: { overflowY: 'auto' } }}
    >
      <p className="ordin-source-info">
        The draft for {project.name}. Answers you add with “Add to draft” are
        collected here.
      </p>
      {project.draft?.trim() ? (
        <div
          className="ordin-draft-preview"
          role="region"
          aria-label="Current project draft"
          tabIndex={0}
        >
          {project.draft}
        </div>
      ) : (
        <p className="oc-empty-note">
          The draft is empty. Use “Add to draft” under an answer to start it.
        </p>
      )}
      {children}
      <div className="ordin-assistant-dialog-footer">
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          onClick={onClose}
        >
          Done
        </button>
      </div>
    </Modal>
  );
}
