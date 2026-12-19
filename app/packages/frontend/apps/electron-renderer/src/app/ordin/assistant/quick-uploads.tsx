import './quick-uploads.css';

import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { type QuickProgress, readQuickAttachment } from '../agents/attachments';
import type { Attachment } from '../workspace-state';
import { displaySize } from './draft';

const concurrency = 3;
export const pastedTextThreshold = 6000;

type Upload = {
  id: string;
  file: File;
  order: number;
  paste?: boolean;
  progress?: QuickProgress;
  error?: string;
  ready?: Attachment;
};

type Merge = (attachments: Attachment[]) => Attachment[];

export function useQuickUploads(
  enabled: boolean,
  threadId: string | undefined,
  created: RefObject<string | undefined>,
  commit: (merge: Merge) => void
) {
  const [rows, setRows] = useState<Upload[]>([]);
  const active = useRef(new Map<string, AbortController>());
  const order = useRef(new Map<string, number>());
  const serial = useRef(0);
  const scope = useRef(threadId);
  const pasteCount = useRef(0);

  const add = (files: File[], paste = false) => {
    const items = files.map(file => ({
      id: crypto.randomUUID(),
      file,
      order: serial.current++,
      paste,
    }));
    setRows(previous => [...previous, ...items]);
  };

  const paste = (text: string) => {
    const n = ++pasteCount.current;
    const name = 'Pasted text' + (n === 1 ? '' : ' ' + n) + '.md';
    add([new File([text], name, { type: 'text/markdown' })], true);
  };

  const remove = (id: string) => {
    active.current.get(id)?.abort();
    active.current.delete(id);
    setRows(previous => previous.filter(item => item.id !== id));
  };

  const retry = (id: string) => {
    const nextId = crypto.randomUUID();
    setRows(previous =>
      previous.map(item =>
        item.id === id && item.error
          ? { ...item, id: nextId, error: undefined, progress: undefined }
          : item
      )
    );
  };

  const cancelAll = () => {
    for (const job of active.current.values()) job.abort();
    active.current.clear();
    setRows(previous => previous.filter(item => item.error));
  };

  const reset = useCallback(() => {
    for (const job of active.current.values()) job.abort();
    active.current.clear();
    order.current.clear();
    setRows(previous => (previous.length ? [] : previous));
  }, []);

  useLayoutEffect(() => {
    const running = active.current;
    return () => {
      for (const job of running.values()) job.abort();
      running.clear();
    };
  }, []);

  // Creating a draft on the first keystroke (or the first completed file)
  // assigns an ID to the same chat. Any other navigation invalidates all jobs.
  useLayoutEffect(() => {
    const switched =
      scope.current !== threadId &&
      !(scope.current === undefined && threadId === created.current);
    scope.current = threadId;
    if (!enabled || switched) {
      reset();
      return;
    }
    if (!rows.length) {
      order.current.clear();
      return;
    }
    // A keystroke may render before a lower-priority progress update. Hold
    // each slot until its terminal state is visible, avoiding a second upload.
    for (const row of rows) {
      if (row.ready || row.error) active.current.delete(row.id);
    }
    const completed = rows.filter(
      (row): row is typeof row & { ready: NonNullable<typeof row.ready> } =>
        !!row.ready
    );
    if (completed.length) {
      for (const item of completed) order.current.set(item.id, item.order);
      const positions = new Map(order.current);
      // Keep the user's order even when the last item finishes first.
      commit(previous =>
        [...previous, ...completed.map(row => row.ready)].sort(
          (a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1)
        )
      );
      setRows(previous => previous.filter(row => !positions.has(row.id)));
    }

    for (const row of rows) {
      if (active.current.size >= concurrency) break;
      const { id, file } = row;
      if (row.ready || row.error || active.current.has(id)) continue;
      const job = new AbortController();
      active.current.set(id, job);
      const change = (patch: Partial<Upload>) => {
        if (job.signal.aborted) return;
        setRows(previous =>
          previous.map(item => (item.id === id ? { ...item, ...patch } : item))
        );
      };
      change({ progress: { stage: 'Opening', done: 0, total: 0 } });
      let stage = '';
      let last = 0;
      void readQuickAttachment(file, id, job.signal, progress => {
        // Limit repainting for large local copies, never suppressing a
        // stage transition or the last page or frame in a reading.
        const now = performance.now();
        if (
          stage === progress.stage &&
          progress.done < progress.total &&
          now - last < 80
        )
          return;
        stage = progress.stage;
        last = now;
        change({ progress });
      }).then(
        ready => {
          if (job.signal.aborted) return;
          change({ ready });
        },
        error => {
          if (job.signal.aborted) return;
          change({
            error:
              (error instanceof Error && error.message) ||
              'This file could not be read.',
          });
        }
      );
    }
  }, [enabled, threadId, created, reset, rows, commit]);

  return {
    rows,
    reading: rows.some(row => !row.error),
    add,
    paste,
    reset,
    cancelAll,
    remove,
    retry,
  };
}

function progressLabel(value: QuickProgress | undefined) {
  if (!value) return 'Queued';
  const { stage, done, total } = value;
  if (!total) return stage;
  if (stage === 'Copying' || stage === 'Reading text')
    return stage + ' · ' + displaySize(done) + ' of ' + displaySize(total);
  return (
    stage + ' · ' + done.toLocaleString() + ' of ' + total.toLocaleString()
  );
}

function RecoverPaste({ file }: { file: File }) {
  const [message, setMessage] = useState('Copy text');
  const [manual, setManual] = useState<string>();
  if (manual)
    return (
      <textarea
        aria-label={'Select and copy ' + file.name}
        readOnly
        value={manual}
        onFocus={e => e.currentTarget.select()}
      />
    );
  return (
    <button
      type="button"
      className="ok-link"
      onClick={() => {
        file
          .text()
          .then(async text => {
            try {
              await navigator.clipboard.writeText(text);
              setMessage('Copied');
            } catch {
              setManual(text);
            }
          })
          .catch(() => setMessage('Could not read the text. Try again.'));
      }}
    >
      {message}
    </button>
  );
}

export function QuickUploads({
  uploads,
  ready,
}: {
  uploads: ReturnType<typeof useQuickUploads>;
  ready: number;
}) {
  const { rows, remove, retry } = uploads;
  if (!rows.length) return null;
  const busy = rows.filter(row => !row.error).length;
  return (
    <section className="oq-files" aria-label="Attachments in progress">
      <div className="oq-summary">
        <span role="status">
          {busy
            ? busy === 1
              ? 'Reading file'
              : 'Reading files'
            : 'Could not attach'}
          {ready > 0 && ' · ' + ready + ' ready'}
          {busy > 1 && ' · ' + busy + ' remaining'}
          {rows.length > busy && ' · ' + (rows.length - busy) + ' skipped'}
        </span>
        {busy > 1 && (
          <button className="ok-link" type="button" onClick={uploads.cancelAll}>
            Cancel all
          </button>
        )}
      </div>
      <ul>
        {rows.map(({ id, file, paste, progress, error }) => (
          <li key={id}>
            <div className="oq-file">
              <span title={file.name}>{file.name}</span>
              <small>{displaySize(file.size)}</small>
              {!error && <small>{progressLabel(progress)}</small>}
            </div>
            {error ? (
              <>
                {paste && <RecoverPaste file={file} />}
                <button
                  type="button"
                  className="ok-link"
                  aria-label={'Retry ' + file.name}
                  onClick={() => retry(id)}
                >
                  Retry
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="ok-link"
              aria-label={(error ? 'Dismiss ' : 'Cancel ') + file.name}
              onClick={() => remove(id)}
            >
              {error ? 'Dismiss' : 'Cancel'}
            </button>
            {error ? (
              <div role="alert">{error}</div>
            ) : progress ? (
              <progress
                aria-label={'Reading ' + file.name}
                value={progress.total ? progress.done : undefined}
                max={progress.total || 1}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
