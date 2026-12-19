import '../theme/kit.css';
import './workflows.css';

import { PlusIcon, SearchIcon } from '@blocksuite/icons/rc';
import { useState } from 'react';

import { quickActionPrompt } from '../assistant/prompts';
import {
  QUICK_ACTIONS,
  type SectionPageProps,
  type Workflow,
} from '../workspace-state';
import { Empty, PageHeader } from './common';

const PROMPT_LIMIT = 12000;

function focusOnMount(input: HTMLInputElement | null) {
  input?.focus();
}

/**
 * One saved prompt: its name, the start of its text, and labelled buttons.
 * Ready-made prompts can only be used; a lawyer's own can be edited or
 * deleted, and deleting asks first.
 */
function PromptRow({
  name,
  preview,
  onStart,
  onEdit,
  onDelete,
}: {
  name: string;
  preview?: string;
  onStart: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  return (
    <li className="ordin-prompt-row" data-removing={removing || undefined}>
      <div className="ordin-prompt-text">
        <strong>{name}</strong>
        {preview && <p>{preview}</p>}
      </div>
      {removing ? (
        <div
          className="ordin-prompt-actions"
          role="group"
          aria-label={'Delete ' + name}
        >
          <span className="ordin-prompt-question">
            Delete this saved prompt?
          </span>
          <button
            type="button"
            className="o-btn"
            data-variant="danger"
            onClick={onDelete}
          >
            Yes, delete it
          </button>
          <button
            type="button"
            className="o-btn"
            data-variant="ghost"
            autoFocus
            onClick={() => setRemoving(false)}
          >
            Keep it
          </button>
        </div>
      ) : (
        <div className="ordin-prompt-actions">
          <button
            type="button"
            className="o-btn"
            aria-label={'Use in chat: ' + name}
            onClick={onStart}
          >
            Use in chat
          </button>
          {onEdit && (
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              aria-label={'Edit: ' + name}
              onClick={onEdit}
            >
              Edit
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              aria-label={'Delete: ' + name}
              onClick={() => setRemoving(true)}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** Saved prompts: instructions a lawyer keeps and runs again in a chat. */
export function Workflows({
  state,
  update,
  navigate,
  route,
}: SectionPageProps) {
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<Workflow>();
  const [projectId, setProjectId] = useState(route.projectId ?? '');
  const saved = state.workflows ?? [];
  const filter = query.trim().toLocaleLowerCase();
  const visibleSaved = saved.filter(w =>
    (w.name + ' ' + w.prompt).toLocaleLowerCase().includes(filter)
  );
  const actions = [
    ...new Set([...QUICK_ACTIONS, ...state.quickActions]),
  ].filter(name => name.toLocaleLowerCase().includes(filter));
  function start(prompt: string) {
    navigate({
      section: 'assistant',
      prompt,
      projectId: state.projects.find(p => p.id === projectId)?.id,
    });
  }
  function save() {
    if (!editor?.name.trim() || !editor.prompt.trim()) return;
    const workflow = {
      ...editor,
      name: editor.name.trim(),
      prompt: editor.prompt.trim(),
    };
    update(previous => {
      const all = previous.workflows ?? [];
      return {
        ...previous,
        workflows: all.some(w => w.id === workflow.id)
          ? all.map(w => (w.id === workflow.id ? workflow : w))
          : [...all, workflow],
      };
    });
    setQuery('');
    setEditor(undefined);
  }
  const remove = (id: string) =>
    update(previous => ({
      ...previous,
      workflows: (previous.workflows ?? []).filter(w => w.id !== id),
    }));
  const create = () =>
    setEditor({ id: crypto.randomUUID(), name: '', prompt: '' });
  const existing = !!editor && saved.some(w => w.id === editor.id);
  const chosenCase = state.projects.find(p => p.id === projectId);
  return (
    <>
      <PageHeader
        crumbs={[]}
        title="Saved prompts"
        description="Instructions you use again and again. Pick one and Ordin starts a new chat with it."
        action={
          !editor && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="lg"
              onClick={create}
            >
              <PlusIcon aria-hidden="true" />
              New saved prompt
            </button>
          )
        }
      />
      <div className="ordin-workflows">
        {editor && (
          <form
            className="ordin-workflow-editor"
            aria-labelledby="ordin-workflow-editor-title"
            onSubmit={event => {
              event.preventDefault();
              save();
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') setEditor(undefined);
            }}
          >
            <h2 id="ordin-workflow-editor-title">
              {existing ? 'Edit saved prompt' : 'New saved prompt'}
            </h2>
            <div className="ordin-workflow-field">
              <label htmlFor="ordin-workflow-name">Prompt name</label>
              <input
                id="ordin-workflow-name"
                ref={focusOnMount}
                className="ordin-workflow-input"
                maxLength={180}
                placeholder="For example: Compare the officers’ statements"
                value={editor.name}
                onChange={event =>
                  setEditor({ ...editor, name: event.currentTarget.value })
                }
              />
              <p className="ordin-workflow-help">
                A short name so you can find it again.
              </p>
            </div>
            <div className="ordin-workflow-field">
              <label htmlFor="ordin-workflow-prompt">
                What should Ordin do?
              </label>
              <textarea
                id="ordin-workflow-prompt"
                className="ordin-workflow-input"
                rows={6}
                maxLength={PROMPT_LIMIT}
                aria-describedby="ordin-workflow-prompt-help"
                placeholder="Write it the way you would ask in a chat. Say what to look at, what to cite and what to point out."
                value={editor.prompt}
                onChange={e =>
                  setEditor({ ...editor, prompt: e.currentTarget.value })
                }
              />
              <p
                id="ordin-workflow-prompt-help"
                className="ordin-workflow-help"
              >
                Ordin sends exactly this text when you use the prompt.
                {editor.prompt.length > PROMPT_LIMIT * 0.8 && (
                  <span className="ordin-workflow-count">
                    {' '}
                    {editor.prompt.length.toLocaleString()} of{' '}
                    {PROMPT_LIMIT.toLocaleString()} characters used.
                  </span>
                )}
              </p>
            </div>
            <div className="ordin-workflow-editor-foot">
              <button
                type="submit"
                className="o-btn"
                data-variant="primary"
                data-size="lg"
                disabled={!editor.name.trim() || !editor.prompt.trim()}
              >
                Save prompt
              </button>
              <button
                type="button"
                className="o-btn"
                data-variant="ghost"
                data-size="lg"
                onClick={() => setEditor(undefined)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        <div className="ordin-workflows-toolbar">
          <label className="ordin-workflows-search">
            <SearchIcon aria-hidden="true" />
            <input
              type="search"
              aria-label="Find a saved prompt"
              placeholder="Find a saved prompt…"
              value={query}
              onChange={event => setQuery(event.currentTarget.value)}
            />
          </label>
          <div className="ordin-workflow-context">
            <label htmlFor="ordin-workflow-case">Start the chat in</label>
            <select
              id="ordin-workflow-case"
              className="ordin-workflow-select"
              value={projectId}
              onChange={event => setProjectId(event.currentTarget.value)}
            >
              <option value="">No case (general chat)</option>
              {state.projects.map(p => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {(visibleSaved.length > 0 || (!filter && !editor)) && (
          <section
            className="ordin-workflow-section"
            aria-labelledby="ordin-prompts-yours"
          >
            <h2 id="ordin-prompts-yours" className="ok-h2">
              Your saved prompts
            </h2>
            {visibleSaved.length > 0 ? (
              <ul className="ordin-prompt-list">
                {visibleSaved.map(w => (
                  <PromptRow
                    key={w.id}
                    name={w.name}
                    preview={w.prompt}
                    onStart={() => start(w.prompt)}
                    onEdit={() => setEditor(w)}
                    onDelete={() => {
                      if (editor?.id === w.id) setEditor(undefined);
                      remove(w.id);
                    }}
                  />
                ))}
              </ul>
            ) : (
              <div className="ordin-workflow-empty">
                <div>
                  <strong>You have not saved a prompt yet</strong>
                  <p>
                    Save an instruction you give on every case, then use it
                    with one click.
                  </p>
                </div>
                <button type="button" className="o-btn" onClick={create}>
                  <PlusIcon aria-hidden="true" />
                  Save your first prompt
                </button>
              </div>
            )}
          </section>
        )}
        {actions.length > 0 && (
          <section
            className="ordin-workflow-section"
            aria-labelledby="ordin-prompts-ready"
          >
            <h2 id="ordin-prompts-ready" className="ok-h2">
              Ready-made prompts
            </h2>
            <p className="ordin-workflow-section-desc">
              {chosenCase
                ? 'Written for criminal defense work. Each one starts a new chat in ' +
                  chosenCase.name +
                  '.'
                : 'Written for criminal defense work. Each one starts a new chat.'}
            </p>
            <ul className="ordin-prompt-list">
              {actions.map(name => {
                const prompt = quickActionPrompt(name);
                return (
                  <PromptRow
                    key={name}
                    name={name}
                    preview={prompt === name ? undefined : prompt}
                    onStart={() => start(prompt)}
                  />
                );
              })}
            </ul>
          </section>
        )}
        {!actions.length && !visibleSaved.length && (
          <Empty title="No saved prompt matches" icon={<SearchIcon />}>
            <p>Try other words, or clear the search to see them all.</p>
          </Empty>
        )}
      </div>
    </>
  );
}
