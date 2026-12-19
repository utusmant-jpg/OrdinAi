import { DoneIcon, EditIcon, PlusIcon } from '@blocksuite/icons/rc';
import { type FormEvent, useState } from 'react';

import {
  CORE_SKILLS,
  type Lesson,
  lessonSkills,
  MAX_LESSONS,
} from '../assistant/counsel-memory';
import { EmptyState } from '../ui/kit';
import type { AssistantPageProps } from '../workspace-state';

type Props = Pick<AssistantPageProps, 'state' | 'update'>;

/** Stored skill names keep their wording; this is only how they are shown. */
const skillLabel = (skill: string) =>
  skill === 'This matter' ? 'This case' : skill;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 240);

/**
 * Ordin's memory: what it learned from counsel's instructions, as skills.
 * Writing and format lessons apply to every matter; facts about one case
 * stay with that matter. Counsel can correct, pause or forget any of it.
 */
export function MemorySettings({ state, update }: Props) {
  const lessons = state.lessons ?? [];
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [forgetting, setForgetting] = useState<string>();
  const [teaching, setTeaching] = useState(false);
  const [draft, setDraft] = useState('');
  const [skill, setSkill] = useState<string>(CORE_SKILLS[0]);
  const [scope, setScope] = useState('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const [added, setAdded] = useState(false);
  const full = lessons.length >= MAX_LESSONS;
  const matterName = (lesson: Lesson) =>
    lesson.agentId
      ? 'Archived chat' +
        (lesson.projectId
          ? ' · ' +
            (state.projects.find(p => p.id === lesson.projectId)?.name ??
              'Deleted case')
          : '')
      : lesson.scope === 'all'
        ? 'All cases'
        : (state.projects.find(project => project.id === lesson.projectId)
            ?.name ?? 'A deleted case');
  const change = (id: string, edit: (lesson: Lesson) => Lesson | undefined) =>
    update(previous => ({
      ...previous,
      lessons: (previous.lessons ?? []).flatMap(lesson => {
        if (lesson.id !== id) return [lesson];
        const next = edit(lesson);
        return next ? [next] : [];
      }),
    }));
  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = clean(draft);
    if (text.length < 4 || full) return;
    const now = Date.now();
    update(previous => ({
      ...previous,
      lessons: [
        ...(previous.lessons ?? []),
        {
          id: crypto.randomUUID(),
          text,
          skill,
          scope: scope === 'all' ? 'all' : 'matter',
          ...(scope === 'all' ? {} : { projectId: scope }),
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));
    setDraft('');
    setTeaching(false);
    setAdded(true);
  };
  const groups = lessonSkills(lessons);
  return (
    <section
      aria-label="What Ordin remembers"
      className="ordin-memory-settings"
    >
      <div className="ordin-settings-card">
        <label className="ordin-setting-row ordin-setting-switch">
          <span className="ordin-setting-text">
            <strong>Learn from my instructions</strong>
            <span>
              {state.learningOff
                ? 'Off. Ordin keeps using what it already remembers but learns nothing new.'
                : 'On. When you correct a draft or say how you like things done, Ordin remembers it and shows what it remembered under its reply.'}
            </span>
          </span>
          <span className="ordin-switch-state" aria-hidden="true">
            {state.learningOff ? 'Off' : 'On'}
          </span>
          <input
            type="checkbox"
            className="ordin-switch"
            aria-label="Learn from my instructions"
            checked={!state.learningOff}
            onChange={event => {
              const on = event.currentTarget.checked;
              update(previous => ({
                ...previous,
                learningOff: on ? undefined : true,
              }));
            }}
          />
        </label>
      </div>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-memory-list-title"
      >
        <div className="ordin-settings-group-head">
          <div>
            <h3
              id="ordin-memory-list-title"
              className="ordin-settings-group-title"
            >
              What Ordin has learned
            </h3>
            <p className="ordin-settings-group-desc">
              {lessons.length
                ? 'Each line is one thing Ordin remembers. Edit it, pause it for a while, or make Ordin forget it.'
                : 'Ordin adds to this list as you work. You can also teach it yourself.'}
            </p>
          </div>
          {!teaching && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="lg"
              disabled={full}
              onClick={() => {
                setTeaching(true);
                setAdded(false);
              }}
            >
              <PlusIcon aria-hidden="true" />
              Teach Ordin something
            </button>
          )}
        </div>
        {full && (
          <p className="ordin-setting-hint">
            Ordin’s memory is full. Forget something before you add more.
          </p>
        )}
        {added && !teaching && (
          <p role="status" className="ordin-setting-saved">
            <DoneIcon aria-hidden="true" />
            Ordin will remember that.
          </p>
        )}
        {teaching && (
          <form className="ordin-settings-card ordin-memory-add" onSubmit={add}>
            <div className="ordin-setting-field">
              <label htmlFor="ordin-memory-draft">
                What should Ordin remember?
              </label>
              <input
                id="ordin-memory-draft"
                className="ordin-field"
                value={draft}
                maxLength={240}
                autoFocus
                aria-describedby="ordin-memory-draft-help"
                placeholder="For example: In memos, put the brief answer first."
                onChange={event => setDraft(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') setTeaching(false);
                }}
              />
              <p id="ordin-memory-draft-help" className="ordin-setting-hint">
                Write it the way you would tell an assistant. One instruction
                at a time works best.
              </p>
            </div>
            <div className="ordin-memory-add-row">
              <div className="ordin-setting-field">
                <label htmlFor="ordin-memory-skill">What is it about?</label>
                <select
                  id="ordin-memory-skill"
                  className="ordin-field"
                  aria-label="Skill: what is it about?"
                  value={skill}
                  onChange={event => setSkill(event.currentTarget.value)}
                >
                  {CORE_SKILLS.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                  <option value="This matter">This case</option>
                </select>
              </div>
              <div className="ordin-setting-field">
                <label htmlFor="ordin-memory-scope">Use it in</label>
                <select
                  id="ordin-memory-scope"
                  className="ordin-field"
                  aria-label="Applies to: use it in"
                  value={scope}
                  onChange={event => setScope(event.currentTarget.value)}
                >
                  <option value="all">All cases</option>
                  {state.projects.map(project => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="ordin-setting-actions">
              <button
                className="o-btn"
                data-variant="primary"
                data-size="lg"
                type="submit"
                disabled={draft.trim().length < 4 || full}
              >
                Remember
              </button>
              <button
                className="o-btn"
                data-variant="ghost"
                data-size="lg"
                type="button"
                onClick={() => setTeaching(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {!groups.length && !teaching && (
          <EmptyState icon={<EditIcon />} title="Nothing remembered yet">
            <p>
              Tell Ordin how you like your work, for example “always call my
              client Mr. Reyes” or “keep memos under two pages”, and it will
              remember.
            </p>
          </EmptyState>
        )}
        {groups.map(group => (
          <section
            key={group.skill}
            className="ordin-memory-group"
            aria-label={skillLabel(group.skill)}
          >
            <h4 className="ordin-settings-subtitle">
              {skillLabel(group.skill)}
              <span className="ordin-memory-count">
                {group.lessons.length}{' '}
                <span className="o-visually-hidden">remembered</span>
              </span>
            </h4>
            <ul className="ordin-memory-list">
              {group.lessons.map(lesson => (
                <li key={lesson.id} data-off={lesson.off || undefined}>
                  {editing?.id === lesson.id ? (
                    <form
                      className="ordin-memory-edit"
                      onSubmit={event => {
                        event.preventDefault();
                        const text = clean(editing.text);
                        if (text.length >= 4)
                          change(lesson.id, item => ({
                            ...item,
                            text,
                            updatedAt: Date.now(),
                          }));
                        setEditing(undefined);
                      }}
                    >
                      <input
                        className="ordin-field"
                        aria-label="Edit what Ordin remembers"
                        value={editing.text}
                        maxLength={240}
                        autoFocus
                        onChange={event =>
                          setEditing({
                            id: lesson.id,
                            text: event.currentTarget.value,
                          })
                        }
                        onKeyDown={event => {
                          if (event.key === 'Escape') setEditing(undefined);
                        }}
                      />
                      <button
                        className="o-btn"
                        data-variant="primary"
                        type="submit"
                      >
                        Save
                      </button>
                      <button
                        className="o-btn"
                        data-variant="ghost"
                        type="button"
                        onClick={() => setEditing(undefined)}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : forgetting === lesson.id ? (
                    <div
                      className="ordin-memory-confirm"
                      role="group"
                      aria-label="Forget this"
                    >
                      <div className="ordin-memory-text">
                        <span>Forget “{lesson.text}”?</span>
                        <span className="ordin-memory-meta">
                          Ordin stops using it. This cannot be undone.
                        </span>
                      </div>
                      <span className="ordin-memory-actions">
                        <button
                          className="o-btn"
                          data-variant="primary"
                          type="button"
                          onClick={() => {
                            change(lesson.id, () => undefined);
                            setForgetting(undefined);
                          }}
                        >
                          Yes, forget it
                        </button>
                        <button
                          className="o-btn"
                          data-variant="ghost"
                          type="button"
                          autoFocus
                          onClick={() => setForgetting(undefined)}
                        >
                          Keep it
                        </button>
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="ordin-memory-text">
                        <span>{lesson.text}</span>
                        <span className="ordin-memory-meta">
                          {lesson.off && (
                            <b className="ordin-memory-paused">Paused</b>
                          )}
                          {(lesson.off ? ' · ' : '') + matterName(lesson)}
                          {lesson.reinforced
                            ? ' · Asked ' + (lesson.reinforced + 1) + ' times'
                            : ''}
                          {lesson.quote ? ' · From “' + lesson.quote + '”' : ''}
                        </span>
                      </div>
                      <span className="ordin-memory-actions">
                        <button
                          className="o-btn"
                          type="button"
                          aria-label={'Edit: ' + lesson.text}
                          onClick={() => {
                            setForgetting(undefined);
                            setEditing({ id: lesson.id, text: lesson.text });
                          }}
                        >
                          Edit
                        </button>
                        <button
                          className="o-btn"
                          type="button"
                          aria-label={
                            (lesson.off ? 'Resume: ' : 'Pause: ') + lesson.text
                          }
                          onClick={() =>
                            change(lesson.id, item => ({
                              ...item,
                              off: item.off ? undefined : true,
                            }))
                          }
                        >
                          {lesson.off ? 'Resume' : 'Pause'}
                        </button>
                        <button
                          className="o-btn"
                          data-variant="ghost"
                          type="button"
                          aria-label={'Forget: ' + lesson.text}
                          onClick={() => {
                            setEditing(undefined);
                            setForgetting(lesson.id);
                          }}
                        >
                          Forget
                        </button>
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </section>
      {lessons.length > 0 && (
        <div className="ordin-memory-clear">
          {confirmClear ? (
            <div
              className="ordin-settings-card ordin-setting-confirm"
              role="group"
              aria-label="Forget everything"
            >
              <p>
                <strong>
                  {'Forget all ' +
                    lessons.length +
                    (lessons.length === 1 ? ' thing' : ' things') +
                    ' Ordin remembers?'}
                </strong>
              </p>
              <p className="ordin-setting-hint">
                Ordin starts over with no preferences. This cannot be undone.
              </p>
              <div className="ordin-setting-actions">
                <button
                  className="o-btn"
                  data-variant="danger"
                  type="button"
                  onClick={() => {
                    update(previous => ({
                      ...previous,
                      lessons: [],
                    }));
                    setConfirmClear(false);
                  }}
                >
                  Yes, forget everything
                </button>
                <button
                  className="o-btn"
                  data-variant="ghost"
                  type="button"
                  onClick={() => setConfirmClear(false)}
                >
                  Keep everything
                </button>
              </div>
            </div>
          ) : (
            <button
              className="o-btn"
              data-variant="ghost"
              type="button"
              onClick={() => setConfirmClear(true)}
            >
              Forget everything…
            </button>
          )}
        </div>
      )}
    </section>
  );
}
