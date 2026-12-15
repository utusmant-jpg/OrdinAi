import type {
  CompanionBridge,
  CompanionDeviceInfo,
  CompanionDevicePresence,
  CompanionPairingPayload,
  CompanionPhoneAccessState,
  CompanionPhoneActivity,
  CompanionStatus,
} from '@affine/electron/ordin-companion';
import type { ModelResult } from '@affine/electron/ordin-models';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ShellRoute } from '../workspace-state';

function formatDate(value: number | undefined) {
  if (!value) return 'Never';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(value);
}

function formatLastSeen(value: number | undefined) {
  if (!value) return 'Last seen never';
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60000));
  if (minutes < 1) return 'Last seen just now';
  if (minutes < 60)
    return `Last seen ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return `Last seen ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return 'Last seen ' + formatDate(value);
}

function formatActivityTime(value: number) {
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60)
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(value);
}

function shortFingerprint(value: string | undefined) {
  if (!value) return 'Unavailable';
  if (value.length <= 24) return value;
  return value.slice(0, 16) + '…' + value.slice(-8);
}

function desktopOsHint(): 'windows' | 'mac' | 'other' {
  const ua = navigator.userAgent;
  if (ua.includes('Windows NT')) return 'windows';
  if (ua.includes('Macintosh')) return 'mac';
  return 'other';
}

function PairingQr({ payload }: { payload: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    import('qr-creator')
      .then(({ default: QrCreator }) => {
        if (!live || !host.current) return;
        host.current.replaceChildren();
        QrCreator.render(
          {
            text: payload,
            size: 288,
            quiet: 4,
            ecLevel: 'M',
            radius: 0.35,
            fill: '#17130e',
            background: '#ffffff',
          },
          host.current
        );
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [payload]);
  return (
    <div className="ordin-mobile-qr-frame">
      <div
        ref={host}
        className="ordin-mobile-qr"
        role="img"
        aria-label="QR code for pairing this phone"
      />
      {failed && (
        <p role="alert" className="ordin-setting-error">
          Could not draw the pairing QR code.
        </p>
      )}
    </div>
  );
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Some desktop webviews reject the async clipboard API even for a user
      // gesture; use the selection-based fallback before surfacing an error.
    }
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('copy failed');
}

function devicePlatform(device: CompanionDeviceInfo) {
  const platform =
    device.platform.toLowerCase() === 'ios' ? 'iOS' : device.platform;
  return [platform, device.model, 'Ordin iOS ' + device.appVersion]
    .filter(Boolean)
    .join(' · ');
}

function activityTarget(item: CompanionPhoneActivity): ShellRoute | undefined {
  if (item.reviewId && item.projectId)
    return { section: 'tabular', projectId: item.projectId, id: item.reviewId };
  if (item.threadId && item.kind !== 'thread-deleted')
    return {
      section: 'assistant',
      ...(item.projectId ? { projectId: item.projectId } : {}),
      id: item.threadId,
    };
  if (
    item.fileId &&
    item.projectId &&
    (item.kind === 'files-updated' ||
      item.kind === 'capture-uploaded' ||
      item.kind === 'evidence-process-completed' ||
      item.kind === 'redacted-pdf-artifact-created')
  )
    return { section: 'library', projectId: item.projectId, id: item.fileId };
  if (item.projectId) return { section: 'projects', id: item.projectId };
  return undefined;
}

function activityTargetLabel(item: CompanionPhoneActivity) {
  if (item.reviewId) return 'Open review';
  if (item.threadId) return 'Open chat';
  if (
    item.fileId &&
    (item.kind === 'files-updated' ||
      item.kind === 'capture-uploaded' ||
      item.kind === 'evidence-process-completed' ||
      item.kind === 'redacted-pdf-artifact-created')
  )
    return 'Open file';
  return 'Open matter';
}

function devicePresence(
  device: CompanionDeviceInfo,
  presence: CompanionDevicePresence | undefined
) {
  if (presence?.connected) return { text: 'Connected now', connected: true };
  if (presence?.lastSeenAt) {
    const seen = formatLastSeen(presence.lastSeenAt);
    return {
      text: presence.address ? seen + ' · ' + presence.address : seen,
      connected: false,
    };
  }
  return { text: formatLastSeen(device.lastSeenAt), connected: false };
}

function DeviceRow({
  device,
  presence,
  busy,
  confirming,
  onConfirm,
  onCancel,
  onRevoke,
}: {
  device: CompanionDeviceInfo;
  presence: CompanionDevicePresence | undefined;
  busy: string | null;
  confirming: boolean;
  onConfirm(): void;
  onCancel(): void;
  onRevoke(): void;
}) {
  const currentPresence = devicePresence(device, presence);
  return (
    <li className="ordin-mobile-device">
      <div className="ordin-mobile-device-main">
        <span className="ordin-provider-mark" aria-hidden="true">
          {device.platform.toLowerCase() === 'ios' ? 'iP' : 'M'}
        </span>
        <div className="ordin-provider-summary">
          <div className="ordin-provider-name">
            <h3>{device.name}</h3>
          </div>
          <p className="ordin-provider-key-line">
            <span>{devicePlatform(device)}</span>
            <span aria-hidden="true">·</span>
            <span>Paired {formatDate(device.createdAt)}</span>
            <span aria-hidden="true">·</span>
            <span
              className="ordin-mobile-presence"
              data-connected={currentPresence.connected}
            >
              {currentPresence.text}
            </span>
          </p>
        </div>
        {!confirming && (
          <button
            type="button"
            className="o-btn ordin-danger-text"
            data-variant="ghost"
            disabled={!!busy}
            onClick={onConfirm}
          >
            Revoke
          </button>
        )}
      </div>
      {confirming && (
        <div
          className="ordin-setting-key ordin-setting-confirm"
          data-tone="danger"
        >
          <p>
            <strong>Revoke {device.name}?</strong> It immediately loses access
            to this Ordin workspace and must pair again before reconnecting.
          </p>
          <div className="ordin-setting-actions ordin-setting-actions-end">
            <button
              type="button"
              className="o-btn"
              data-variant="ghost"
              disabled={!!busy}
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="o-btn"
              data-variant="danger"
              disabled={!!busy}
              onClick={onRevoke}
            >
              {busy === 'revoke-' + device.id ? 'Revoking…' : 'Revoke device'}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function MobileCompanionSettings({
  navigate,
}: {
  navigate?: (next: ShellRoute) => void;
}) {
  const api = window.ordinCompanion;
  const [status, setStatus] = useState<CompanionStatus>();
  const [devices, setDevices] = useState<CompanionDeviceInfo[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [activity, setActivity] = useState<CompanionPhoneActivity[]>([]);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [activityError, setActivityError] = useState('');
  const [phoneAccess, setPhoneAccess] = useState<CompanionPhoneAccessState>();
  const [phoneAccessError, setPhoneAccessError] = useState('');
  const [pairing, setPairing] = useState<CompanionPairingPayload | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    async (silent = false) => {
      if (!api) {
        setError('Mobile companion settings need the Ordin desktop shell.');
        setLoaded(true);
        return;
      }
      if (!silent) setError('');
      try {
        const [nextStatus, nextDevices, nextActivity, nextPhoneAccess] =
          await Promise.all([
            api.status(),
            api.listDevices(),
            api.listActivity(),
            api.phoneAccess(),
          ]);
        if (nextStatus.ok) {
          setStatus(nextStatus.value);
          setPairing(current =>
            current &&
            nextStatus.value.activePairing?.pairingId !== current.pairingId
              ? null
              : current
          );
        } else if (!silent) setError(nextStatus.error);
        if (nextDevices.ok) {
          setDevices(nextDevices.value.filter(device => !device.revokedAt));
          setDevicesLoaded(true);
        } else if (!silent && nextStatus.ok) setError(nextDevices.error);
        if (nextActivity.ok) {
          setActivity(nextActivity.value);
          setActivityLoaded(true);
          setActivityError('');
        } else {
          setActivityLoaded(false);
          if (!silent) setActivityError(nextActivity.error);
        }
        if (nextPhoneAccess.ok) {
          setPhoneAccess(nextPhoneAccess.value);
          setPhoneAccessError('');
        } else if (!silent) setPhoneAccessError(nextPhoneAccess.error);
      } catch {
        if (!silent) setError('Could not load mobile companion settings.');
      } finally {
        setLoaded(true);
      }
    },
    [api]
  );

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const pairingActive = !!pairing && pairing.expiresAt > now;
  useEffect(() => {
    const timer = window.setInterval(() => {
      load(true).catch(() => {});
    }, 10000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (!pairingActive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pairingActive]);

  async function run<T>(
    key: string,
    operation: (bridge: CompanionBridge) => Promise<ModelResult<T>>,
    after?: (value: T) => void
  ) {
    if (!api || busy) return;
    setBusy(key);
    setError('');
    setCopied(false);
    try {
      const result = await operation(api);
      if (result.ok) {
        after?.(result.value);
        load(true).catch(() => {});
      } else setError(result.error);
    } catch {
      setError('Could not complete the mobile companion change.');
    } finally {
      setBusy(null);
    }
  }

  const accessPaused = phoneAccess?.paused === true;
  const presenceById = new Map(
    (phoneAccess?.devices ?? []).map(presence => [presence.deviceId, presence])
  );
  const enabled = status?.enabled === true;
  const listening = status?.listening === true;
  const pairingText = pairing ? JSON.stringify(pairing) : '';
  const secondsLeft = pairing
    ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000))
    : 0;
  const pairingBlockedReason = !enabled
    ? 'Enable companion access before pairing a phone.'
    : !listening
      ? 'The local companion listener is not running yet.'
      : '';

  return (
    <>
      <header className="ordin-settings-panel-head">
        <h2 id="ordin-mobile-title">Mobile companion</h2>
        <p>
          Pair an iPhone with this desktop workspace for secure access to
          matters on the go. Case storage, provider credentials, and publisher
          sessions stay on the desktop.
        </p>
      </header>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-mobile-access"
      >
        <h3 id="ordin-mobile-access" className="ordin-settings-group-title">
          Companion access
        </h3>
        <p className="ordin-settings-group-desc">
          Ordin serves a certificate-pinned, token-authenticated companion API
          only on your local network while this desktop app is running.
        </p>
        <div className="ordin-settings-card">
          {!api && (
            <p className="ordin-settings-unavailable">
              Mobile companion settings need the Ordin desktop shell.
            </p>
          )}
          {api && !loaded && (
            <p role="status" className="ordin-settings-loading">
              <span className="o-spinner" aria-hidden="true" />
              Loading mobile companion…
            </p>
          )}
          {api && loaded && !status && error && (
            <p role="alert" className="ordin-setting-error">
              {error}
            </p>
          )}
          {api && loaded && status && (
            <>
              <div className="ordin-setting-row">
                <label
                  className="ordin-setting-text"
                  htmlFor="ordin-companion-enabled"
                >
                  <strong>Allow iPhone companion access</strong>
                  <span>
                    Listen on the local network for paired devices. Pairing
                    still requires physical access to this screen.
                  </span>
                </label>
                <input
                  id="ordin-companion-enabled"
                  className="ordin-switch"
                  type="checkbox"
                  checked={enabled}
                  disabled={!!busy}
                  onChange={event =>
                    void run('enabled', bridge =>
                      bridge.setEnabled(event.currentTarget.checked)
                    )
                  }
                />
              </div>
              <div className="ordin-setting-row">
                <label
                  className="ordin-setting-text"
                  htmlFor="ordin-phone-access-paused"
                >
                  <strong>Pause phone access</strong>
                  <span>
                    Temporarily refuse every paired phone request without
                    unpairing any device.
                  </span>
                </label>
                <input
                  id="ordin-phone-access-paused"
                  className="ordin-switch"
                  type="checkbox"
                  checked={accessPaused}
                  disabled={!!busy || !phoneAccess}
                  onChange={event =>
                    void run(
                      'pause-phone-access',
                      bridge =>
                        bridge.setPhoneAccessPaused(
                          event.currentTarget.checked
                        ),
                      value => setPhoneAccess(value)
                    )
                  }
                />
              </div>
              {phoneAccessError && (
                <p role="alert" className="ordin-setting-error">
                  {phoneAccessError}
                </p>
              )}
              {accessPaused && (
                <p className="ordin-setting-hint" role="status">
                  Phone access is paused. Paired devices remain authorized, but
                  every paired phone request is refused until this switch is
                  turned off.
                </p>
              )}
              <div className="ordin-mobile-network">
                <div>
                  <span className="ordin-mobile-network-label">Listener</span>
                  <strong>
                    {enabled
                      ? listening
                        ? status.port
                          ? 'Listening on port ' + status.port
                          : 'Listening'
                        : 'Enabled, not listening'
                      : 'Off'}
                  </strong>
                </div>
                <div>
                  <span className="ordin-mobile-network-label">Addresses</span>
                  <strong>
                    {status.hosts.length
                      ? status.hosts
                          .slice(0, 3)
                          .map(
                            item =>
                              (item.host.includes(':')
                                ? '[' + item.host + ']'
                                : item.host) +
                              ':' +
                              item.port
                          )
                          .join(', ')
                      : 'No local address available'}
                  </strong>
                </div>
                <div>
                  <span className="ordin-mobile-network-label">
                    Certificate SHA-256
                  </span>
                  <strong
                    className="ordin-mobile-fingerprint"
                    title={status.certificateFingerprint ?? undefined}
                  >
                    {shortFingerprint(status.certificateFingerprint)}
                  </strong>
                </div>
              </div>
              {enabled && !listening && (
                <p role="alert" className="ordin-setting-error">
                  Companion access is enabled, but the local listener is not
                  running. Check desktop permissions or restart Ordin.
                </p>
              )}
            </>
          )}
        </div>
      </section>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-mobile-pairing"
      >
        <h3 id="ordin-mobile-pairing" className="ordin-settings-group-title">
          Pair a phone
        </h3>
        <p className="ordin-settings-group-desc">
          The QR code is a one-time pairing credential valid for at most five
          minutes. Only scan it with the Ordin app on a phone you control.
        </p>
        <div className="ordin-settings-card">
          {api && loaded && status && !pairing && (
            <div className="ordin-setting-row">
              <div className="ordin-setting-text">
                <strong>Add this phone</strong>
                <span>
                  {pairingBlockedReason ||
                    'Create a one-time QR code, then scan it in the Ordin iOS app.'}
                </span>
              </div>
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                disabled={!!busy || !!pairingBlockedReason}
                onClick={() =>
                  void run(
                    'start',
                    bridge => bridge.beginPairing(),
                    value => {
                      setPairing(value);
                      setNow(Date.now());
                    }
                  )
                }
              >
                {busy === 'start' ? 'Creating…' : 'Show pairing QR'}
              </button>
            </div>
          )}
          {api && loaded && pairing && !pairingActive && (
            <div className="ordin-setting-row">
              <div className="ordin-setting-text">
                <strong>Pairing QR expired</strong>
                <span>Create a new one-time code before scanning again.</span>
              </div>
              <button
                type="button"
                className="o-btn"
                data-variant="primary"
                disabled={!!busy || !!pairingBlockedReason}
                onClick={() =>
                  void run(
                    'start',
                    bridge => bridge.beginPairing(),
                    value => {
                      setPairing(value);
                      setNow(Date.now());
                    }
                  )
                }
              >
                {busy === 'start' ? 'Creating…' : 'Create new QR'}
              </button>
            </div>
          )}
          {api && loaded && pairingActive && pairing && (
            <div className="ordin-mobile-pairing-active">
              <PairingQr payload={pairingText} />
              <div className="ordin-mobile-pairing-copy">
                <h3>Scan with Ordin for iOS</h3>
                <p>
                  This code expires in {secondsLeft}{' '}
                  {secondsLeft === 1 ? 'second' : 'seconds'}. Keep this screen
                  open while the phone completes pairing.
                </p>
                <p className="ordin-mobile-pairing-network-note">
                  The phone and this desktop must be on the same local network.
                  {desktopOsHint() === 'windows' &&
                    ' If Windows Firewall asks whether Ordin may communicate' +
                      ' on this network, choose Allow — the phone cannot reach' +
                      ' this desktop while the prompt is unanswered or blocked.'}
                  {desktopOsHint() === 'mac' &&
                    ' If macOS asks whether Ordin can find and connect to' +
                      ' devices on your local network or accept incoming' +
                      ' connections, choose Allow. If pairing' +
                      ' stays blocked, enable Ordin in System Settings → Privacy' +
                      ' & Security → Local Network, then allow Ordin’s incoming' +
                      ' connections in Network → Firewall.'}
                </p>
                <div className="ordin-setting-actions">
                  <button
                    type="button"
                    className="o-btn"
                    disabled={!!busy}
                    onClick={() => {
                      copyText(pairingText)
                        .then(() => setCopied(true))
                        .catch(() =>
                          setError('Could not copy the pairing payload.')
                        );
                    }}
                  >
                    Copy pairing payload
                  </button>
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="ghost"
                    disabled={!!busy}
                    onClick={() =>
                      void run(
                        'cancel',
                        bridge => bridge.cancelPairing(pairing.pairingId),
                        () => setPairing(null)
                      )
                    }
                  >
                    {busy === 'cancel' ? 'Cancelling…' : 'Cancel pairing'}
                  </button>
                </div>
                {copied && (
                  <p role="status" className="ordin-setting-saved">
                    Pairing payload copied.
                  </p>
                )}
              </div>
            </div>
          )}
          {error && status && (
            <p role="alert" className="ordin-setting-error">
              {error}
            </p>
          )}
        </div>
      </section>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-mobile-devices"
      >
        <h3 id="ordin-mobile-devices" className="ordin-settings-group-title">
          Paired devices
        </h3>
        <p className="ordin-settings-group-desc">
          Revoking a phone deletes its access authorization on the desktop. It
          does not delete case files or chats from this workspace.
        </p>
        {!devicesLoaded ? (
          <div className="ordin-settings-card ordin-settings-empty">
            {loaded
              ? 'Paired devices are unavailable.'
              : 'Loading paired devices…'}
          </div>
        ) : devices.length ? (
          <ul className="ordin-settings-card ordin-mobile-devices">
            {devices.map(device => (
              <DeviceRow
                key={device.id}
                device={device}
                presence={presenceById.get(device.id)}
                busy={busy}
                confirming={confirming === device.id}
                onConfirm={() => setConfirming(device.id)}
                onCancel={() => setConfirming(null)}
                onRevoke={() =>
                  void run(
                    'revoke-' + device.id,
                    bridge => bridge.revokeDevice(device.id),
                    () => {
                      setConfirming(null);
                      setDevices(current =>
                        current.filter(item => item.id !== device.id)
                      );
                    }
                  )
                }
              />
            ))}
          </ul>
        ) : (
          <div className="ordin-settings-card ordin-settings-empty">
            No phones are paired with this workspace.
          </div>
        )}
      </section>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-mobile-activity"
      >
        <h3 id="ordin-mobile-activity" className="ordin-settings-group-title">
          Phone activity
        </h3>
        <p className="ordin-settings-group-desc">
          Recent successful case changes and completed work from paired phones,
          recorded in a local journal on this desktop.
        </p>
        {!activityLoaded ? (
          <div className="ordin-settings-card ordin-settings-empty">
            {activityError ||
              (loaded
                ? 'Phone activity is unavailable.'
                : 'Loading phone activity…')}
          </div>
        ) : activity.length ? (
          <ol className="ordin-settings-card ordin-mobile-activity-list">
            {activity.map(item => {
              const target = activityTarget(item);
              return (
                <li key={item.id} className="ordin-mobile-activity-item">
                  <div className="ordin-mobile-activity-main">
                    <div className="ordin-mobile-activity-heading">
                      <strong>{item.action}</strong>
                      {item.subject && <span>{item.subject}</span>}
                    </div>
                    <p className="ordin-mobile-activity-meta">
                      {item.detail && <span>{item.detail}</span>}
                      {item.detail && <span aria-hidden="true">·</span>}
                      {item.projectName && (
                        <span>Matter: {item.projectName}</span>
                      )}
                      {item.projectName && <span aria-hidden="true">·</span>}
                      <span>{item.deviceName}</span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={new Date(item.occurredAt).toISOString()}>
                        {formatActivityTime(item.occurredAt)}
                      </time>
                    </p>
                  </div>
                  {target && navigate && (
                    <button
                      type="button"
                      className="o-btn ordin-mobile-activity-open"
                      data-variant="ghost"
                      onClick={() => navigate(target)}
                    >
                      {activityTargetLabel(item)}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="ordin-settings-card ordin-settings-empty">
            No phone changes recorded yet.
          </div>
        )}
      </section>
    </>
  );
}
