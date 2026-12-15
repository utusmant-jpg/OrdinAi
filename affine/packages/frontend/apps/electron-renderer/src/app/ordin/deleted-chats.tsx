import { useState } from 'react';

import { restoreChat } from './delete-records';
import type { AssistantPageProps } from './workspace-state';

/** The recovery list is always scoped, including in personal chat history. */
export function DeletedChats({
  state,
  update,
  projectId,
  botId,
}: Pick<AssistantPageProps, 'state' | 'update'> & {
  projectId?: string;
  botId?: string;
}) {
  const [confirming, confirm] = useState<string>();
  const personal = !projectId && !botId;
  const chats = state.deletedThreads?.filter(
    t => t.projectId === projectId && t.botId === botId
  );
  if (!chats?.length) return null;
  return (
    <details
      className="ordin-deleted-chats"
      onToggle={event => {
        if (!event.currentTarget.open) confirm(undefined);
      }}
    >
      <summary>Deleted chats ({chats.length})</summary>
      <ul>
        {chats.map(t => (
          <li key={t.id}>
            {personal && confirming === t.id ? (
              <>
                <div>
                  Permanently delete “{t.title}”? Ordin will also delete its
                  copies of attachments used only in this chat. You can’t undo
                  this.
                </div>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  onClick={() => confirm(undefined)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  data-variant="danger"
                  onClick={() => {
                    confirm(undefined);
                    // Only a durable workspace commit releases originals.
                    update(previous => ({
                      ...previous,
                      deletedThreads: previous.deletedThreads?.filter(
                        chat => chat !== t
                      ),
                    }));
                  }}
                >
                  Delete forever
                </button>
              </>
            ) : (
              <>
                <span title={t.title}>{t.title}</span>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  aria-label={'Restore chat ' + t.title}
                  onClick={() => restoreChat(update, t.id, projectId)}
                >
                  Restore
                </button>
                {personal && (
                  <button
                    type="button"
                    className="o-btn"
                    data-size="sm"
                    data-variant="ghost"
                    aria-label={'Permanently delete chat ' + t.title}
                    onClick={() => confirm(t.id)}
                  >
                    Delete forever…
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
