import type { Attachment, Thread } from '../workspace-state';

export function hasContent(thread: Thread) {
  return Boolean(
    thread.draft.trim() ||
    thread.attachments.length ||
    thread.messages.length ||
    thread.focusFileIds?.length
  );
}

function automaticTitle(thread: Thread) {
  const first = thread.messages[0];
  const text = (first ? first.text : thread.draft).trim().replace(/\s+/g, ' ');
  const source =
    text ||
    (first ? first.attachments : thread.attachments)[0]?.name ||
    'Untitled draft';
  const chars = Array.from(source);
  return chars.length > 64 ? chars.slice(0, 63).join('') + '…' : source;
}

export function editThread(
  previous: Thread,
  changes: Partial<
    Pick<Thread, 'draft' | 'attachments' | 'messages' | 'projectId' | 'botId'>
  >,
  now: number
): Thread {
  const next = { ...previous, ...changes, updatedAt: now };
  if (previous.title === automaticTitle(previous))
    next.title = automaticTitle(next);
  return next;
}

export function savePrompt(
  thread: Thread,
  messageId: string,
  now: number
): Thread {
  if (!thread.draft.trim() && !thread.attachments.length) return thread;
  return editThread(
    thread,
    {
      messages: [
        ...thread.messages,
        {
          id: messageId,
          text: thread.draft.trim(),
          attachments: thread.attachments,
        },
      ],
      draft: '',
      attachments: [],
    },
    now
  );
}

export function fileReferences(
  files: ArrayLike<Pick<File, 'name' | 'size'>>
): Attachment[] {
  return Array.from(files, file => ({
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
  }));
}

export function displaySize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`;
}

/** Fork at a reply, or place an earlier question back into a new composer.
 * Keep original messages and unsent text on their own thread. */
export function branchThread(
  previous: Thread,
  index: number,
  now: number
): Thread | undefined {
  const source = previous.messages[index];
  if (!source?.role) return;
  const editing = source.role === 'user';
  return {
    ...previous,
    id: crypto.randomUUID(),
    taskFrom: undefined,
    title: 'Branch · ' + previous.title.slice(0, 100),
    updatedAt: now,
    messages: previous.messages
      .slice(0, index + (editing ? 0 : 1))
      .map(({ learned: _, ...item }) => ({ ...item, id: crypto.randomUUID() })),
    draft: editing ? source.text : '',
    attachments: editing ? [...source.attachments] : [],
  };
}
