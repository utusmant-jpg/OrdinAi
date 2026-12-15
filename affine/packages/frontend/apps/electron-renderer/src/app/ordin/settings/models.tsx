import { type EvidenceSettings } from '@affine/electron/ordin-evidence';
import {
  KEYED_PROVIDER_IDS,
  type ModelSelection,
  type ModelSettings,
  PROVIDER_IDS,
  type ProviderId,
  PROVIDERS,
  supportsClaudeEffort,
} from '@affine/electron/ordin-models';
import { formatCost, modelPrice } from '@affine/electron/ordin-pricing';
import {
  AccountIcon,
  ArrowRightSmallIcon,
  DoneIcon,
  InformationIcon,
  OpenInNewIcon,
  PlusIcon,
} from '@blocksuite/icons/rc';
import { useEffect, useRef, useState } from 'react';

import { recommendedModel, shortModelName } from '../model-menu';
import { Status } from '../ui/kit';
import { ChatGptConnection } from './chatgpt-connection';
import {
  type EvidenceChoiceKey,
  evidenceModelName,
  JobModelRows,
} from './job-models';
import { Fold } from './learn-more';
import { ModelChoice, modelKey, textOptions } from './model-choice';
import { SpendingSummary } from './spending';
import { type RunOperation, useModelSettings } from './use-model-settings';

const names = Object.fromEntries(
  PROVIDER_IDS.map(id => [id, PROVIDERS[id].name])
) as Record<ProviderId, string>;
const keyPages = Object.fromEntries(
  PROVIDER_IDS.map(id => [id, PROVIDERS[id].keyPage])
) as Record<ProviderId, string>;
// A provider that uses another's key (the gateway's zero-data-retention list)
// has no card of its own: it is connected and removed with that key.
const cardIds = PROVIDER_IDS.filter(id => KEYED_PROVIDER_IDS.includes(id));
// The services a lawyer is most likely to hold a key for come first.
const keyOrder: ProviderId[] = ['openai', 'gemini', 'anthropic', 'openrouter'];
const keyIds = [
  ...keyOrder.filter(id => cardIds.includes(id)),
  ...cardIds.filter(id => id !== 'chatgpt' && !keyOrder.includes(id)),
];

/**
 * Turns on cloud reading of evidence with the models Ordin recommends, after
 * counsel agreed to it while connecting a provider. Settings left as they
 * were if anything is missing; the Evidence page can still turn it on.
 */
async function allowEvidenceReading() {
  const api = window.ordinEvidence;
  try {
    const current = await api?.getSettings();
    if (!api || !current?.ok || !current.value.connected) return false;
    if (current.value.preferences.cloudEnabled) return true;
    if (
      !current.value.preferences.visualModel &&
      !current.value.preferences.transcriptionModel
    )
      return false;
    const saved = await api.saveSettings({
      ...current.value.preferences,
      cloudEnabled: true,
    });
    return saved.ok && saved.value.preferences.cloudEnabled;
  } catch {
    return false;
  }
}

function ProviderConnection({
  provider,
  settings,
  onCancel,
  busy,
  error,
  run,
}: {
  provider: ProviderId;
  onCancel?: () => void;
  settings: ModelSettings;
  busy: string | null;
  error?: string;
  run: RunOperation;
}) {
  const { connected, models, sessionOnly, paused } = settings.providers[
    provider
  ] ?? {
    connected: false,
    models: [],
  };
  // The gateway's zero-data-retention models are a provider of their own in
  // every model menu; its card shows how many there are.
  const zeroRetention =
    provider === 'vercel'
      ? (settings.providers['vercel-zdr']?.models.length ?? 0)
      : 0;
  const tokenPass =
    provider === 'vercel'
      ? (settings.providers['vercel-pass']?.models.length ?? 0)
      : 0;
  const [managing, setManaging] = useState(false);
  const [mode, setMode] = useState<'key' | 'remove' | null>(
    connected ? null : 'key'
  );
  const [hasKey, setHasKey] = useState(false);
  const [activationFailed, setActivationFailed] = useState(false);
  const activate = async () => {
    setActivationFailed(!(await allowEvidenceReading()));
  };
  const readsMedia = provider !== 'deepseek';
  const input = useRef<HTMLInputElement>(null);
  const name = names[provider];
  const connect = () => {
    if (busy || !input.current) return;
    const key = input.current.value.trim();
    if (!key) return;
    input.current.value = '';
    setHasKey(false);

    run(
      provider + '-connect',
      async bridge => {
        const result = await bridge.connect(provider, key);
        if (result.ok && readsMedia) await activate();
        return result;
      },
      ok => {
        if (ok) {
          setMode(null);
          setManaging(false);
        } else input.current?.focus();
      }
    );
  };
  const refresh = () =>
    run(provider + '-refresh', bridge => bridge.refresh(provider));
  const remove = () =>
    run(
      provider + '-remove',
      bridge => bridge.disconnect(provider),
      ok => {
        if (ok) {
          setActivationFailed(false);
          setManaging(false);

          setMode(null);
        }
      }
    );
  const keyId = 'ordin-key-' + provider;
  return (
    <section
      className="ordin-account ordin-settings-card"
      aria-label={name}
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
          <h3>{connected ? 'Connected to ' + name : 'Connect ' + name}</h3>
          <p role="status" className="ordin-account-status">
            {paused && <Status tone="warning">Paused</Status>}
            <span>
              {paused
                ? 'Ordin is not using this account until you resume it.'
                : connected
                  ? sessionOnly
                    ? 'Kept until you close Ordin'
                    : 'Your key is saved securely on this computer.'
                  : PROVIDERS[provider].note}
            </span>
          </p>
        </div>
        {connected && !mode && (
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
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              disabled={!!busy}
              onClick={() => setMode('remove')}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
      {connected && managing && !mode && (
        <div className="ordin-account-manage">
          <p className="ordin-setting-hint">
            {models.length} {models.length === 1 ? 'model' : 'models'} available
            {zeroRetention
              ? ` · ${zeroRetention} with zero data retention`
              : ''}
            {tokenPass ? ` · ${tokenPass} on Token Pass` : ''}
          </p>
          <div className="ordin-setting-actions">
            {!paused && (
              <button
                type="button"
                className="o-btn"
                disabled={!!busy}
                onClick={refresh}
              >
                {busy === provider + '-refresh'
                  ? 'Refreshing…'
                  : 'Refresh models'}
              </button>
            )}
            <button
              type="button"
              className="o-btn"
              disabled={!!busy}
              onClick={() => {
                setHasKey(false);
                setMode('key');
              }}
            >
              Replace key
            </button>
            {window.ordinModels?.setPaused && (
              <button
                type="button"
                className="o-btn"
                disabled={!!busy}
                onClick={() =>
                  run(provider + '-pause', bridge => {
                    if (!bridge.setPaused)
                      throw new Error('This setting is unavailable.');
                    return bridge.setPaused(provider, !paused);
                  })
                }
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
            )}
          </div>
          <p className="ordin-setting-hint">
            Pausing stops new requests to {name}. Requests already running can
            finish.
          </p>
        </div>
      )}
      {mode === 'key' && (
        <div className="ordin-setting-key">
          <div className="ordin-setting-field">
            <label htmlFor={keyId}>{name} API key</label>
            <input
              className="ordin-field ordin-key-input"
              id={keyId}
              ref={input}
              type="password"
              autoFocus
              disabled={!!busy}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Paste your key here"
              aria-describedby={keyId + '-help'}
              aria-invalid={error ? true : undefined}
              onChange={event =>
                setHasKey(Boolean(event.currentTarget.value.trim()))
              }
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                  connect();
              }}
            />
            {error && (
              <p role="alert" className="ordin-setting-error">
                {error}
              </p>
            )}
            <p className="ordin-setting-hint" id={keyId + '-help'}>
              A key is a long code from {name} that lets Ordin use your account.
              Ordin checks it by asking {name} which models you can use. No case
              files are sent for this check.{' '}
              <a href={keyPages[provider]} target="_blank" rel="noreferrer">
                Get a key from {name}{' '}
                <OpenInNewIcon aria-hidden="true" width={15} height={15} />
              </a>
            </p>
          </div>
          {readsMedia && (
            <div className="ok-note ordin-setting-notice">
              <InformationIcon aria-hidden="true" />
              <p>
                Connecting starts automatic reading of your case files. {name}{' '}
                then receives PDF pages, photos, video frames and audio from
                your cases. {name} may charge you for this.
              </p>
            </div>
          )}
          <div className="ordin-setting-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="lg"
              disabled={!!busy || !hasKey}
              onClick={connect}
            >
              {busy === provider + '-connect'
                ? 'Verifying…'
                : 'Verify and save'}
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              data-size="lg"
              disabled={!!busy}
              onClick={() => {
                setHasKey(false);

                setMode(null);
                if (!connected) onCancel?.();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {mode === 'remove' && (
        <div className="ordin-setting-key ordin-setting-confirm">
          <p>
            <strong>Disconnect {name}?</strong>
          </p>
          <p className="ordin-setting-hint">
            Ordin removes the saved key from this computer and stops using this
            account. Your cases and files are not changed. You can connect again
            at any time.
          </p>
          <div className="ordin-setting-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              disabled={!!busy}
              onClick={remove}
            >
              {busy === provider + '-remove'
                ? 'Disconnecting…'
                : 'Disconnect ' + name}
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              disabled={!!busy}
              onClick={() => setMode(null)}
            >
              Keep connected
            </button>
          </div>
        </div>
      )}
      {connected && activationFailed && (
        <p role="alert" className="ordin-setting-error">
          {name} is connected, but Ordin could not confirm automatic reading.
          Open Reading your files in Settings and press Save.
        </p>
      )}
      {error && mode !== 'key' && (
        <p role="alert" className="ordin-setting-error">
          {error}
        </p>
      )}
    </section>
  );
}

/** Loads and saves which model reads documents and recordings. */
function useEvidenceModels() {
  const [undo, setUndo] = useState<{
    key: EvidenceChoiceKey;
    previous: string | number;
  }>();
  const [settings, setSettings] = useState<EvidenceSettings>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const api = window.ordinEvidence;
  useEffect(() => {
    let live = true;
    const load = () => {
      if (!api) return;
      const id = ++sequence.current;
      void api
        .getSettings()
        .then(result => {
          if (!live || id !== sequence.current) return;
          if (result.ok) setSettings(result.value);
          else setError(result.error);
        })
        .catch(() => {
          if (live && id === sequence.current)
            setError('Could not load the models that read your files.');
        });
    };
    load();
    // Connecting or removing an account changes which models can be chosen.
    window.addEventListener('ordin-models-changed', load);
    return () => {
      live = false;
      window.removeEventListener('ordin-models-changed', load);
    };
  }, [api]);
  function save(
    key: EvidenceChoiceKey,
    value: string | number,
    revert = false
  ) {
    if (!api || !settings || pending) return;
    setPending(true);
    setError('');
    setNotice('');
    ++sequence.current;
    api
      .saveSettings({ ...settings.preferences, [key]: value })
      .then(result => {
        if (result.ok) {
          setSettings(result.value);
          setUndo(
            revert
              ? undefined
              : {
                  key,
                  previous: settings.preferences[key] ?? '',
                }
          );
          setNotice('Processing model saved.');
        } else setError(result.error);
      })
      .catch(() => setError('Could not save your choice. Try again.'))
      .finally(() => setPending(false));
  }
  return { api, settings, pending, error, notice, undo, save };
}
type EvidenceModels = ReturnType<typeof useEvidenceModels>;

/** One sentence that says which AI does which job, with no model IDs. */
function SetupSentence({
  settings,
  evidence,
}: {
  settings: ModelSettings;
  evidence?: EvidenceSettings;
}) {
  const chat = settings.defaultModel;
  const account = chat && settings.providers[chat.provider];
  const visual = evidence?.preferences.visualModel;
  const audio = evidence?.preferences.transcriptionModel;
  const recommended =
    !!chat &&
    !!account &&
    recommendedModel(chat.provider, account) === chat.model &&
    (!evidence ||
      ((!evidence.recommendedVisualModel ||
        evidence.recommendedVisualModel === visual) &&
        (!evidence.recommendedTranscriptionModel ||
          evidence.recommendedTranscriptionModel === audio)));
  return (
    <div className="ordin-settings-card ordin-setup">
      <p className="ordin-setup-sentence">
        {chat ? (
          <>
            Ordin uses <strong>{shortModelName(chat.model)}</strong> for chat
            and writing
          </>
        ) : (
          <>No model is chosen for chat and writing yet</>
        )}
        {evidence &&
          (visual ? (
            <>
              , <strong>{evidenceModelName(visual)}</strong> to read documents,
              photos and video
            </>
          ) : (
            <>, nothing yet to read documents and photos</>
          ))}
        {evidence &&
          (audio ? (
            <>
              , and <strong>{evidenceModelName(audio)}</strong> to write down
              recordings
            </>
          ) : (
            <>, and nothing yet to write down recordings</>
          ))}
        .
      </p>
      <p className="ordin-setting-hint">
        {recommended
          ? 'This is the setup Ordin recommends for your account. Most people never need to change it.'
          : 'You can switch the model for one chat inside that chat.'}
      </p>
    </div>
  );
}

function DefaultModels({
  settings,
  busy,
  run,
  error,
  onConnections,
}: {
  settings: ModelSettings;
  busy: boolean;
  error?: string;
  run: RunOperation;
  onConnections: () => void;
}) {
  const options = textOptions(settings);
  const [undo, setUndo] = useState<{
    previous: ModelSelection | null;
  }>();
  function save(next: ModelSelection | null, revert = false) {
    const previous = settings.defaultModel ?? null;
    if (busy || !next) return;
    run(
      'default',
      bridge => bridge.setDefault(next),
      ok => {
        if (ok) setUndo(revert ? undefined : { previous });
      }
    );
  }
  const title = 'Chat and writing';
  const id = modelKey(settings.defaultModel);
  const missing = id && !options.some(item => item.value === id);
  return (
    <>
      <div className="ordin-setting-row">
        <span className="ordin-setting-text">
          <strong>{title}</strong>
          <span>Answers, summaries and new documents.</span>
          {missing && (
            <span className="ordin-setting-warn">
              This model is no longer available. Choose another one.
            </span>
          )}
        </span>
        <ModelChoice
          label={title + ' model'}
          title={title}
          disabled={busy}
          options={options}
          value={id}
          onConnections={onConnections}
          onChange={value =>
            save(options.find(item => item.value === value)?.selection ?? null)
          }
        />
      </div>
      {window.ordinModels?.setClaudeEffort &&
        settings.providers.anthropic?.models.some(supportsClaudeEffort) && (
          <label className="ordin-setting-row ordin-effort">
            <span className="ordin-setting-text">
              <strong>How hard Claude thinks</strong>
              <span>
                For Claude chat models from Anthropic. Automatic lets Claude
                decide step by step.
              </span>
            </span>
            <select
              className="ordin-field"
              disabled={busy}
              aria-label="Claude reasoning effort"
              value={settings.claudeEffort ?? 'auto'}
              onChange={e => {
                const v = e.currentTarget.value;
                const effort =
                  v === 'medium' || v === 'high' || v === 'low' ? v : null;
                run('effort-default', bridge => {
                  if (!bridge.setClaudeEffort)
                    throw new Error('This setting is unavailable.');
                  return bridge.setClaudeEffort(effort);
                });
              }}
            >
              <option value="auto">Automatic</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
        )}
      {undo && (
        <div className="ordin-setting-saved" role="status">
          <DoneIcon aria-hidden="true" />
          Chat default saved.
          {undo.previous &&
            options.some(item => item.value === modelKey(undo.previous)) && (
              <button
                type="button"
                className="o-btn"
                data-size="sm"
                disabled={busy}
                onClick={() => save(undo.previous, true)}
              >
                Undo
              </button>
            )}
        </div>
      )}
      {error && (
        <p role="alert" className="ordin-setting-error">
          {error}
        </p>
      )}
    </>
  );
}

function EvidenceTaskModels({
  evidence,
  onConnections,
}: {
  evidence: EvidenceModels;
  onConnections: () => void;
}) {
  const { api, settings, pending, error, notice, undo, save } = evidence;
  if (!api) return null;
  if (!settings)
    return error ? (
      <p role="alert" className="ordin-setting-error">
        {error}
      </p>
    ) : (
      <p role="status" className="ordin-settings-loading">
        <span className="o-spinner" aria-hidden="true" />
        Loading the models that read your files…
      </p>
    );
  return (
    <>
      <JobModelRows
        view="models"
        onConnections={onConnections}
        settings={settings}
        preferences={settings.preferences}
        disabled={pending || !settings.connected}
        onChange={save}
      />
      {!settings.preferences.cloudEnabled && (
        <p className="ordin-setting-hint">
          Automatic reading is off. Turn it on in Reading your files.
        </p>
      )}
      {notice && (
        <p role="status" className="ordin-setting-saved">
          <DoneIcon aria-hidden="true" />
          {notice}{' '}
          {undo && (
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              disabled={pending}
              onClick={() => save(undo.key, undo.previous, true)}
            >
              Undo
            </button>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="ordin-setting-error">
          {error}
        </p>
      )}
    </>
  );
}

/** What the chosen models cost, kept out of sight until it is asked for. */
function Costs({
  settings,
  evidence,
}: {
  settings: ModelSettings;
  evidence?: EvidenceSettings;
}) {
  const chat = settings.defaultModel;
  const price = chat && modelPrice(chat.provider, chat.model);
  const rate = !chat
    ? ''
    : chat.provider === 'vercel-pass'
      ? price
        ? formatCost(price.input) +
          ' in · ' +
          formatCost(price.output) +
          ' out, in plan credit per million tokens'
        : 'Token Pass while credit lasts'
      : chat.provider === 'chatgpt'
        ? 'Included in your ChatGPT plan'
        : price
          ? formatCost(price.input) +
            ' in · ' +
            formatCost(price.output) +
            ' out, per million tokens'
          : 'Estimate unavailable';
  return (
    <>
      <p className="ordin-setting-hint">
        Your AI service bills you directly. These are estimates from published
        prices, so your plan or discounts may differ. A “token” is a piece of a
        word; a page of text is several hundred tokens.
      </p>
      <h4 className="ordin-settings-subtitle">What each kind of work costs</h4>
      <div className="ordin-setting-rows">
        {chat && (
          <div className="ordin-setting-row">
            <span className="ordin-setting-text">
              <strong>Chat and writing</strong>
              <span>
                {shortModelName(chat.model)} · {names[chat.provider]}
              </span>
            </span>
            <span className="ordin-job-cost">{rate}</span>
          </div>
        )}
        {evidence && (
          <JobModelRows
            view="spending"
            settings={evidence}
            preferences={evidence.preferences}
            disabled
            onChange={() => {}}
          />
        )}
      </div>
      <SpendingSummary />
    </>
  );
}

/** A large card for one way to connect, saying what is needed and what happens. */
function ChoiceCard({
  id,
  title,
  need,
  then,
  expanded,
  disabled,
  onClick,
}: {
  id: string;
  title: string;
  need: string;
  then: string;
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="ordin-choice"
      aria-labelledby={id + '-title'}
      aria-describedby={id + '-detail'}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="ordin-choice-title" id={id + '-title'}>
        {title}
      </span>
      <span className="ordin-choice-detail" id={id + '-detail'}>
        <span>
          <b>You need:</b> {need}
        </span>
        <span>
          <b>What happens:</b> {then}
        </span>
      </span>
      <span className="ordin-choice-go" aria-hidden="true">
        {expanded === undefined ? 'Sign in' : 'Choose'}
        <ArrowRightSmallIcon />
      </span>
    </button>
  );
}

function Connections({
  settings,
  busy,
  error,
  run,
}: {
  settings: ModelSettings;
  busy: string | null;
  error: { owner: string; message: string } | null;
  run: RunOperation;
}) {
  const [keys, setKeys] = useState(false);
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState<ProviderId>();
  const cancelled = useRef(false);
  const connected = cardIds.filter(id => settings.providers[id]?.connected);
  useEffect(() => {
    if (adding && settings.providers[adding]?.connected) {
      setAdding(undefined);
      setMore(false);
    }
  }, [adding, settings]);
  const available = keyIds.filter(id => !connected.includes(id));
  const signIns = (['chatgpt', 'openrouter'] as const).filter(
    id =>
      !connected.includes(id) &&
      (id === 'chatgpt'
        ? window.ordinModels?.signInChatGpt
        : window.ordinModels?.signInOpenRouter)
  );
  const signIn = (id: 'openrouter' | 'chatgpt') => {
    cancelled.current = false;
    run(id + '-signin', async bridge => {
      const signIn =
        id === 'chatgpt' ? bridge.signInChatGpt : bridge.signInOpenRouter;
      if (!signIn) throw new Error('This sign-in method is unavailable.');
      const response = await signIn.call(bridge);
      return !response.ok && cancelled.current
        ? bridge.getSettings()
        : response;
    });
  };
  const signing = signIns.find(id => busy === id + '-signin');
  const choosing = !adding || connected.includes(adding);
  const canAdd = available.length > 0 || signIns.length > 0;
  const first = connected.length === 0;
  return (
    <section
      className="ordin-settings-group"
      aria-label="AI accounts"
      id="ordin-ai-accounts"
      tabIndex={-1}
    >
      <h3 className="ordin-settings-group-title">
        {first
          ? 'Connect your AI account'
          : connected.length === 1
            ? 'Your AI account'
            : 'Your AI accounts'}
      </h3>
      <p className="ordin-settings-group-desc">
        {first
          ? 'Pick one way to connect. You only do this once, and you can change it later.'
          : 'Ordin works through this account. Disconnect it or add another at any time.'}{' '}
        {settings.keysRemembered === false &&
          'This computer cannot store keys safely, so Ordin will ask for your key again the next time you open it.'}
      </p>
      <div className="ordin-account-list">
        {cardIds
          .filter(id => connected.includes(id) || adding === id)
          .map(id => {
            const props = {
              settings,
              busy,
              run,
              error: error?.owner.startsWith(id + '-')
                ? error.message
                : undefined,
            };
            return id === 'chatgpt' ? (
              <ChatGptConnection key={id} {...props} />
            ) : (
              <ProviderConnection
                key={id}
                provider={id}
                {...props}
                onCancel={() => {
                  setAdding(undefined);
                  setKeys(true);
                }}
              />
            );
          })}
      </div>
      {choosing && canAdd && !first && (
        <button
          type="button"
          className="o-btn ordin-account-add"
          aria-expanded={more}
          disabled={!!busy && !signing}
          onClick={() => setMore(!more)}
        >
          <PlusIcon aria-hidden="true" />
          Add another account
        </button>
      )}
      {choosing && canAdd && (first || more) && (
        <div className="ordin-connect-options">
          {signing ? (
            <div className="ordin-settings-card ordin-signin-wait">
              <p role="status">
                <span className="o-spinner" aria-hidden="true" />
                Finish signing in on the page that opened in your browser, then
                come back here.
              </p>
              <button
                type="button"
                className="o-btn"
                onClick={() => {
                  cancelled.current = true;
                  void window.ordinModels?.cancelSignIn?.().catch(() => {});
                }}
              >
                Cancel sign-in
              </button>
            </div>
          ) : (
            <div className="ordin-choices">
              {signIns.includes('chatgpt') && (
                <ChoiceCard
                  id="ordin-choice-chatgpt"
                  title="Sign in with ChatGPT"
                  need="A ChatGPT Plus or Pro plan."
                  then="A ChatGPT page opens in your browser. Sign in there, allow Ordin, and come back. Recordings need a second account."
                  disabled={!!busy}
                  onClick={() => signIn('chatgpt')}
                />
              )}
              {available.length > 0 && (
                <ChoiceCard
                  id="ordin-choice-key"
                  title="Use an API key"
                  need="A key from OpenAI, Google, Anthropic or another AI service."
                  then="You pick the service and paste the key. Ordin checks that it works."
                  expanded={keys}
                  disabled={!!busy}
                  onClick={() => setKeys(!keys)}
                />
              )}
              {signIns.includes('openrouter') && (
                <ChoiceCard
                  id="ordin-choice-openrouter"
                  title="Sign in with OpenRouter"
                  need="An OpenRouter account. One account covers chat, files and recordings."
                  then="An OpenRouter page opens in your browser. Sign in there and come back."
                  disabled={!!busy}
                  onClick={() => signIn('openrouter')}
                />
              )}
            </div>
          )}
          {signIns.map(
            id =>
              error?.owner === id + '-signin' && (
                <p key={id} className="ordin-setting-error" role="alert">
                  {error.message}
                </p>
              )
          )}
          {keys && !signing && available.length > 0 && (
            <div
              className="ordin-key-services"
              role="group"
              aria-labelledby="ordin-key-services-title"
            >
              <h4 id="ordin-key-services-title">
                Which service is your key from?
              </h4>
              <div className="ordin-key-grid">
                {available.map(id => (
                  <button
                    key={id}
                    type="button"
                    disabled={!!busy}
                    className="ordin-key-service"
                    aria-label={names[id]}
                    aria-describedby={'ordin-key-service-' + id}
                    onClick={() => {
                      setAdding(id);
                      setKeys(false);
                    }}
                  >
                    <strong>{names[id]}</strong>
                    <small id={'ordin-key-service-' + id}>
                      {PROVIDERS[id].note}
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function ModelSettingsView() {
  const { settings, pending, error, load, run } = useModelSettings();
  const evidence = useEvidenceModels();
  const count = cardIds.filter(id => settings?.providers[id]?.connected).length;
  // The model menu's "Manage AI accounts" link lands back on the account cards.
  const openConnections = () => {
    const accounts = document.getElementById('ordin-ai-accounts');
    accounts?.scrollIntoView?.({ block: 'start' });
    accounts?.focus?.();
  };
  return (
    <>
      {pending === 'load' && !settings && (
        <p role="status" className="ordin-settings-loading">
          <span className="o-spinner" aria-hidden="true" />
          Loading your AI account…
        </p>
      )}
      {error?.owner === 'load' && (
        <div className="ordin-settings-card ordin-settings-unavailable">
          <p role="alert" className="ordin-setting-error">
            {error.message}
          </p>
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            disabled={!!pending}
            onClick={load}
          >
            Retry
          </button>
        </div>
      )}
      {settings && (
        <>
          <Connections
            settings={settings}
            run={run}
            busy={pending}
            error={error}
          />
          {count > 0 && (
            <section
              className="ordin-settings-group"
              aria-labelledby="ordin-model-setup"
            >
              <h3 id="ordin-model-setup" className="ordin-settings-group-title">
                Which AI does what
              </h3>
              <SetupSentence settings={settings} evidence={evidence.settings} />
              <Fold summary="Choose models yourself">
                <p className="ordin-setting-hint">
                  A “model” is the AI program that does the work. Newer models
                  are usually more capable and can cost more.
                </p>
                <div className="ordin-setting-rows">
                  <DefaultModels
                    settings={settings}
                    run={run}
                    busy={!!pending}
                    error={
                      error?.owner.endsWith('default')
                        ? error.message
                        : undefined
                    }
                    onConnections={openConnections}
                  />
                  <EvidenceTaskModels
                    evidence={evidence}
                    onConnections={openConnections}
                  />
                </div>
              </Fold>
            </section>
          )}
          <section className="ordin-settings-group" aria-label="Costs">
            <Fold
              summary="Costs and usage"
              hint="Estimates. Your AI service’s bill is final."
            >
              {count > 0 ? (
                <Costs settings={settings} evidence={evidence.settings} />
              ) : (
                <SpendingSummary />
              )}
            </Fold>
          </section>
        </>
      )}
    </>
  );
}
