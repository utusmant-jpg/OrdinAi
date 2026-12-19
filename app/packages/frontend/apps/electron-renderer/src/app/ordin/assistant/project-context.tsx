import './project-context.css';

import { Modal } from '@affine/component/ui/modal';
import { DoneIcon, PageIcon } from '@blocksuite/icons/rc';
import { useId, useState } from 'react';

import type {
  AssistantPageProps,
  Message,
  Project,
  WorkspaceState,
} from '../workspace-state';

export type DraftContext = { projectId: string; text: string };

export function selectProjectDraft(
  project: Project | undefined,
  threadProjectId: string | undefined,
  selected: boolean
): DraftContext | undefined {
  if (
    !selected ||
    !project ||
    project.id !== threadProjectId ||
    !project.draft?.trim()
  )
    return undefined;
  return { projectId: project.id, text: project.draft };
}

export function DraftContextControl({
  project,
  selected,
  onChange,
  providerName,
  disabled = false,
}: {
  project: Project;
  selected: boolean;
  onChange: (value: boolean) => void;
  providerName: string;
  disabled?: boolean;
}) {
  const description = useId();
  const available = Boolean(project.draft?.trim());
  return (
    <div className="ordin-draft-context">
      <label>
        <input
          type="checkbox"
          checked={available && selected}
          disabled={disabled || !available}
          aria-describedby={description}
          onChange={event => onChange(event.currentTarget.checked)}
        />
        Include current project draft
      </label>
      <p id={description}>
        {available
          ? `Sends the draft text to ${providerName} for this message only, so Ordin can use it.`
          : 'There is nothing in the draft to send yet.'}
      </p>
    </div>
  );
}

type Review = {
  projectId: string;
  threadId: string;
  messageId: string;
  text: string;
};

export function appendReviewedReply(
  state: WorkspaceState,
  review: Review,
  updatedAt: number
): WorkspaceState {
  const project = state.projects.find(item => item.id === review.projectId);
  const thread = state.threads.find(
    item => item.id === review.threadId && item.projectId === review.projectId
  );
  const reply = thread?.messages.find(item => item.id === review.messageId);
  if (
    !project ||
    !thread ||
    !reply ||
    reply.role !== 'assistant' ||
    (reply.contextProjectId !== undefined &&
      reply.contextProjectId !== project.id) ||
    reply.appliedToProjectId ||
    !reply.text.trim() ||
    reply.text !== review.text
  )
    return state;

  const draft = project.draft ?? '';
  const newline = draft.includes('\r\n') ? '\r\n' : '\n';
  let separator = newline + newline;
  if (draft === '' || draft.endsWith('\n\n') || draft.endsWith('\r\n\r\n'))
    separator = '';
  else if (draft.endsWith('\n')) separator = newline;
  return {
    ...state,
    projects: state.projects.map(item =>
      item.id === project.id
        ? { ...item, draft: draft + separator + reply.text, updatedAt }
        : item
    ),
    threads: state.threads.map(item =>
      item.id === thread.id
        ? {
            ...item,
            messages: item.messages.map(message =>
              message.id === reply.id
                ? { ...message, appliedToProjectId: project.id }
                : message
            ),
          }
        : item
    ),
  };
}

export function ApplyReplyToDraft({
  project,
  threadId,
  message,
  update,
}: {
  project: Project;
  threadId: string;
  message: Message;
  update: AssistantPageProps['update'];
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [attempted, setAttempted] = useState(false);
  if (
    message.role !== 'assistant' ||
    !message.text.trim() ||
    (message.contextProjectId !== undefined &&
      message.contextProjectId !== project.id)
  )
    return null;
  if (message.appliedToProjectId) {
    return message.appliedToProjectId === project.id ? (
      <p role="status" className="ordin-draft-applied">
        <DoneIcon aria-hidden="true" />
        Added to project draft
      </p>
    ) : null;
  }
  const active =
    review?.projectId === project.id &&
    review.threadId === threadId &&
    review.messageId === message.id &&
    review.text === message.text;
  function confirm() {
    if (!review || !active) return;
    const now = Date.now();
    update(state => appendReviewedReply(state, review, now));
    setReview(null);
    setAttempted(true);
  }
  return (
    <div className="ordin-reply-action">
      <button
        type="button"
        className="ordin-reply-action-button"
        title="Add this answer to the case draft"
        onClick={() => {
          setAttempted(false);
          setReview({
            projectId: project.id,
            threadId,
            messageId: message.id,
            text: message.text,
          });
        }}
      >
        <PageIcon aria-hidden="true" />
        Add to draft
      </button>
      {attempted && (
        <p role="status">
          The answer could not be added. Choose “Add to draft” again.
        </p>
      )}
      {active && (
        <Modal
          open
          onOpenChange={open => {
            if (!open) setReview(null);
          }}
          title="Add this answer to the case draft?"
          description={`This text will be added to the end of the draft for ${project.name}.`}
          width="min(520px, 92vw)"
        >
          <div
            className="ordin-draft-preview"
            role="region"
            aria-label="Text to append"
            tabIndex={0}
          >
            {active && review?.text}
          </div>
          <div className="ordin-draft-confirm">
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              onClick={() => setReview(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={confirm}
            >
              Yes, add it
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
