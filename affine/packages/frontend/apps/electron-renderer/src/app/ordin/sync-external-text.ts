import { useEffect, useRef, useState } from 'react';

export type ExternalTextConflict = {
  /** Last text both sides were known to share. */
  base: string;
  /** Newest text in the durable workspace. */
  remote: string;
};

/** Keeps both versions visible and editable without pretending to reconcile them. */
export function keepBothText(local: string, remote: string) {
  if (local === remote) return local;
  if (!local.trim()) return remote;
  if (!remote.trim()) return local;
  return (
    local.trimEnd() +
    '\n\n--- Phone edit kept during sync conflict ---\n' +
    remote.trim() +
    '\n--- End phone edit ---\n'
  );
}

/**
 * Tracks text owned by the durable workspace while it is edited locally.
 * External changes replace clean local state immediately. If the local copy is
 * dirty, the external value is held as a conflict instead of overwriting the
 * editor or being overwritten by the next local save.
 */
export function useExternalText(
  external: string,
  options: { clearDirtyOnEcho?: boolean } = {}
) {
  const [text, setText] = useState(external);
  const [conflict, setConflict] = useState<ExternalTextConflict | undefined>(
    undefined
  );
  const textRef = useRef(external);
  const syncedRef = useRef(external);
  const conflictRef = useRef<ExternalTextConflict | undefined>(undefined);
  const dirtyRef = useRef(false);
  const clearDirtyOnEcho = options.clearDirtyOnEcho !== false;
  const setLocal = (value: string) => {
    if (value !== syncedRef.current) dirtyRef.current = true;
    textRef.current = value;
    setText(value);
  };
  const updateConflict = (value: ExternalTextConflict | undefined) => {
    conflictRef.current = value;
    setConflict(value);
  };
  useEffect(() => {
    if (external === syncedRef.current) return;
    if (external === textRef.current) {
      // This is the durable echo of the local save, not an external edit.
      syncedRef.current = external;
      if (clearDirtyOnEcho) dirtyRef.current = false;
      updateConflict(undefined);
      return;
    }
    if (
      !conflictRef.current &&
      !dirtyRef.current &&
      textRef.current === syncedRef.current
    ) {
      // No unsaved local edit: live-refresh the open view.
      syncedRef.current = external;
      setLocal(external);
      return;
    }
    const base = conflictRef.current?.base ?? syncedRef.current;
    syncedRef.current = external;
    updateConflict({ base, remote: external });
  }, [external, clearDirtyOnEcho]);
  return {
    text,
    conflict,
    setLocal,
    finishEditing() {
      if (!conflictRef.current) {
        dirtyRef.current = false;
        syncedRef.current = textRef.current;
      }
    },
    useRemote() {
      const current = conflictRef.current;
      if (!current) return textRef.current;
      syncedRef.current = current.remote;
      dirtyRef.current = false;
      updateConflict(undefined);
      setLocal(current.remote);
      return current.remote;
    },
    keepLocal() {
      const current = conflictRef.current;
      if (!current) return textRef.current;
      syncedRef.current = current.remote;
      updateConflict(undefined);
      return textRef.current;
    },
    keepBoth() {
      const current = conflictRef.current;
      if (!current) return textRef.current;
      const merged = keepBothText(textRef.current, current.remote);
      syncedRef.current = current.remote;
      updateConflict(undefined);
      setLocal(merged);
      return merged;
    },
  };
}
