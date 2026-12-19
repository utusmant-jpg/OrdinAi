import type { ModelSettings } from '@affine/electron/ordin-models';
import { AccountIcon, DoneIcon, OpenInNewIcon } from '@blocksuite/icons/rc';
import { useRef, useState } from 'react';

import { Status } from '../ui/kit';
import type { RunOperation } from './use-model-settings';

const USAGE_PAGE = 'https://chatgpt.com/settings/usage';
const WELCOMED = 'ordin.chatgpt.welcomed';

/**
 * Connects counsel's ChatGPT plan. Signing in happens on OpenAI's page in the
 * browser; Ordin never sees the password. Requests are then paid from the
 * plan, within the limits counsel sets in ChatGPT's own settings.
 */
export function ChatGptConnection({
  settings,
  busy,
  error,
  run,
}: {
  settings: ModelSettings;
  busy: string | null;
  error?: string;
  run: RunOperation;
}) {
  const provider = settings.providers.chatgpt ?? {
    connected: false,
    models: [],
  };
  const { connected, models, account, sessionOnly, paused } = provider;
  const [managing, setManaging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const cancelled = useRef(false);
  const signingIn = busy === 'chatgpt-signin';
  const available = !!window.ordinModels?.signInChatGpt;
  const signIn = () => {
    if (busy) return;
    cancelled.current = false;
    run('chatgpt-signin', async bridge => {
      const result = bridge.signInChatGpt
        ? await bridge.signInChatGpt()
        : await bridge.getSettings();
      if (!result.ok && cancelled.current) return bridge.getSettings();
      if (result.ok && !localStorage.getItem(WELCOMED)) {
        localStorage.setItem(WELCOMED, '1');
        setWelcome(true);
      }
      return result;
    });
  };
  const cancel = () => {
    cancelled.current = true;
    window.ordinModels?.cancelSignIn?.().catch(() => {});
  };
  return (
    <section
      className="ordin-account ordin-settings-card"
      aria-label="ChatGPT plan"
      data-connected={connected || undefined}
    >
      <div className="ordin-account-head">
        <span
          className="ordin-settings-mark"
          data-tone={connected && !paused ? 'success' : undefined}
          aria-hidden="true"
        >
          {connected ? <DoneIcon /> : <AccountIcon />}
        </span>
        <div className="ordin-account-summary">
          <h3>{connected ? 'Connected to ChatGPT' : 'ChatGPT plan'}</h3>
          <p role="status" className="ordin-account-status">
            {paused && <Status tone="warning">Paused</Status>}
            <span>
              {paused
                ? 'Ordin is not using this account until you resume it.'
                : connected
                  ? 'Signed in' +
                    (account ? ' as ' + account : '') +
                    (sessionOnly
                      ? '. Kept until you close Ordin.'
                      : '. Saved securely on this computer.')
                  : 'Not signed in'}
            </span>
          </p>
        </div>
        {!removing && (
          <div className="ordin-setting-actions">
            <button
              type="button"
              className="o-btn"
              disabled={!!busy}
              aria-expanded={managing}
              onClick={() => setManaging(!managing)}
            >
              {managing ? 'Done' : 'Manage'}
            </button>
            {connected && (
              <button
                type="button"
                className="o-btn"
                data-variant="ghost"
                disabled={!!busy}
                onClick={() => setRemoving(true)}
              >
                Disconnect
              </button>
            )}
          </div>
        )}
      </div>
      {managing && !removing && (
        <div className="ordin-account-manage">
          {connected && (
            <p className="ordin-setting-hint">
              {models.length} {models.length === 1 ? 'model' : 'models'}{' '}
              available. Your ChatGPT plan pays for chat, writing and the
              documents, slides and pictures Ordin makes. Recordings need a
              second account, because ChatGPT plans do not write down audio for
              other apps.
            </p>
          )}
          <div className="ordin-setting-actions">
            {connected && (
              <a
                className="o-btn"
                href={USAGE_PAGE}
                target="_blank"
                rel="noreferrer"
              >
                Usage and limits
                <OpenInNewIcon aria-hidden="true" />
              </a>
            )}
            {connected && (
              <button
                type="button"
                className="o-btn"
                disabled={!!busy}
                onClick={() =>
                  run('chatgpt-refresh', bridge => bridge.refresh('chatgpt'))
                }
              >
                {busy === 'chatgpt-refresh' ? 'Refreshing…' : 'Refresh models'}
              </button>
            )}
            {signingIn ? (
              <button type="button" className="o-btn" onClick={cancel}>
                Cancel sign-in
              </button>
            ) : (
              <button
                type="button"
                className="o-btn"
                data-variant={connected ? undefined : 'primary'}
                disabled={!!busy || !available}
                onClick={signIn}
              >
                {connected ? 'Sign in again' : 'Sign in with ChatGPT'}
              </button>
            )}
            {connected && window.ordinModels?.setPaused && (
              <button
                type="button"
                className="o-btn"
                disabled={!!busy}
                onClick={() =>
                  run('chatgpt-pause', bridge => {
                    if (!bridge.setPaused)
                      throw new Error('This setting is unavailable.');
                    return bridge.setPaused('chatgpt', !paused);
                  })
                }
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
            )}
          </div>
        </div>
      )}
      {signingIn && (
        <div className="ordin-setting-key">
          <p role="status" className="ordin-signin-wait">
            <span className="o-spinner" aria-hidden="true" />
            Finish signing in on the ChatGPT page that opened in your browser,
            allow Ordin to use your plan, then come back here.
          </p>
        </div>
      )}
      {!connected && !signingIn && (
        <div className="ordin-setting-key">
          <p className="ordin-setting-hint">
            Works with ChatGPT Plus and Pro. Your plan pays for chat, writing
            and the documents, slides and pictures Ordin makes. Recordings need
            a second account, because ChatGPT plans do not write down audio for
            other apps.
          </p>
        </div>
      )}
      {removing && (
        <div className="ordin-setting-key ordin-setting-confirm">
          <p>
            <strong>Disconnect ChatGPT?</strong>
          </p>
          <p className="ordin-setting-hint">
            Ordin signs out and stops using your plan. Your cases and files are
            not changed. To remove Ordin from your ChatGPT account completely,
            use ChatGPT Settings.
          </p>
          <div className="ordin-setting-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              disabled={!!busy}
              onClick={() =>
                run(
                  'chatgpt-remove',
                  bridge => bridge.disconnect('chatgpt'),
                  ok => {
                    if (ok) setRemoving(false);
                  }
                )
              }
            >
              Sign out
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              onClick={() => setRemoving(false)}
            >
              Keep signed in
            </button>
          </div>
        </div>
      )}
      {welcome && (
        <div
          className="ordin-setting-key"
          role="dialog"
          aria-label="You're using your ChatGPT plan"
        >
          <p className="ordin-setting-hint">
            <strong>You’re using your ChatGPT plan.</strong> Ordin now uses your
            plan where it can. You decide how much Ordin may use in{' '}
            <a href={USAGE_PAGE} target="_blank" rel="noreferrer">
              ChatGPT Settings › Usage
            </a>
            .
          </p>
          <button
            type="button"
            className="o-btn"
            onClick={() => setWelcome(false)}
          >
            Got it
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="ordin-setting-error">
          {error}
        </p>
      )}
    </section>
  );
}
