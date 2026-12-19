import type {
  ModelBridge,
  ModelResult,
  ModelSettings,
} from '@affine/electron/ordin-models';
import { useCallback, useEffect, useRef, useState } from 'react';

const bridgeUnavailable =
  'Model settings are available in the Ordin desktop app.';
const unexpectedError = 'Ordin could not complete this request. Try again.';

type ModelOperation = (
  bridge: ModelBridge
) => Promise<ModelResult<ModelSettings>>;
export type RunOperation = (
  owner: string,
  operation: ModelOperation,
  complete?: (success: boolean) => void
) => void;

export function useModelSettings() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [pending, setPending] = useState<string | null>('load');
  const [error, setError] = useState<{ owner: string; message: string } | null>(
    null
  );
  const mounted = useRef(false);
  const writing = useRef(false);
  const sequence = useRef(0);

  const run = useCallback<RunOperation>((owner, operation, complete) => {
    if (writing.current) return;
    const bridge = window.ordinModels;
    if (!bridge) {
      setError({ owner, message: bridgeUnavailable });
      setPending(null);
      complete?.(false);
      return;
    }
    const mutation = owner !== 'load';
    const request = ++sequence.current;
    writing.current = mutation;
    setPending(owner);
    setError(null);
    const current = () => mounted.current && request === sequence.current;
    const finish = (success: boolean) => {
      if (mutation) writing.current = false;
      if (!current()) return;
      setPending(null);
      complete?.(success);
    };
    Promise.resolve()
      .then(() => operation(bridge))
      .then(result => {
        if (current()) {
          if (result.ok) setSettings(result.value);
          else setError({ owner, message: result.error || unexpectedError });
        }
        if (mutation && result.ok)
          window.dispatchEvent(new Event('ordin-models-changed'));
        finish(result.ok);
      })
      .catch(() => {
        if (current()) setError({ owner, message: unexpectedError });
        finish(false);
      });
  }, []);

  const load = useCallback(
    () => run('load', bridge => bridge.getSettings()),
    [run]
  );
  useEffect(() => {
    mounted.current = true;
    load();
    window.addEventListener('ordin-models-changed', load);
    return () => {
      mounted.current = false;
      sequence.current += 1;
      window.removeEventListener('ordin-models-changed', load);
    };
  }, [load]);
  return { settings, pending, error, load, run };
}
