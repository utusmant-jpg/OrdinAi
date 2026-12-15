import type { ReactNode } from 'react';

import { stopThread, useThreadRequest } from '../assistant/conversation';
import type { AssistantPageProps, Thread } from '../workspace-state';
import { recoverTaskDraft } from './tasks';

export function BackgroundTask({
  child,
  name,
  sharing,
  update,
}: Pick<AssistantPageProps, 'update'> & {
  child: Thread;
  name: string;
  sharing: ReactNode;
}) {
  const request = useThreadRequest(child.id);
  const running = request && 'pending' in request;
  const label = running
    ? request.caseSharing
      ? 'Waiting for sharing approval'
      : request.activity || 'Working in the background…'
    : request && 'error' in request
      ? request.error
      : 'Interrupted';
  function dismiss() {
    stopThread(child.id, true);
    update(s => {
      const job = s.threads.find(
        t =>
          t.id === child.id &&
          !t.messages.length &&
          t.taskFrom === child.taskFrom
      );
      if (!job) return s;
      return {
        ...s,
        threads: s.threads
          .filter(t => t !== job)
          .map(t => recoverTaskDraft(t, job)),
      };
    });
  }
  return (
    <li className="ag-background">
      <div>
        <strong>{name}</strong>
        <span title={child.draft}>{child.draft}</span>
      </div>
      <div>
        <span role="status" title={label}>
          {label}
        </span>
        <button type="button" className="o-btn" onClick={dismiss}>
          {running ? 'Stop' : 'Dismiss'}
        </button>
      </div>
      {sharing}
    </li>
  );
}
