import './westlaw-session.css';

import {
  neutralizeSystemMessage,
  type ResearchPortalSessionStatus,
  type ResearchProvider,
  researchProviderDefinition,
  type WestlawSessionStatus,
} from '@affine/electron/ordin-research';
import { OpenInNewIcon } from '@blocksuite/icons/rc';
import { useEffect, useRef, useState } from 'react';

import { LearnMore } from './settings/learn-more';

/**
 * What the lawyer needs to do, if anything. A closed or ready window needs
 * nothing, so it shows no status line.
 */
function description(
  provider: ResearchProvider,
  status: ResearchPortalSessionStatus
) {
  const label = researchProviderDefinition(provider).label;
  switch (status) {
    case 'loading':
      return 'Opening ' + label + '…';
    case 'sign-in':
      return (
        'Sign in to ' + label + ' in the window Ordin opened, then press Done.'
      );
    case 'client-id':
      return (
        label +
        ' asks for a client ID for billing. Choose one in its window, then press Done.'
      );
    case 'other-page':
      return (
        'The ' +
        label +
        ' window is on another page, such as your firm’s sign-in. Finish there.'
      );
    case 'load-failed':
      return (
        label +
        (provider === 'westlaw'
          ? ' did not load. Try again, or open it in your browser.'
          : ' did not load. Check your connection and try signing in again.')
      );
    default:
      return undefined;
  }
}

type SessionProps = { provider: ResearchProvider; disabled?: boolean };

export function ResearchProviderSession(props: SessionProps) {
  // A previous library's session or error must never appear for a different library.
  return <Session key={props.provider} {...props} />;
}

function Session({ provider, disabled }: SessionProps) {
  const api = window.ordinResearch;
  const definition = researchProviderDefinition(provider);
  // A focus event can race a poll or an explicit sign-in check. Only apply
  // the most recent status, and let user actions win over background polls.
  const generation = useRef(0);
  const busy = useRef(false);
  const [status, setStatus] = useState<ResearchPortalSessionStatus>();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  // The answer to "Done": signed in (green) or what is still missing (red).
  const [checked, setChecked] = useState<'ready' | 'not-ready'>();

  useEffect(() => {
    if (!api || disabled || typeof api.providerSessionStatus !== 'function')
      return;
    let active = true;
    function refresh() {
      if (!api || busy.current) return;
      const request = ++generation.current;
      api
        .providerSessionStatus(provider)
        .then(result => {
          if (active && request === generation.current)
            setStatus(result.ok ? result.value : undefined);
        })
        .catch(() => {
          if (active && request === generation.current) setStatus(undefined);
        });
    }
    refresh();
    const timer = window.setInterval(refresh, 1500);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [api, disabled, provider]);

  async function done() {
    if (!api?.finishProviderSignIn || disabled || busy.current) return;
    busy.current = true;
    generation.current++;
    setPending(true);
    setError('');
    setNote('');
    try {
      const result = await api.finishProviderSignIn(provider);
      if (!result.ok) {
        setChecked('not-ready');
        setError(neutralizeSystemMessage(result.error));
        return;
      }
      setStatus(result.value);
      setChecked(result.value === 'provider-page' ? 'ready' : 'not-ready');
      if (result.value !== 'provider-page')
        setError(
          'Not signed in yet. ' +
            (description(provider, result.value) ??
              'Finish signing in to ' +
                definition.label +
                ' in its window, then press Done.')
        );
    } catch {
      setChecked('not-ready');
      setError('Could not check ' + definition.label + '. Try again.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const signedIn = status === 'provider-page';
  useEffect(() => {
    if (!signedIn) return;
    setChecked(undefined);
    setError('');
  }, [signedIn]);
  const waiting =
    status === 'sign-in' ||
    status === 'client-id' ||
    status === 'other-page' ||
    status === 'loading';

  async function open(external: boolean) {
    if (!api || disabled || busy.current) return;
    busy.current = true;
    generation.current++;
    setPending(true);
    setNote('');
    setError('');
    try {
      const result = await (external
        ? api.openWestlawInBrowser()
        : api.recoverProviderSession(provider));
      if (!result.ok) {
        setError(neutralizeSystemMessage(result.error));
        return;
      }
      if (!result.value) {
        setError('Could not open ' + definition.label + '. Try again.');
        return;
      }
      if (external)
        setNote(
          'Opened in your default browser. Ordin can’t check that session.'
        );
      else {
        const current = await api.providerSessionStatus(provider);
        setStatus(current.ok ? current.value : undefined);
        if (!current.ok) setError(neutralizeSystemMessage(current.error));
      }
    } catch {
      setError('Could not open or check ' + definition.label + '. Try again.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <div className="ordin-westlaw-session">
      {signedIn ? (
        <p role="status" className="ordin-westlaw-status" data-tone="success">
          <span className="ordin-westlaw-dot" aria-hidden="true" />
          Signed in to {definition.label}.
        </p>
      ) : (
        !error &&
        status &&
        description(provider, status) && (
          <p
            role="status"
            className="ordin-westlaw-status"
            data-tone={status === 'load-failed' ? 'danger' : undefined}
          >
            {status === 'load-failed' && (
              <span className="ordin-westlaw-dot" aria-hidden="true" />
            )}
            {description(provider, status)}
          </p>
        )
      )}
      <div className="ordin-westlaw-actions">
        {waiting && api?.finishProviderSignIn ? (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            data-variant="primary"
            disabled={disabled || pending}
            onClick={() => void done()}
          >
            {pending && <span className="o-spinner" aria-hidden="true" />}
            Done
          </button>
        ) : (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            disabled={!api || disabled || pending}
            onClick={() => void open(false)}
          >
            {pending && <span className="o-spinner" aria-hidden="true" />}
            {status === 'load-failed' || status === 'sign-in'
              ? 'Sign in to ' + definition.label
              : 'Open ' + definition.label}
          </button>
        )}
        {provider === 'westlaw' && status === 'load-failed' && (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            title="Ordin cannot check a session in your default browser."
            disabled={!api || disabled || pending}
            onClick={() => void open(true)}
          >
            <OpenInNewIcon aria-hidden="true" />
            Open in default browser
          </button>
        )}
      </div>
      <LearnMore>
        <p>
          Sign in directly in the library window. If the library asks for a
          client ID for billing, choose it there before continuing.
        </p>
      </LearnMore>
      {note && (
        <p role="status" className="ordin-westlaw-feedback">
          {note}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="ordin-westlaw-feedback"
          data-tone={checked === 'not-ready' ? 'danger' : undefined}
        >
          {checked === 'not-ready' && (
            <span className="ordin-westlaw-dot" aria-hidden="true" />
          )}
          {error}
        </p>
      )}
    </div>
  );
}

export function WestlawSession({ disabled }: { disabled?: boolean }) {
  return <ResearchProviderSession provider="westlaw" disabled={disabled} />;
}

export type { WestlawSessionStatus };
