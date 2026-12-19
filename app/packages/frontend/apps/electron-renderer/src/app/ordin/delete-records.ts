import { deepTaskId } from './agents/assignment';
import { recoverTaskDraft, taskOrder } from './agents/tasks';
import { stopThread } from './assistant/conversation';
import { activeResearchFor } from './research/run-store';
import type { WorkspaceState } from './workspace-state';

type Update = (change: (previous: WorkspaceState) => WorkspaceState) => void;

// Clearing the last character of an unsent draft must not create a trash entry.
export function discardEmptyChat(update: Update, id: string) {
  stopThread(id, true);
  update(prev => ({ ...prev, threads: prev.threads.filter(t => t.id !== id) }));
}

export function deleteChat(
  update: Update,
  id: string,
  threads: WorkspaceState['threads'] = []
) {
  for (const child of threads)
    if (child.botId === deepTaskId && child.taskFrom === id)
      stopThread(child.id, true);
  stopThread(id, true);
  update(previous => {
    const chat = previous.threads.find(t => t.id === id);
    if (!chat) return previous;
    const children = previous.threads
      .filter(
        t =>
          t.botId === deepTaskId &&
          t.taskFrom === id &&
          t.projectId === chat.projectId
      )
      .sort(taskOrder);
    const recovered = children.reduce(recoverTaskDraft, chat);
    const removed = new Set([chat, ...children]);
    return {
      ...previous,
      threads: previous.threads.filter(t => !removed.has(t)),
      deletedThreads: [recovered, ...(previous.deletedThreads ?? [])],
      researchMemory: previous.researchMemory?.filter(
        row => row.threadId !== id
      ),
    };
  });
}

export function restoreChat(update: Update, id: string, projectId?: string) {
  update(previous => {
    const chat = previous.deletedThreads?.find(
      t => t.id === id && t.projectId === projectId
    );
    if (
      !chat ||
      previous.threads.some(t => t.id === id) ||
      (projectId && !previous.projects.some(p => p.id === projectId))
    )
      return previous;
    return {
      ...previous,
      threads: [chat, ...previous.threads],
      deletedThreads: previous.deletedThreads?.filter(t => t !== chat),
    };
  });
}

export function matterRemovalWarning(name: string) {
  return `Deleting “${name}” permanently removes everything in this case from Ordin, including saved and deleted chats, drafts, reviews and copies of evidence. This can’t be undone. Your original files stay where they are outside Ordin.`;
}

/**
 * Removes a matter with its chats, reviews and prepared files. The originals
 * on disk are never touched. The matter leaves the workspace even when the
 * prepared copy could not be cleared, so a failed cleanup cannot strand it.
 */
export async function deleteMatter(
  update: Update,
  threads: WorkspaceState['threads'],
  id: string
) {
  activeResearchFor(id)?.stop();
  for (const thread of threads)
    if (thread.projectId === id) stopThread(thread.id, true);
  let copiesRemoved = false;
  try {
    const result = await window.ordinDiscovery?.deleteProject?.(id);
    copiesRemoved = !!(result?.ok && result.value);
  } catch {
    // Report incomplete cleanup even though the workspace record is removed.
  }
  update(previous => ({
    ...previous,
    projects: previous.projects.filter(project => project.id !== id),
    lessons: previous.lessons?.filter(l => l.projectId !== id),
    researchMemory: previous.researchMemory?.filter(
      row => row.projectId !== id
    ),
    files: previous.files.filter(file => file.projectId !== id),
    threads: previous.threads.filter(thread => thread.projectId !== id),
    deletedThreads: previous.deletedThreads?.filter(t => t.projectId !== id),
    reviews: previous.reviews.filter(review => review.projectId !== id),
  }));
  return { copiesRemoved };
}
