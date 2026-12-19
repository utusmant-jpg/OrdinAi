import type {
  UpdateAction,
  UpdateStatus,
} from '@affine/electron/ordin-workspace';
import { DownloadIcon } from '@blocksuite/icons/rc';
import { useEffect, useState } from 'react';

import { Meter, Status } from '../ui/kit';

export function useOrdinUpdates() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  // True once the updater has answered, even if it had nothing to report.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    const bridge = window.ordinUpdates;
    if (!bridge) return;
    let initial = true;
    const remove = bridge.subscribe(next => {
      initial = false;
      setStatus(next);
    });
    void bridge
      .run('status')
      .then(next => {
        if (initial) setStatus(next);
      })
      .catch(() => {})
      .finally(() => setAsked(true));
    return () => {
      initial = false;
      remove();
    };
  }, []);
  function run(action: UpdateAction) {
    void window.ordinUpdates
      ?.run(action)
      .catch(() =>
        setStatus(
          last =>
            last && {
              ...last,
              phase: 'error',
              message:
                'Couldn’t reach the updater. Reopen Ordin and try again.',
            }
        )
      );
  }
  return { status, run, asked };
}

/**
 * The Updates page: which version is installed, whether a newer one exists,
 * and one button for the next step. Downloading is always the user's choice.
 */
export function UpdateSettings({
  status,
  run,
  asked,
}: Partial<ReturnType<typeof useOrdinUpdates>>) {
  if (!status || !run)
    return (
      <section className="ordin-settings-group" aria-label="Software updates">
        <div className="ordin-settings-card ordin-update">
          {!window.ordinUpdates || !run ? (
            <p>Updates are available in the Ordin desktop app.</p>
          ) : !asked ? (
            <p role="status" className="ordin-settings-loading">
              <span className="o-spinner" aria-hidden="true" />
              Checking which version you have…
            </p>
          ) : (
            <>
              <p className="ordin-update-detail">
                This copy of Ordin could not tell which version it is, so it
                cannot say whether a newer one exists. You can ask it to look
                again.
              </p>
              <div className="ordin-setting-actions">
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  data-size="lg"
                  onClick={() => run('check')}
                >
                  Check for updates
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    );
  const { phase, current, version, size, percent, message } = status;
  const downloading = phase === 'downloading',
    ready = phase === 'ready',
    available = phase === 'available';
  const text =
    message ??
    (downloading
      ? 'Downloading version ' + version + '. You can keep working.'
      : ready
        ? 'The new version is saved as a ZIP file. Open its folder, unzip it into a new folder, close Ordin, then open the new copy. Keep this version until you have checked that your cases open.'
        : available
          ? 'Version ' +
            version +
            ' is ready to download (' +
            Math.ceil((size ?? 0) / 1048576) +
            ' MB). It downloads separately, so you can keep working.'
          : phase === 'checking'
            ? 'Checking for updates…'
            : phase === 'current'
              ? 'You have the newest version.'
              : 'Ordin checks for a newer version each time you open it.');
  return (
    <section className="ordin-settings-group" aria-label="Software updates">
      <div className="ordin-settings-card ordin-update">
        <div className="ordin-update-head">
          <span className="ordin-settings-mark" aria-hidden="true">
            <DownloadIcon />
          </span>
          <div className="ordin-update-text" role="status">
            <h3>
              {ready && version
                ? 'Version ' + version + ' downloaded'
                : 'Ordin ' + (current || 'version unavailable')}
            </h3>
            <p>
              {downloading ? (
                <Status busy>Downloading · {percent ?? 0}%</Status>
              ) : ready ? (
                <Status tone="success">Ready to install</Status>
              ) : available ? (
                <Status tone="info">Update available</Status>
              ) : phase === 'checking' ? (
                <Status busy>Checking</Status>
              ) : phase === 'error' ? (
                <Status tone="warning">Could not check</Status>
              ) : phase === 'current' ? (
                <Status tone="success">Up to date</Status>
              ) : null}
            </p>
            <p className="ordin-update-detail">{text}</p>
          </div>
        </div>
        {downloading && (
          <Meter
            label={'Downloading version ' + version}
            value={percent ?? 0}
            max={100}
          />
        )}
        <div className="ordin-setting-actions">
          {downloading ? (
            <button
              type="button"
              className="o-btn"
              data-size="lg"
              onClick={() => run('cancel')}
            >
              Cancel download
            </button>
          ) : (
            <>
              {available && (
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  data-size="lg"
                  onClick={() => run('download')}
                >
                  Download update
                </button>
              )}
              {ready && (
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  data-size="lg"
                  onClick={() => run('show')}
                >
                  Show in folder
                </button>
              )}
              <button
                type="button"
                className="o-btn"
                data-variant={available || ready ? undefined : 'primary'}
                data-size="lg"
                disabled={phase === 'checking'}
                onClick={() => run('check')}
              >
                Check for updates
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
