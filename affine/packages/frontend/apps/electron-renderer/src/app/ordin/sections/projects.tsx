import './projects.css';

import {
  CommentIcon,
  DateTimeIcon,
  DeleteIcon,
  FolderIcon,
  PageIcon,
  PlusIcon,
} from '@blocksuite/icons/rc';
import { useEffect, useId, useRef, useState } from 'react';

import { WorkCard } from '../assistant/work-viewer';
import {
  deleteChat,
  deleteMatter,
  matterRemovalWarning,
} from '../delete-records';
import { DeletedChats } from '../deleted-chats';
import { EmptyState } from '../ui/kit';
import { workspaceSaveComplete } from '../workspace-persistence';
import type { Project, SectionPageProps } from '../workspace-state';
import { CaseHome } from './case-home';
import {
  CaseImportButton,
  CaseImportStatus,
  useCaseImport,
} from './case-import';
import { ClientTeam } from './client-team';
import {
  dateLabel,
  Empty,
  Entry,
  NameField,
  PageHeader,
  SearchField,
} from './common';
import { isPersonalFinding } from './defense-record';
import { FilePager, usePagedItems } from './file-browser';
import {
  activityLabel,
  hearingCountdown,
  hearingDay,
  initials,
  plural,
} from './matter-format';
import { ReviewPage } from './review-page';

function NewProject({
  update,
  onCreated,
  cancel,
}: Pick<SectionPageProps, 'update'> & {
  onCreated: (id: string) => void;
  cancel: () => void;
}) {
  function create(name: string) {
    const project = { id: crypto.randomUUID(), name, updatedAt: Date.now() };
    update(state => ({ ...state, projects: [project, ...state.projects] }));
    void workspaceSaveComplete().then(
      () => onCreated(project.id),
      () => {}
    );
  }
  return (
    <NameField
      label="Case name"
      placeholder="For example: State v. Reyes"
      hint="You can add the files on the next screen."
      confirm="Create case"
      onCancel={cancel}
      onSave={create}
    />
  );
}

type MatterStats = {
  files: number;
  chats: number;
  findings: number;
  lastActivity: number;
};

/** One case in the list: its name, next hearing and what it holds. */
function MatterCard({
  project,
  stats,
  onOpen,
  onRemove,
}: {
  onRemove?: (matter: Project) => void;
  project: Project;
  stats: MatterStats;
  onOpen: () => void;
}) {
  const id = useId();
  const countdown = hearingCountdown(project.hearingDate);
  return (
    <li className="ocl-card ordin-project-list-item">
      <button
        type="button"
        className="ocl-open"
        aria-label={project.name}
        aria-describedby={id}
        onClick={onOpen}
      >
        <span className="ocl-top">
          <span className="ocl-mark" aria-hidden="true">
            {initials(project.name)}
          </span>
          <strong className="ocl-name" title={project.name}>
            {project.name}
          </strong>
        </span>
        <span id={id} style={{ display: 'contents' }}>
          <span className="ocl-hearing" data-tone={countdown?.tone}>
            <DateTimeIcon aria-hidden="true" />
            {countdown ? (
              <span>
                {project.hearingTitle || 'Hearing'}{' '}
                <time dateTime={project.hearingDate}>{countdown.short}</time>
                {' · '}
                {countdown.days < 0 ? 'Date passed' : countdown.relative}
              </span>
            ) : (
              <span>No hearing date yet</span>
            )}
          </span>
          <span className="ocl-facts">
            <span>
              <b>{stats.files}</b> {stats.files === 1 ? 'file' : 'files'}
            </span>
            <span>
              <b>{stats.chats}</b> {stats.chats === 1 ? 'chat' : 'chats'}
            </span>
            <span>
              <b>{stats.findings}</b>{' '}
              {stats.findings === 1 ? 'finding' : 'findings'}
            </span>
          </span>
          <span className="ocl-activity">
            {activityLabel(stats.lastActivity)}
          </span>
        </span>
      </button>
      {onRemove && (
        <button
          type="button"
          className="o-icon-btn ocl-delete"
          aria-label={'Delete case ' + project.name}
          title="Delete this case"
          onClick={() => onRemove(project)}
        >
          <DeleteIcon />
        </button>
      )}
    </li>
  );
}

function ProjectDrafts({
  project,
  state,
  navigate,
}: Pick<SectionPageProps, 'state' | 'navigate'> & { project: Project }) {
  const [query, setQuery] = useState('');
  const seen = new Set<string>();
  const all = state.threads
    .filter(t => t.projectId === project.id)
    .flatMap(thread =>
      thread.messages.flatMap(m =>
        (m.workProducts ?? []).map(work => ({ work, thread }))
      )
    )
    .sort((a, b) => b.work.updatedAt - a.work.updatedAt)
    .filter(({ work }) => {
      if (seen.has(work.id)) return false;
      seen.add(work.id);
      return true;
    });
  const matches = all.filter(({ work, thread }) =>
    [work.title, work.fileName, thread.title, work.kind]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  );
  const page = usePagedItems(matches);
  return (
    <>
      <PageHeader
        title="Drafts"
        crumbs={[
          {
            label: project.name,
            onClick: () => navigate({ section: 'projects', id: project.id }),
          },
        ]}
        description="Memos, letters, slides and pictures Ordin made for you in this case. To change one, go back to its chat and ask."
        action={
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            data-size="sm"
            onClick={() =>
              navigate({ section: 'assistant', projectId: project.id })
            }
          >
            New chat
          </button>
        }
      />
      {all.length > 0 && (
        <div className="ordin-sec-toolbar">
          <SearchField
            label="Search drafts"
            placeholder="Search files or chat titles…"
            value={query}
            onChange={setQuery}
          />
        </div>
      )}
      {page.visible.map(({ work, thread }) => (
        <div className="ordin-project-draft" key={work.id}>
          <WorkCard projectId={project.id} work={work} />
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            data-size="sm"
            onClick={() =>
              navigate({
                section: 'assistant',
                id: thread.id,
                botId: thread.botId,
                projectId: project.id,
              })
            }
          >
            <CommentIcon aria-hidden="true" />
            <span>
              {thread.title} · {dateLabel(work.updatedAt)}
            </span>
          </button>
        </div>
      ))}
      {!matches.length && (
        <Empty
          icon={<PageIcon />}
          title={all.length ? 'No matching drafts' : 'No drafts yet'}
        >
          <p>
            {all.length
              ? 'Try a different file or chat title.'
              : 'Ask Ordin for a Word memo, a client letter or an exhibit list, and it will appear here.'}
          </p>
        </Empty>
      )}
      <FilePager
        label="Drafts"
        total={matches.length}
        page={page.page}
        setPage={page.setPage}
      />
    </>
  );
}

export function Projects({
  state,
  update,
  navigate,
  route,
  requestMatterRemoval,
}: SectionPageProps) {
  const [editing, setEditing] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [projectQuery, setProjectQuery] = useState('');
  const [caseOrder, setCaseOrder] = useState('default');
  const [deleteAsk, setDeleteAsk] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const deleteAskRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (deleteAsk) deleteAskRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [deleteAsk]);
  const caseImport = useCaseImport({ update });
  const askToDelete = (matter: Project) => {
    setDeleteError('');
    setDeleteAsk(matter.id);
  };
  const worksheet =
    (route.id === 'defense-review' || route.id === 'review') &&
    !!route.projectId;
  const clientTeam = route.id === 'client-team' && !!route.projectId;
  const drafts = route.id === 'drafts' && !!route.projectId;
  const chats = route.id === 'chats' && !!route.projectId;
  const project = state.projects.find(
    item =>
      item.id ===
      (worksheet || clientTeam || chats || drafts ? route.projectId : route.id)
  );
  const conversations = state.threads
    .filter(item => project && item.projectId === project.id && !item.taskFrom)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const matching = conversations.filter(t =>
    t.title.toLocaleLowerCase().includes(chatQuery.trim().toLocaleLowerCase())
  );
  const chatPage = usePagedItems(matching);
  const matchingProjects = state.projects.filter(item =>
    item.name
      .toLocaleLowerCase()
      .includes(projectQuery.trim().toLocaleLowerCase())
  );
  if (drafts && project)
    return (
      <ProjectDrafts
        key={project.id}
        project={project}
        state={state}
        navigate={navigate}
      />
    );
  if (chats && project)
    return (
      <>
        <PageHeader
          crumbs={[
            {
              label: project.name,
              onClick: () => navigate({ section: 'projects', id: project.id }),
            },
          ]}
          title="Chats"
          description={
            conversations.length
              ? 'Every question you asked in this case, with Ordin’s answers.'
              : undefined
          }
          action={
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="sm"
              onClick={() =>
                navigate({ section: 'assistant', projectId: project.id })
              }
            >
              <PlusIcon aria-hidden="true" />
              New chat
            </button>
          }
        />
        {!!conversations.length && (
          <div className="ordin-sec-toolbar">
            <SearchField
              label="Search chats"
              placeholder="Search chat titles…"
              type="text"
              value={chatQuery}
              onChange={s => {
                setChatQuery(s);
                chatPage.setPage(0);
              }}
            />
            <span className="ordin-sec-count">
              {matching.length === conversations.length
                ? plural(conversations.length, 'chat')
                : `${matching.length} of ${plural(conversations.length, 'chat')}`}
            </span>
          </div>
        )}
        {matching.length ? (
          <div className="ordin-sec-list" data-framed>
            {chatPage.visible.map(t => (
              <div key={t.id} className="ordin-project-list-item">
                <Entry
                  name={t.title}
                  detail={dateLabel(t.updatedAt)}
                  icon={<CommentIcon />}
                  onClick={() =>
                    navigate({
                      section: 'assistant',
                      id: t.id,
                      botId: t.botId,
                      projectId: project.id,
                    })
                  }
                />
                <button
                  type="button"
                  className="o-icon-btn ordin-row-delete"
                  aria-label={'Delete chat ' + t.title}
                  title="Delete chat"
                  onClick={() => deleteChat(update, t.id, state.threads)}
                >
                  <DeleteIcon />
                </button>
              </div>
            ))}
          </div>
        ) : conversations.length ? (
          <p className="ordin-list-notice" role="status">
            No matching chats.
          </p>
        ) : (
          <Empty
            variant="panel"
            icon={<CommentIcon />}
            title="No chats in this case yet"
          >
            <p>
              Ask a question about the discovery. Each answer cites the exact
              page, line or timestamp so you can check it against the original.
            </p>
          </Empty>
        )}
        <FilePager
          total={matching.length}
          page={chatPage.page}
          setPage={chatPage.setPage}
          label="Chats"
        />
        <DeletedChats state={state} update={update} projectId={project.id} />
      </>
    );
  if (worksheet && project)
    return (
      <ReviewPage
        key={project.id}
        project={project}
        state={state}
        update={update}
        navigate={navigate}
        tab={route.id === 'defense-review' ? 'findings' : route.tab}
      />
    );
  if (clientTeam && project)
    return (
      <ClientTeam
        project={project}
        state={state}
        update={update}
        navigate={navigate}
      />
    );
  if (route.id && !project)
    return (
      <>
        <PageHeader
          crumbs={[
            {
              label: 'All cases',
              onClick: () => navigate({ section: 'projects' }),
            },
          ]}
          title="Case unavailable"
        />
        <Empty icon={<FolderIcon />} title="This case is not available">
          <p>
            It may have been removed or restored from an older backup. Your
            other cases are unchanged.
          </p>
        </Empty>
      </>
    );
  // Without the shell's dialog (a page used on its own), the case is confirmed here.
  const confirmDelete = deleteAsk ? (
    <div ref={deleteAskRef} className="ordin-matter-remove-ask" role="group">
      {deleteError && <p role="alert">{deleteError}</p>}
      <p>
        {matterRemovalWarning(
          state.projects.find(item => item.id === deleteAsk)?.name ?? ''
        )}
      </p>
      <div className="ordin-matter-remove-actions">
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          disabled={deleting}
          onClick={() => setDeleteAsk(null)}
        >
          Keep case
        </button>
        <button
          type="button"
          className="o-btn os-primary"
          data-variant="primary"
          disabled={deleting}
          onClick={() => {
            setDeleting(true);
            setDeleteError('');
            deleteMatter(update, state.threads, deleteAsk).then(
              () => {
                setDeleting(false);
                setDeleteAsk(null);
                navigate({ section: 'projects' });
              },
              () => {
                setDeleting(false);
                setDeleteError(
                  'Could not finish deleting this case. Check All cases before retrying.'
                );
              }
            );
          }}
        >
          {deleting ? 'Deleting…' : 'Delete case'}
        </button>
      </div>
    </div>
  ) : null;
  if (project)
    return (
      <>
        <CaseHome
          key={project.id}
          project={project}
          state={state}
          update={update}
          navigate={navigate}
          requestMatterRemoval={requestMatterRemoval ?? askToDelete}
        />
        {confirmDelete}
      </>
    );

  // One pass over the workspace, even when ordering by activity.
  const stats = new Map<string, MatterStats>();
  for (const item of matchingProjects) {
    stats.set(item.id, {
      files: 0,
      chats: 0,
      findings: (item.findings ?? []).filter(isPersonalFinding).length,
      lastActivity: item.updatedAt,
    });
  }
  for (const file of state.files) {
    const row = file.projectId && stats.get(file.projectId);
    if (!row) continue;
    row.files++;
    row.lastActivity = Math.max(row.lastActivity, file.updatedAt);
  }
  for (const thread of state.threads) {
    const row = thread.projectId && stats.get(thread.projectId);
    if (!row) continue;
    if (!thread.botId) row.chats++;
    row.lastActivity = Math.max(row.lastActivity, thread.updatedAt);
  }
  if (caseOrder === 'recent') {
    matchingProjects.sort(
      (a, b) =>
        (stats.get(b.id)?.lastActivity ?? b.updatedAt) -
        (stats.get(a.id)?.lastActivity ?? a.updatedAt)
    );
  } else if (caseOrder === 'hearing') {
    // Upcoming first, then the most recent past hearings, then undated cases.
    const today = new Date().setHours(0, 0, 0, 0);
    const dates = new Map<string, number>();
    for (const project of matchingProjects) {
      const day = hearingDay(project.hearingDate)?.getTime();
      if (day !== undefined) dates.set(project.id, day);
    }
    matchingProjects.sort((a, b) => {
      const left = dates.get(a.id);
      const right = dates.get(b.id);
      if (left === undefined || right === undefined)
        return Number(left === undefined) - Number(right === undefined);
      if (left < today && right < today) return right - left;
      if (left < today || right < today) return left < today ? 1 : -1;
      return left - right;
    });
  } else if (caseOrder === 'name') {
    const collator = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    matchingProjects.sort((a, b) => collator.compare(a.name, b.name));
  }

  return (
    <div className="ocl" data-contents>
      <header className="och-head">
        <div className="och-head-text">
          <h1 className="ok-title">Your cases</h1>
          <p className="ok-lede">
            Each case keeps its own files, questions and findings.
          </p>
        </div>
        <div className="ok-hero-actions">
          <CaseImportButton state={caseImport} />
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            data-size="sm"
            onClick={() => setEditing(true)}
          >
            <PlusIcon aria-hidden="true" />
            New case
          </button>
        </div>
      </header>
      <CaseImportStatus state={caseImport} navigate={navigate} />
      {editing && (
        <NewProject
          update={update}
          cancel={() => setEditing(false)}
          onCreated={id => navigate({ section: 'projects', id })}
        />
      )}
      {confirmDelete}
      {state.projects.length ? (
        <section aria-label="Your cases" className="ok-section">
          {state.projects.length > 1 && (
            <div className="ocl-toolbar">
              <SearchField
                label="Find a case"
                placeholder="Find a case by name…"
                value={projectQuery}
                onChange={setProjectQuery}
              />
              <select
                className="ordin-field ocl-order"
                aria-label="Sort cases"
                value={caseOrder}
                onChange={e => setCaseOrder(e.currentTarget.value)}
              >
                <option value="default">Default order</option>
                <option value="recent">Recent activity</option>
                <option value="name">Case name</option>
                <option value="hearing">Hearing date</option>
              </select>
              <span className="ocl-count">
                {matchingProjects.length === state.projects.length
                  ? plural(state.projects.length, 'case')
                  : `${matchingProjects.length} of ${plural(state.projects.length, 'case')}`}
              </span>
            </div>
          )}
          {matchingProjects.length ? (
            <ul className="ocl-grid">
              <li aria-hidden="true" className="ocl-headings">
                <span>Case</span>
                <span>Hearing</span>
                <span>In this case</span>
                <span>Last activity</span>
              </li>
              {matchingProjects.map(item => (
                <MatterCard
                  key={item.id}
                  project={item}
                  stats={
                    stats.get(item.id) ?? {
                      files: 0,
                      chats: 0,
                      findings: (item.findings ?? []).filter(isPersonalFinding)
                        .length,
                      lastActivity: item.updatedAt,
                    }
                  }
                  onRemove={requestMatterRemoval ?? askToDelete}
                  onOpen={() => navigate({ section: 'projects', id: item.id })}
                />
              ))}
              {!projectQuery.trim() && (
                <li>
                  <button
                    type="button"
                    className="ocl-new"
                    onClick={() => setEditing(true)}
                  >
                    <PlusIcon aria-hidden="true" />
                    Start another case
                  </button>
                </li>
              )}
            </ul>
          ) : (
            <p className="ordin-list-notice" role="status">
              No cases match your search.
            </p>
          )}
        </section>
      ) : (
        !editing && (
          <div className="ok-section">
            <EmptyState icon={<FolderIcon />} title="Start your first case">
              <p>
                A case holds everything for one client: the discovery, your
                questions, what Ordin found and your hearing preparation.
              </p>
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                data-size="sm"
                onClick={() => setEditing(true)}
              >
                <PlusIcon aria-hidden="true" />
                Create your first case
              </button>
            </EmptyState>
          </div>
        )
      )}
    </div>
  );
}
