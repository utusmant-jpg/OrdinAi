import type {
  EvidencePreferences,
  EvidenceSettings,
} from '@affine/electron/ordin-evidence';
import { KEYED_PROVIDER_IDS } from '@affine/electron/ordin-models';
import {
  ArrowRightSmallIcon,
  DoneIcon,
  InformationIcon,
} from '@blocksuite/icons/rc';
import { useEffect, useRef, useState } from 'react';

import { Status } from '../ui/kit';
import { evidenceModelName, JobModelRows } from './job-models';
import { Fold } from './learn-more';

/**
 * "Reading your files": what leaves this computer so the AI service can read
 * the case, whether that reading is on, and (folded away) which model does it.
 */
export function EvidenceSettingsView({
  openModels,
  openPrivacy,
}: {
  openModels: () => void;
  /** Opens the page with the "ask before sending" switch. */
  openPrivacy?: () => void;
}) {
  const [settings, setSettings] = useState<EvidenceSettings>(),
    [edits, setEdits] = useState<Partial<EvidencePreferences>>({});
  const sequence = useRef(0);
  const draft = settings && {
    ...settings.preferences,
    ...edits,
    cloudEnabled: true,
  };
  function edit(change: Partial<EvidencePreferences>) {
    setNotice('');
    setError('');
    setEdits(previous => ({ ...previous, ...change }));
  }
  const [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const api = window.ordinEvidence;
  useEffect(() => {
    let live = true;
    const load = () => {
      const id = ++sequence.current;
      if (api)
        api
          .getSettings()
          .then(result => {
            if (!live || id !== sequence.current) return;
            if (result.ok) {
              setSettings(result.value);
              setError('');
            } else setError(result.error);
          })
          .catch(() => {
            if (live && id === sequence.current)
              setError('Could not load these settings. Close Settings and open it again.');
          });
    };
    load();
    window.addEventListener('ordin-models-changed', load);
    return () => {
      live = false;
      window.removeEventListener('ordin-models-changed', load);
    };
  }, [api]);
  function save() {
    if (!api || !draft || pending) return;
    setPending(true);
    setError('');
    setNotice('');
    ++sequence.current;
    api
      .saveSettings(draft)
      .then(result => {
        if (result.ok) {
          ++sequence.current;
          setSettings(result.value);
          setEdits({});
          setNotice('Saved. Ordin uses these choices from now on.');
        } else setError(result.error);
        setPending(false);
      })
      .catch(() => {
        setError('Could not save. Check your connection and try again.');
        setPending(false);
      });
  }
  function refresh() {
    const models = window.ordinModels;
    if (!models || !api || pending) return;
    setPending(true);
    setError('');
    setNotice('');
    models
      .getSettings()
      .then(async current => {
        if (!current.ok) {
          setError(current.error);
          return;
        }
        // A provider that shares another's key is refreshed with it.
        const connected = KEYED_PROVIDER_IDS.filter(
          provider =>
            current.value.providers[provider]?.connected &&
            !current.value.providers[provider]?.paused
        );
        for (const provider of connected) {
          const result = await models.refresh(provider);
          if (!result.ok) {
            setError(result.error);
            return;
          }
        }
        window.dispatchEvent(new Event('ordin-models-changed'));
        setNotice('The list of models is up to date.');
      })
      .catch(() => setError('Could not refresh the list of models. Try again.'))
      .finally(() => setPending(false));
  }
  const changed =
    !!settings &&
    !!draft &&
    (draft.cloudEnabled !== settings.preferences.cloudEnabled ||
      draft.visualModel !== settings.preferences.visualModel ||
      draft.transcriptionModel !== settings.preferences.transcriptionModel ||
      (draft.overviewModel ?? '') !==
        (settings.preferences.overviewModel ?? '') ||
      (draft.fileModel ?? '') !== (settings.preferences.fileModel ?? ''));
  const on = !!settings?.preferences.cloudEnabled;
  // The sentence describes what is saved and in use, not unsaved edits.
  const visual = settings?.preferences.visualModel;
  const audio = settings?.preferences.transcriptionModel;
  return (
    <section aria-label="Reading your files" className="ordin-evidence-settings">
      {!api ? (
        <div className="ordin-settings-card ordin-settings-unavailable">
          <p>These settings are available in the Ordin desktop app.</p>
        </div>
      ) : !settings || !draft ? (
        !error && (
          <p role="status" className="ordin-settings-loading">
            <span className="o-spinner" aria-hidden="true" />
            Loading these settings…
          </p>
        )
      ) : (
        <>
          <div className="ok-note ordin-setting-notice">
            <InformationIcon aria-hidden="true" />
            <p>
              To read your case files, Ordin sends PDF pages, photos, frames
              from videos, audio and case text to the AI service you
              connected. It does this on its own for every case, and the
              service may charge you for it. The files themselves, your notes
              and everything Ordin finds are kept on this computer.
            </p>
          </div>
          <section
            className="ordin-settings-group"
            aria-labelledby="ordin-evidence-state"
          >
            <h3 id="ordin-evidence-state" className="ordin-settings-group-title">
              Automatic reading
            </h3>
            <div className="ordin-settings-card ordin-reading-state">
              {!settings.connected ? (
                <>
                  <div className="ordin-reading-text">
                    <p>
                      <Status tone="warning">Not reading yet</Status>
                    </p>
                    <p>
                      Ordin cannot read your files until an AI account is
                      connected.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="primary"
                    data-size="lg"
                    onClick={openModels}
                  >
                    Connect an AI account
                  </button>
                </>
              ) : (
                <div className="ordin-reading-text">
                  <p>
                    {on ? (
                      <Status tone="success">Automatic reading is on</Status>
                    ) : (
                      <Status tone="warning">Automatic reading is off</Status>
                    )}
                  </p>
                  <p>
                    {visual ? (
                      <>
                        <strong>{evidenceModelName(visual)}</strong> reads
                        documents, photos and video
                      </>
                    ) : (
                      'No model reads documents and photos yet'
                    )}
                    {audio ? (
                      <>
                        , and <strong>{evidenceModelName(audio)}</strong>{' '}
                        writes down recordings.
                      </>
                    ) : (
                      ', and no model writes down recordings yet.'
                    )}
                  </p>
                  {!on && (
                    <p className="ordin-setting-hint">
                      Press Save at the bottom of this page to turn it on.
                    </p>
                  )}
                </div>
              )}
            </div>
            {openPrivacy && (
              <p className="ordin-setting-pointer">
                Want Ordin to ask you each time before it sends case material
                in a chat?{' '}
                <button type="button" className="ok-link" onClick={openPrivacy}>
                  Open Privacy and backup
                  <ArrowRightSmallIcon aria-hidden="true" />
                </button>
              </p>
            )}
          </section>
          {settings.connected && (
            <section className="ordin-settings-group" aria-label="Models">
              <Fold summary="Choose models yourself">
                <div className="ordin-setting-rows">
                  <div className="ordin-setting-row">
                    <span className="ordin-setting-text">
                      <strong>List of models</strong>
                      <span>
                        {settings.catalogComplete
                          ? 'These are the models your AI account offers.'
                          : 'Refresh the list to find the models that can write down recordings with your key.'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="o-btn"
                      onClick={refresh}
                      disabled={pending}
                    >
                      Refresh available models
                    </button>
                  </div>
                  <JobModelRows
                    settings={settings}
                    preferences={draft}
                    disabled={pending || !settings.connected}
                    onChange={(key, value) => edit({ [key]: value })}
                  />
                </div>
              </Fold>
            </section>
          )}
          <div className="ordin-settings-savebar" data-changed={changed || undefined}>
            <div className="ordin-settings-feedback" aria-live="polite">
              {error ? (
                <p role="alert" className="ordin-setting-error">
                  {error}
                </p>
              ) : changed ? (
                <span className="ordin-settings-savebar-note">
                  {on
                    ? 'You have changes that are not saved yet.'
                    : 'Save to turn on automatic reading.'}
                </span>
              ) : notice ? (
                <p role="status" className="ordin-setting-saved">
                  <DoneIcon aria-hidden="true" />
                  {notice}
                </p>
              ) : settings.connected ? (
                <span className="ordin-settings-savebar-note">
                  Your choices are saved.
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              data-size="lg"
              aria-label="Save evidence settings"
              onClick={save}
              disabled={pending || !changed || !settings.connected}
            >
              {pending ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </>
      )}
      {!settings && error && (
        <p role="alert" className="ordin-setting-error">
          {error}
        </p>
      )}
    </section>
  );
}
