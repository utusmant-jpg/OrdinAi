import './case-home.css';

import {
  AllDocsIcon,
  ArrowRightSmallIcon,
  CommentIcon,
  DateTimeIcon,
  DeleteIcon,
  EditIcon,
  MultiPeopleIcon,
  PageIcon,
  PlusIcon,
  SearchIcon,
  TimelineIcon,
} from '@blocksuite/icons/rc';
import { type FormEvent, useMemo, useState } from 'react';

import { CasePreparation } from '../assistant/case-preparation';
import { useCaseBrain } from '../case-overview';
import { useDocumentDock } from '../document-dock';
import { fileReadiness, readinessCounts } from '../ui/file-readiness';
import { FileKindIcon, Meter, plainKindLabel, Status, Tile } from '../ui/kit';
import type { Project, SectionPageProps } from '../workspace-state';
import { CaseCoverage } from './case-coverage';
import { dateLabel, NameField } from './common';
import { isPersonalFinding } from './defense-record';
import { mergeFiles } from './library-files';
import { hearingCountdown, plural } from './matter-format';
import { useMatterStatus } from './processing-detail';

/** Plain questions a lawyer asks first; each one starts a chat with it. */
export const starterQuestions = [
  'What happened, in order?',
  'Where do the accounts disagree?',
  'Who is involved and what did each person say?',
  'What is missing from the discovery?',
] as const;

const overviewRequest = {
  section: 'facts',
  size: 1,
  focus: { view: 'brief' },
} as const;

/**
 * A case's front page. It answers three things in order: are my files in and
 * read, what did Ordin find, and what do I do next. Everything else about the
 * case (hearing date, sharing, reading details, removal) is folded away under
 * "Case details" at the bottom.
 */
export function CaseHome({
  project,
  state,
  update,
  navigate,
  requestMatterRemoval,
}: Pick<
  SectionPageProps,
  'state' | 'update' | 'navigate' | 'requestMatterRemoval'
> & { project: Project }) {
  const [renaming, setRenaming] = useState(false);
  const [question, setQuestion] = useState('');
  const dock = useDocumentDock();
  const files = useMemo(
    () => state.files.filter(item => item.projectId === project.id),
    [state.files, project.id]
  );
  const chats = useMemo(
    () =>
      state.threads
        .filter(item => item.projectId === project.id && !item.taskFrom)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.threads, project.id]
  );
  const drafts = useMemo(() => {
    const seen = new Set<string>();
    for (const thread of chats)
      for (const message of thread.messages)
        for (const work of message.workProducts ?? []) seen.add(work.id);
    return seen.size;
  }, [chats]);
  const matter = useMatterStatus(project.id);
  const counts = readinessCounts(files, matter);
  const read = counts.ready + counts.saved;
  const complete = read === files.length;
  const active =
    counts.reading > 0 || (counts.waiting > 0 && matter?.state === 'running');
  const { page, status, loading, loadFailed } = useCaseBrain(
    files.length ? project.id : undefined,
    overviewRequest
  );
  // Reuse the same case-scoped synopsis as Review. A saved brief remains
  // readable even if the account used to prepare it is now disconnected.
  const brief = page?.focus?.summary;
  const preview = loadFailed
    ? 'The brief could not be updated. You can still open the case files.'
    : brief ||
      (loading
        ? 'Opening the case brief…'
        : page?.focus?.rows.length
          ? 'Explore the main issues and compare their sources.'
          : status?.state === 'off'
            ? 'Connect an AI account in Settings to prepare the case brief.'
            : status?.state === 'running' || status?.state === 'queued'
              ? 'Ordin is reading the files for the brief.'
              : 'The brief will appear here when there are findings with sources.');
  const countdown = hearingCountdown(project.hearingDate);
  const findings = (project.findings ?? []).filter(isPersonalFinding);
  const setProject = (change: Partial<Project>) =>
    update(s => ({
      ...s,
      projects: s.projects.map(item =>
        item.id === project.id
          ? { ...item, ...change, updatedAt: Date.now() }
          : item
      ),
    }));
  const ask = (prompt?: string) =>
    navigate({
      section: 'assistant',
      projectId: project.id,
      ...(prompt ? { prompt } : {}),
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(question.trim() || undefined);
  };
  const review = (tab: string) =>
    navigate({
      section: 'projects',
      id: 'review',
      projectId: project.id,
      tab,
    });
  const lastFile = project.lastExhibit
    ? files.find(item => item.id === project.lastExhibit?.fileId)
    : undefined;
  const recent = [...files]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4);
  const openFile = (id: string, locator?: string) => {
    const file = files.find(item => item.id === id);
    if (file && dock) dock.openDocument(file, locator);
    else navigate({ section: 'library', projectId: project.id, id, locator });
  };
  const openRecent = (id: string) => {
    // Restore the citation and conversation only from “You were here last”.
    // The coverage panel always opens the specific place the user selected.
    const resume = project.lastExhibit;
    if (
      id === resume?.fileId &&
      lastFile?.sourceStatus &&
      resume.threadId &&
      chats.some(chat => chat.id === resume.threadId)
    ) {
      navigate({
        section: 'assistant',
        projectId: project.id,
        id: resume.threadId,
        resumeFileId: id,
        locator: resume.locator,
      });
    } else openFile(id, id === resume?.fileId ? resume.locator : undefined);
  };

  return (
    <div className="och" data-contents>
      <header className="och-head">
        <div className="och-head-text">
          <span className="ok-eyebrow">Case home</span>
          <div className="och-title">
            <h1 className="ok-title">{project.name}</h1>
            <button
              type="button"
              className="o-icon-btn"
              aria-label="Rename case"
              title="Rename this case"
              aria-expanded={renaming}
              onClick={() => setRenaming(!renaming)}
            >
              <EditIcon aria-hidden="true" />
            </button>
          </div>
        </div>
        <p className="och-hearing">
          <DateTimeIcon aria-hidden="true" />
          {countdown ? (
            <>
              <span>
                {project.hearingTitle || 'Hearing'} ·{' '}
                <time dateTime={project.hearingDate}>{countdown.label}</time>
              </span>
              <Status
                tone={countdown.tone === 'warning' ? 'warning' : undefined}
              >
                {countdown.days < 0 ? 'Date passed' : countdown.relative}
              </Status>
            </>
          ) : (
            <span>No hearing date yet</span>
          )}
        </p>
      </header>
      {renaming && (
        <NameField
          label="Case name"
          initial={project.name}
          confirm="Save name"
          onCancel={() => setRenaming(false)}
          onSave={name => {
            setProject({ name });
            setRenaming(false);
          }}
        />
      )}

      <div
        className="och-workspace"
        data-populated={files.length > 0 || undefined}
      >
        <div className="och-activity">
          {files.length === 0 ? (
            <section className="och-start" aria-label="Get started">
              <ol className="och-steps">
                <li data-current="">
                  <span className="och-step-number">1</span>
                  <div>
                    <strong>Add the discovery</strong>
                    <p>
                      Reports, statements, photos, body-camera video and audio.
                      Ordin keeps your originals where they are.
                    </p>
                    <button
                      type="button"
                      className="o-btn"
                      data-variant="primary"
                      data-size="sm"
                      onClick={() =>
                        navigate({ section: 'library', projectId: project.id })
                      }
                    >
                      <PlusIcon aria-hidden="true" />
                      Add files
                    </button>
                  </div>
                </li>
                <li>
                  <span className="och-step-number">2</span>
                  <div>
                    <strong>Ordin reads everything</strong>
                    <p>
                      It reads each page and writes down what is said in every
                      recording. You can watch the progress here.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="och-step-number">3</span>
                  <div>
                    <strong>Ask questions and review</strong>
                    <p>
                      Open the case brief, follow the timeline or ask a
                      question. Select a source to read the original.
                    </p>
                  </div>
                </li>
              </ol>
            </section>
          ) : (
            <form className="och-ask" role="search" onSubmit={submit}>
              <label className="och-ask-label" htmlFor="och-question">
                Ask anything about this case
              </label>
              <div className="ok-ask">
                <SearchIcon aria-hidden="true" />
                <input
                  id="och-question"
                  type="text"
                  autoComplete="off"
                  placeholder="Ask about a file, person or event…"
                  value={question}
                  onChange={event => setQuestion(event.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="o-btn"
                  data-variant="primary"
                  data-size="sm"
                >
                  Ask Ordin
                </button>
              </div>
              <div className="ok-chips" aria-label="Questions to start with">
                {starterQuestions.map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    className="ok-chip"
                    onClick={() => ask(prompt)}
                  >
                    <ArrowRightSmallIcon aria-hidden="true" />
                    {prompt}
                  </button>
                ))}
              </div>
            </form>
          )}
          {(files.length > 0 || chats.length > 0) && (
            <section className="ok-section och-columns">
              {files.length > 0 && (
                <div>
                  <div className="ok-section-head">
                    <h2 className="ok-h2">Recent files</h2>
                    <button
                      type="button"
                      className="ok-link"
                      onClick={() =>
                        navigate({ section: 'library', projectId: project.id })
                      }
                    >
                      See all files
                    </button>
                  </div>
                  <ul className="ok-list" aria-label="Recent files">
                    {(lastFile
                      ? [
                          lastFile,
                          ...recent.filter(f => f.id !== lastFile.id),
                        ].slice(0, 4)
                      : recent
                    ).map(file => {
                      const ready = fileReadiness(file, matter);
                      return (
                        <li key={file.id}>
                          <button
                            type="button"
                            className="ok-row"
                            onClick={() => openRecent(file.id)}
                          >
                            <FileKindIcon name={file.name} />
                            <span className="ok-row-text">
                              <span className="ok-row-name">{file.name}</span>
                              <span className="ok-row-detail">
                                {file.id === lastFile?.id
                                  ? 'You were here last' +
                                    (project.lastExhibit?.locator
                                      ? ' · ' + project.lastExhibit.locator
                                      : '')
                                  : plainKindLabel(file.name)}
                              </span>
                            </span>
                            <span className="ok-row-end">
                              <Status
                                tone={ready.tone}
                                busy={ready.state === 'reading'}
                              >
                                {ready.label}
                              </Status>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              <div>
                <div className="ok-section-head">
                  <h2 className="ok-h2">Recent chats</h2>
                  {chats.length > 0 && (
                    <button
                      type="button"
                      className="ok-link"
                      onClick={() =>
                        navigate({
                          section: 'projects',
                          id: 'chats',
                          projectId: project.id,
                        })
                      }
                    >
                      See all chats
                    </button>
                  )}
                </div>
                {chats.length ? (
                  <ul className="ok-list" aria-label="Recent chats">
                    {chats.slice(0, 4).map(thread => (
                      <li key={thread.id}>
                        <button
                          type="button"
                          className="ok-row"
                          onClick={() =>
                            navigate({
                              section: 'assistant',
                              id: thread.id,
                              botId: thread.botId,
                              projectId: project.id,
                            })
                          }
                        >
                          <span className="ok-row-icon" aria-hidden="true">
                            <CommentIcon />
                          </span>
                          <span className="ok-row-text">
                            <span className="ok-row-name">{thread.title}</span>
                            <span className="ok-row-detail">
                              {dateLabel(thread.updatedAt)}
                            </span>
                          </span>
                          <span className="ok-row-end">
                            <ArrowRightSmallIcon aria-hidden="true" />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="och-quiet">
                    Nothing asked yet. Your questions and Ordin’s answers are
                    saved here so you can come back to them.
                  </p>
                )}
              </div>
            </section>
          )}
        </div>
        {files.length > 0 && (
          <div className="och-summary">
            <section className="ok-section" aria-label="Reading progress">
              <div className="och-reading" data-done={complete || undefined}>
                <div className="och-reading-text">
                  <strong>
                    {active
                      ? `Reading files · ${read} of ${files.length} done`
                      : !complete
                        ? `${read} of ${plural(files.length, 'file')} read`
                        : `All ${plural(files.length, 'file')} read`}
                  </strong>
                  <span>
                    {active
                      ? 'You can ask about files already read.'
                      : counts.attention > 0
                        ? `${plural(counts.attention, 'file')} ${counts.attention === 1 ? 'needs' : 'need'} your attention.`
                        : counts.waiting > 0
                          ? matter?.state === 'paused'
                            ? 'Reading is paused.'
                            : `${plural(counts.waiting, 'file')} waiting to be read.`
                          : 'Everything is ready to search and ask about.'}
                  </span>
                </div>
                <Meter
                  value={read}
                  max={files.length}
                  label="Files read"
                  tone={complete ? 'success' : undefined}
                />
                <button
                  type="button"
                  className="ok-link"
                  onClick={() =>
                    navigate({ section: 'library', projectId: project.id })
                  }
                >
                  {counts.attention > 0 ? 'See which files' : 'Open files'}
                </button>
              </div>
            </section>

            <section className="ok-section" aria-labelledby="och-brief-title">
              <div className="ok-section-head">
                <h2 id="och-brief-title" className="ok-h2">
                  Case brief
                </h2>
                <button
                  type="button"
                  className="ok-link"
                  onClick={() => review('brief')}
                >
                  Open brief
                  <ArrowRightSmallIcon aria-hidden="true" />
                </button>
              </div>
              <p className="och-quiet och-synopsis">{preview}</p>
              <div className="och-brief-links">
                {[
                  ['timeline', 'Timeline'],
                  ['people', 'People'],
                  ['all', 'All entries'],
                ].map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    className="ok-link"
                    onClick={() => review(tab)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>

            <section className="ok-section" aria-label="Go to">
              <div className="ok-tiles">
                <Tile
                  icon={<AllDocsIcon />}
                  title="Files"
                  detail={`${plural(files.length, 'file')} in this case`}
                  go="Open"
                  onClick={() =>
                    navigate({ section: 'library', projectId: project.id })
                  }
                />
                <Tile
                  icon={<TimelineIcon />}
                  title="My work"
                  detail={
                    findings.length
                      ? `${plural(findings.length, 'finding')} saved`
                      : 'Saved findings and hearing preparation'
                  }
                  go="Open"
                  onClick={() => review('findings')}
                />
                <Tile
                  icon={<PageIcon />}
                  title="Drafts"
                  detail={
                    drafts
                      ? `${plural(drafts, 'document')} Ordin wrote for you`
                      : 'Memos, letters and exhibits'
                  }
                  go="Open"
                  onClick={() =>
                    navigate({
                      section: 'projects',
                      id: 'drafts',
                      projectId: project.id,
                    })
                  }
                />
              </div>
            </section>
          </div>
        )}
      </div>
      <section className="ok-section" aria-label="Case details">
        <h2 className="ok-h2 och-details-title">Case details</h2>
        <details className="ok-more och-hearing-edit">
          <summary>
            <span>Hearing date</span>
            <small>
              {countdown
                ? `${project.hearingTitle || 'Hearing'} · ${countdown.label}`
                : 'Not set'}
            </small>
          </summary>
          <div className="ok-more-body och-fields">
            <label>
              Hearing name{' '}
              <input
                className="ordin-field"
                placeholder="For example, Suppression hearing"
                value={project.hearingTitle ?? ''}
                onChange={event =>
                  setProject({ hearingTitle: event.currentTarget.value })
                }
              />
            </label>
            <label>
              Date{' '}
              <input
                className="ordin-field"
                type="date"
                data-empty={project.hearingDate ? undefined : ''}
                value={project.hearingDate ?? ''}
                onChange={event =>
                  setProject({ hearingDate: event.currentTarget.value })
                }
              />
            </label>
            <p>Saved as you type. Ordin counts down to this date.</p>
          </div>
        </details>
        <details className="ok-more">
          <summary>
            <span>Sharing with the AI</span>
            <small>
              {project.alwaysShareWithAssistant
                ? 'Always allowed'
                : 'Ask each time'}
            </small>
          </summary>
          <div className="ok-more-body och-fields">
            <label className="och-check">
              <input
                type="checkbox"
                checked={project.alwaysShareWithAssistant === true}
                onChange={event => {
                  const allowed = event.currentTarget.checked;
                  update(s => ({
                    ...s,
                    projects: s.projects.map(item => {
                      if (item.id !== project.id) return item;
                      const { alwaysShareWithAssistant: _, ...rest } = item;
                      return allowed
                        ? { ...rest, alwaysShareWithAssistant: true }
                        : rest;
                    }),
                  }));
                }}
              />
              Share with the chat without asking each time
            </label>
            <p>
              When this is on, the chat sends the passages it needs from this
              case to your AI provider without asking first. It may also look
              again at short parts of the originals when cloud processing is on
              in Settings. Turn it off to review each question before anything
              is sent.
            </p>
          </div>
        </details>
        {files.length > 0 && (
          <details className="ok-more">
            <summary>
              <span>Reading details</span>
              <small>Which pages and recordings Ordin has read</small>
            </summary>
            <div className="ok-more-body">
              <CaseCoverage
                projectId={project.id}
                files={files}
                onOpen={(file, locator) => openFile(file.id, locator)}
              />
              <CasePreparation
                project={project}
                files={files}
                matterName={id => state.projects.find(p => p.id === id)?.name}
                onProcessed={file => update(s => mergeFiles(s, [file]))}
                onReport={report =>
                  setProject({ recordingPreparation: report })
                }
              />
            </div>
          </details>
        )}
        <div className="och-more-links">
          <button
            type="button"
            className="o-btn"
            onClick={() =>
              navigate({
                section: 'projects',
                id: 'client-team',
                projectId: project.id,
              })
            }
          >
            <MultiPeopleIcon aria-hidden="true" />
            Client and team
          </button>
          <button
            type="button"
            className="o-btn och-delete"
            data-variant="ghost"
            onClick={() => requestMatterRemoval?.(project)}
          >
            <DeleteIcon aria-hidden="true" />
            Delete case…
          </button>
        </div>
      </section>
    </div>
  );
}
