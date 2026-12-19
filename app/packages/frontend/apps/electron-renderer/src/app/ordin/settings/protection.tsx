import {
  type OriginalLinkBackup,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import { DoneIcon, WarningIcon } from '@blocksuite/icons/rc';
import { type ReactNode, useRef, useState } from 'react';

import {
  manualCaseSharingReviewEnabled,
  setManualCaseSharingReview,
} from '../case-sharing-review';
import { mergePortableProject, portableSnapshot } from '../portable-project';
import {
  readProtectedWorkspaceBackup,
  serializeProtectedWorkspaceBackup,
} from '../protected-backup';
import { createAuditEvent, sha256Hex, verifyAuditLog } from '../protection';
import { mergeFiles } from '../sections/library-files';
import { Status } from '../ui/kit';
import { saveWorkspace } from '../workspace-persistence';
import type { WorkspaceState } from '../workspace-state';
import { LearnMore } from './learn-more';

type Props = {
  state: WorkspaceState;
  update: (
    change: (previous: WorkspaceState) => WorkspaceState,
    options?: { enablePersistence?: boolean }
  ) => void;
};

function downloadTextFile(text: string, filename: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json;charset=utf-8' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** How each recorded action reads in the history list. */
const auditActions: Record<string, string> = {
  'workspace-backup-exported': 'Backup saved',
  'workspace-backup-restored': 'Backup restored',
  'packet-previewed': 'Packet previewed',
  rename: 'Renamed',
};
function auditAction(action: string) {
  if (auditActions[action]) return auditActions[action];
  const words = action.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function auditSubject(subject: string) {
  if (subject === 'Portable project backup') return 'One case';
  if (subject === 'Encrypted workspace backup') return 'All your work';
  const saved = /^Backup saved at (.+)$/.exec(subject);
  if (saved) {
    const at = new Date(saved[1]);
    return Number.isNaN(at.getTime())
      ? subject
      : 'From the backup made ' + at.toLocaleString();
  }
  return subject;
}

/** A password box with its label above, help below and a way to see it. */
function PasswordField({
  id,
  label,
  value,
  onChange,
  disabled,
  fresh,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** A new password is being chosen, rather than an old one typed again. */
  fresh?: boolean;
  children?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="ordin-setting-field">
      <label htmlFor={id}>{label}</label>
      <div className="ordin-password">
        <input
          id={id}
          className="ordin-field"
          type={shown ? 'text' : 'password'}
          autoComplete={fresh ? 'new-password' : 'current-password'}
          spellCheck={false}
          value={value}
          disabled={disabled}
          aria-describedby={children ? id + '-help' : undefined}
          onChange={event => onChange(event.currentTarget.value)}
        />
        <button
          type="button"
          className="o-btn"
          aria-pressed={shown}
          aria-label={shown ? 'Hide what I typed' : 'Show what I typed'}
          onClick={() => setShown(!shown)}
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      </div>
      {children && (
        <p id={id + '-help'} className="ordin-setting-hint" aria-live="polite">
          {children}
        </p>
      )}
    </div>
  );
}

/** What to tell someone choosing a backup password, as they type. */
function passwordHelp(length: number) {
  const missing = 12 - length;
  return length === 0
    ? 'Use 12 or more characters. Ordin does not keep this password. Without it, nobody can open the backup, including you.'
    : missing > 0
      ? `${missing} more ${missing === 1 ? 'character' : 'characters'} needed.`
      : 'Long enough. Keep it somewhere safe: Ordin cannot recover it.';
}

export function ProtectionSettings({ state, update }: Props) {
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restoreFile, setRestoreFile] = useState<File>();
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [chainStatus, setChainStatus] = useState('');
  const [chainTone, setChainTone] = useState<'success' | 'danger'>();
  // Which card is open, and which one the last notice or error belongs to.
  const [open, setOpen] = useState<
    'case-save' | 'case-add' | 'save' | 'restore'
  >();
  const [resultFor, setResultFor] = useState<'save' | 'restore'>();
  const [codes, setCodes] = useState(false);
  const [manualReview, setManualReview] = useState(
    manualCaseSharingReviewEnabled
  );
  const auditLog = state.auditLog ?? [];

  const [portableId, setPortableId] = useState('');
  const [portablePassphrase, setPortablePassphrase] = useState('');
  const [portableMessage, setPortableMessage] = useState('');
  const [portableError, setPortableError] = useState('');
  const [missingFiles, setMissingFiles] = useState<string[]>([]);
  const latest = useRef(state);
  latest.current = state;
  const projectId = portableId || state.projects[0]?.id;
  const portableApi = window.ordinDiscovery;
  async function portable(restore: boolean) {
    if (
      busy ||
      (!restore && !projectId) ||
      !portableApi?.savePortableProject ||
      !portableApi.preparePortableRestore ||
      !portableApi.finishPortableRestore
    )
      return;
    setBusy(true);
    setPortableError('');
    setPortableMessage(
      restore
        ? 'Checking the backup…'
        : 'Checking the files and protecting the backup…'
    );
    setMissingFiles([]);
    let token: string | undefined;
    try {
      if (!restore && projectId) {
        const saved = await portableApi.savePortableProject(
          portableSnapshot(state, projectId, localStorage),
          portablePassphrase
        );
        if (!saved.ok) throw new Error(saved.error);
        if (!saved.value) {
          setPortableMessage('Canceled. No backup was saved.');
          return;
        }
        const report = saved.value;
        setMissingFiles(report.missing);
        setPortableMessage(
          'Backup saved. It holds the case and ' +
            report.originals +
            ' verified original ' +
            (report.originals === 1 ? 'file.' : 'files.')
        );
        const event = await createAuditEvent(latest.current.auditLog ?? [], {
          action: 'workspace-backup-exported',
          subject: 'Portable project backup',
          projectId,
          contentDigest: report.checksum,
        });
        update(previous => ({
          ...previous,
          auditLog: [...(previous.auditLog ?? []), event].slice(-1000),
        }));
        return;
      }
      const prepared =
        await portableApi.preparePortableRestore(portablePassphrase);
      if (!prepared.ok) throw new Error(prepared.error);
      if (!prepared.value) {
        setPortableMessage('Canceled. Nothing was added.');
        return;
      }
      token = prepared.value.token;
      const { text, report } = prepared.value;
      const before = latest.current;
      const { workspace, local } = await mergePortableProject(
        before,
        text,
        report.projectId,
        report.checksum
      );
      if (latest.current !== before)
        throw new Error(
          'Ordin was still working while the backup was being added. Wait until it finishes reading files, then try again.'
        );
      const originalValues = new Map<string, string | null>();
      try {
        for (const [key, value] of local) {
          originalValues.set(key, localStorage.getItem(key));
          localStorage.setItem(key, value);
        }
        const installed = await portableApi.finishPortableRestore(token, true);
        if (!installed.ok) throw new Error(installed.error);
        const listed = await portableApi.list(report.projectId);
        if (!listed.ok) throw new Error(listed.error);
        const files = new Map(listed.value.map(file => [file.id, file]));
        workspace.files = workspace.files.map(file =>
          file.projectId === report.projectId
            ? (files.get(file.id) ?? file)
            : file
        );
        await saveWorkspace(workspace);
        update(() => workspace, { enablePersistence: true });
        await portableApi
          .finishPortableRestore(token, 'confirm')
          .catch(() => {});
        token = undefined;
      } catch (error) {
        for (const [key, value] of originalValues) {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        }
        throw error;
      }
      setMissingFiles(report.missing);
      setPortableMessage(
        'Case added with ' +
          report.originals +
          ' verified original ' +
          (report.originals === 1 ? 'file.' : 'files.')
      );
    } catch (error) {
      setPortableMessage('');
      setPortableError(
        error instanceof Error
          ? error.message
          : 'Ordin could not check this backup. Make sure it is the right file and password.'
      );
    } finally {
      if (token)
        await portableApi.finishPortableRestore(token, false).catch(() => {});
      setPortablePassphrase('');
      setBusy(false);
    }
  }

  async function exportBackup() {
    if (busy) return;
    setResultFor('save');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const discovery = window.ordinDiscovery;
      const originalLinks: OriginalLinkBackup[] = [];
      for (const file of state.files) {
        if (!file.projectId || file.originalStorage !== 'linked') continue;
        if (!discovery?.exportOriginalLink)
          throw new Error(
            'This Ordin installation cannot export original link metadata.'
          );
        const result = await discovery.exportOriginalLink(
          file.projectId,
          file.id
        );
        if (!result.ok)
          throw new Error(
            file.name +
              ' could not be included in the recovery metadata: ' +
              result.error
          );
        originalLinks.push(result.value);
      }
      const serialized = await serializeProtectedWorkspaceBackup(
        state,
        exportPassphrase,
        originalLinks
      );
      const filename =
        'Ordin protected workspace backup ' +
        new Date().toISOString().slice(0, 10) +
        '.ordinbackup.json';
      const saveBackup = window.ordinDiscovery?.saveWorkspaceBackup;
      if (saveBackup) {
        const saved = await saveBackup(filename, serialized);
        if (!saved.ok) throw new Error(saved.error);
        if (!saved.value) {
          setNotice('Canceled. No backup was saved.');
          setExportPassphrase('');
          return;
        }
      } else {
        downloadTextFile(serialized, filename);
      }
      const contentDigest = await sha256Hex(serialized);
      const event = await createAuditEvent(auditLog, {
        action: 'workspace-backup-exported',
        subject: 'Encrypted workspace backup',
        contentDigest,
      });
      update(previous => ({
        ...previous,
        auditLog: [...(previous.auditLog ?? []), event].slice(-1000),
      }));
      setNotice(
        'Backup saved. Ordin did not keep the password, so store it somewhere safe.'
      );
      setExportPassphrase('');
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The backup could not be saved. Try again.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup() {
    if (busy || !restoreFile) return;
    setResultFor('restore');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const serialized = await restoreFile.text();
      const restored = await readProtectedWorkspaceBackup(
        serialized,
        restorePassphrase
      );
      const restoreOriginalLink = window.ordinDiscovery?.restoreOriginalLink;
      if (restored.originalLinks.length && !restoreOriginalLink)
        throw new Error(
          'This Ordin installation cannot restore original link metadata.'
        );
      const linkedProjectIds = new Set(
        restored.originalLinks.map(link => link.file.projectId)
      );
      let rebuildingIndexes = 0;
      for (const link of restored.originalLinks) {
        const result = await restoreOriginalLink?.(
          link.file.projectId,
          link.file.id,
          link
        );
        if (!result?.ok)
          throw new Error(
            link.file.name +
              ' recovery metadata could not be restored: ' +
              (result?.error ?? 'Ordin discovery is unavailable')
          );
        if (result.value === 'conflict')
          throw new Error(
            link.file.name +
              ' already has different original metadata. Restore stopped without substituting it.'
          );
        if (
          result.value === 'restored' &&
          (link.file.sourceFormat === 'pdf' || usesTextIndex(link.file))
        )
          rebuildingIndexes++;
      }
      const contentDigest = await sha256Hex(serialized);
      const event = await createAuditEvent(restored.workspace.auditLog ?? [], {
        action: 'workspace-backup-restored',
        subject: 'Backup saved at ' + restored.savedAt,
        contentDigest,
      });
      let restoredWorkspace: WorkspaceState = {
        ...restored.workspace,
        auditLog: [...(restored.workspace.auditLog ?? []), event].slice(-1000),
      };
      const restoredFileIds = new Set(
        restoredWorkspace.files.map(file => file.id)
      );
      for (const projectId of linkedProjectIds) {
        try {
          const listed = await window.ordinDiscovery?.list(projectId);
          if (listed?.ok)
            restoredWorkspace = mergeFiles(
              restoredWorkspace,
              listed.value.filter(file => restoredFileIds.has(file.id))
            );
        } catch {
          // The restore result below still discloses any background rebuild.
        }
      }
      await saveWorkspace(restoredWorkspace);
      update(() => restoredWorkspace, { enablePersistence: true });
      setNotice(
        'Your work is restored. Ordin checks each original when you open it.' +
          (linkedProjectIds.size
            ? ' If a file has moved, open it in Files and choose “Show Ordin where the file is” to reconnect it.'
            : '') +
          (rebuildingIndexes
            ? ' Ordin is getting ' +
              rebuildingIndexes +
              (rebuildingIndexes === 1
                ? ' linked file ready to search again in the background.'
                : ' linked files ready to search again in the background.')
            : '')
      );
      setRestorePassphrase('');
      setConfirmRestore(false);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The backup could not be restored. Nothing was changed.'
      );
    } finally {
      setBusy(false);
    }
  }

  const close = () => setOpen(undefined);
  const result = (card: 'save' | 'restore') =>
    resultFor === card && (
      <>
        {error && (
          <p role="alert" className="ordin-setting-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="ordin-setting-saved">
            {!notice.startsWith('Canceled') && <DoneIcon aria-hidden="true" />}
            {notice}
          </p>
        )}
      </>
    );
  return (
    <div className="ordin-protect">
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-privacy-title"
      >
        <h3 id="ordin-privacy-title" className="ordin-settings-group-title">
          Privacy
        </h3>
        <div className="ordin-settings-card">
          <label className="ordin-setting-row ordin-setting-switch">
            <span className="ordin-setting-text">
              <strong>Ask me before sending case material in a chat</strong>
              <span>
                {manualReview
                  ? 'On. In a case chat, Ordin shows what it is about to send to your AI service and waits for your OK.'
                  : 'Off. Ordin sends what a question needs without asking each time.'}{' '}
                This takes effect right away. It does not change the automatic
                reading of your files.
              </span>
            </span>
            <span className="ordin-switch-state" aria-hidden="true">
              {manualReview ? 'On' : 'Off'}
            </span>
            <input
              type="checkbox"
              className="ordin-switch"
              aria-label="Ask me before sending case material in a chat"
              checked={manualReview}
              onChange={event => {
                const enabled = event.currentTarget.checked;
                setManualCaseSharingReview(enabled);
                setManualReview(enabled);
              }}
            />
          </label>
        </div>
      </section>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-backup-group"
      >
        <h3 id="ordin-backup-group" className="ordin-settings-group-title">
          Backup
        </h3>
        <p className="ordin-settings-group-desc">
          A backup is one file, locked with a password you choose. Keep it on
          another drive so your work survives a lost or broken computer.
        </p>
        <div className="ordin-protect-list">
          <section
            className="ordin-settings-card ordin-protect-card"
            aria-labelledby="ordin-backup-title"
          >
            <div className="ordin-protect-head">
              <div>
                <h4 id="ordin-backup-title">Back up all your work</h4>
                <p>
                  Saves your notes, chats, drafts and findings for every case.
                  Keep a separate copy of your original case files and Quick
                  chat attachments. Only attachment previews travel with the
                  backup.
                </p>
              </div>
              {open !== 'save' && (
                <button
                  type="button"
                  className="o-btn"
                  data-variant="primary"
                  data-size="lg"
                  onClick={() => setOpen('save')}
                >
                  Back up my work
                </button>
              )}
            </div>
            {open === 'save' && (
              <div className="ordin-protect-form">
                <PasswordField
                  id="ordin-backup-password"
                  label="Password for this backup"
                  value={exportPassphrase}
                  onChange={setExportPassphrase}
                  fresh
                >
                  {passwordHelp(exportPassphrase.length)}
                </PasswordField>
                <LearnMore label="Technical details">
                  <p>
                    The backup is encrypted with AES-GCM. A wrong password or a
                    changed file is rejected.
                  </p>
                  <p>
                    Ordin saves exhibit IDs, locations and hashes so you can
                    verify or relink them after restore. Quick chat originals
                    and full readings stay in this profile. On another computer,
                    attach the files again to read them in full.
                  </p>
                </LearnMore>
                <div className="ordin-setting-actions">
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="primary"
                    data-size="lg"
                    disabled={busy || exportPassphrase.length < 12}
                    onClick={() => void exportBackup()}
                  >
                    Save backup file
                  </button>
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="ghost"
                    data-size="lg"
                    onClick={close}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {result('save')}
          </section>
          {portableApi?.savePortableProject && (
            <section
              className="ordin-settings-card ordin-protect-card"
              aria-labelledby="ordin-portable-title"
            >
              <div className="ordin-protect-head">
                <div>
                  <h4 id="ordin-portable-title">Back up or move one case</h4>
                  <p>
                    Saves one case with its files, notes, chats and drafts in a
                    single file. Use it as a spare copy, or to move the case to
                    another computer.
                  </p>
                </div>
                {open !== 'case-save' && open !== 'case-add' && (
                  <div className="ordin-setting-actions">
                    <button
                      type="button"
                      className="o-btn"
                      data-size="lg"
                      onClick={() => setOpen('case-save')}
                    >
                      Back up a case
                    </button>
                    <button
                      type="button"
                      className="o-btn"
                      data-size="lg"
                      onClick={() => setOpen('case-add')}
                    >
                      Add a case from a backup
                    </button>
                  </div>
                )}
              </div>
              {(open === 'case-save' || open === 'case-add') && (
                <div className="ordin-protect-form">
                  {open === 'case-save' && (
                    <div className="ordin-setting-field">
                      <label htmlFor="ordin-portable-case">
                        Case to back up
                      </label>
                      <select
                        id="ordin-portable-case"
                        className="ordin-field"
                        disabled={busy || !state.projects.length}
                        value={projectId ?? ''}
                        onChange={e => setPortableId(e.currentTarget.value)}
                      >
                        {!state.projects.length && (
                          <option value="">No cases yet</option>
                        )}
                        {state.projects.map(project => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <PasswordField
                    id="ordin-portable-password"
                    label="Password for this case backup"
                    value={portablePassphrase}
                    onChange={setPortablePassphrase}
                    disabled={busy}
                    fresh={open === 'case-save'}
                  >
                    {open === 'case-save'
                      ? passwordHelp(portablePassphrase.length)
                      : 'Type the password that was chosen when this backup was made.'}
                  </PasswordField>
                  <p className="ordin-setting-hint">
                    {open === 'case-save'
                      ? 'Your AI account keys and sign-ins are not put in the backup.'
                      : 'The case is added next to your other cases. Nothing you have now is replaced. A case added from a backup can start automatic reading again with your AI account.'}
                  </p>
                  <div className="ordin-setting-actions">
                    {open === 'case-save' ? (
                      <button
                        type="button"
                        className="o-btn"
                        data-variant="primary"
                        data-size="lg"
                        disabled={
                          busy || !projectId || portablePassphrase.length < 12
                        }
                        onClick={() => void portable(false)}
                      >
                        Save backup file
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="o-btn"
                        data-variant="primary"
                        data-size="lg"
                        disabled={busy || portablePassphrase.length < 12}
                        onClick={() => void portable(true)}
                      >
                        Choose backup file…
                      </button>
                    )}
                    <button
                      type="button"
                      className="o-btn"
                      data-variant="ghost"
                      data-size="lg"
                      disabled={busy}
                      onClick={close}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {portableMessage && (
                <p role="status" className="ordin-setting-saved">
                  {busy ? (
                    <span className="o-spinner" aria-hidden="true" />
                  ) : (
                    !portableMessage.startsWith('Canceled') && (
                      <DoneIcon aria-hidden="true" />
                    )
                  )}
                  {portableMessage}
                </p>
              )}
              {portableError && (
                <p role="alert" className="ordin-setting-error">
                  {portableError}
                </p>
              )}
              {missingFiles.length > 0 && (
                <div role="alert" className="o-callout" data-tone="warning">
                  <div>
                    <strong>
                      {missingFiles.length}{' '}
                      {missingFiles.length === 1
                        ? 'original file was missing and is'
                        : 'original files were missing and are'}{' '}
                      not in the backup. Find or recover them and link them to
                      the case again.
                    </strong>
                    <ul>
                      {missingFiles.map((name, index) => (
                        <li key={index}>{name}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </section>
          )}
          <section
            className="ordin-settings-card ordin-protect-card"
            aria-labelledby="ordin-restore-title"
          >
            <div className="ordin-protect-head">
              <div>
                <h4 id="ordin-restore-title">Restore from a backup</h4>
                <p>
                  Brings back all your work from a file made with “Back up all
                  your work”. It replaces what is in Ordin now.
                </p>
              </div>
              {open !== 'restore' && (
                <button
                  type="button"
                  className="o-btn"
                  data-size="lg"
                  onClick={() => setOpen('restore')}
                >
                  Restore from a backup…
                </button>
              )}
            </div>
            {open === 'restore' && (
              <div className="ordin-protect-form">
                <div
                  className="o-callout ordin-protect-warning"
                  data-tone="warning"
                >
                  <WarningIcon aria-hidden="true" />
                  <p>
                    <strong>
                      Restoring replaces the work you have in Ordin now and
                      cannot be undone.
                    </strong>{' '}
                    Ordin first checks the file and the password. If either is
                    wrong, nothing is changed. Save a copy of any Quick chat
                    attachments you need before replacing your chats.
                  </p>
                </div>
                <ol className="ordin-protect-steps">
                  <li data-done={!!restoreFile || undefined}>
                    <span
                      className="ordin-protect-step-mark"
                      aria-hidden="true"
                    >
                      1
                    </span>
                    <div className="ordin-setting-field">
                      <span
                        id="ordin-restore-file-label"
                        className="ordin-setting-label"
                      >
                        Backup file
                      </span>
                      <label className="ordin-file-picker">
                        <input
                          className="o-visually-hidden"
                          type="file"
                          aria-labelledby="ordin-restore-file-label"
                          accept=".json,.ordinbackup.json,application/json"
                          onChange={event =>
                            setRestoreFile(event.currentTarget.files?.[0])
                          }
                        />
                        <span className="o-btn" aria-hidden="true">
                          Choose file…
                        </span>
                        <span
                          className="ordin-file-name"
                          data-chosen={restoreFile ? true : undefined}
                          title={restoreFile?.name}
                        >
                          {restoreFile?.name ?? 'No file chosen yet'}
                        </span>
                      </label>
                    </div>
                  </li>
                  <li data-done={restorePassphrase.length >= 12 || undefined}>
                    <span
                      className="ordin-protect-step-mark"
                      aria-hidden="true"
                    >
                      2
                    </span>
                    <PasswordField
                      id="ordin-restore-password"
                      label="Backup password"
                      value={restorePassphrase}
                      onChange={setRestorePassphrase}
                    >
                      The password that was chosen when this backup was made.
                    </PasswordField>
                  </li>
                  <li data-done={confirmRestore || undefined}>
                    <span
                      className="ordin-protect-step-mark"
                      aria-hidden="true"
                    >
                      3
                    </span>
                    <label className="ordin-protect-confirm">
                      <input
                        type="checkbox"
                        checked={confirmRestore}
                        onChange={event =>
                          setConfirmRestore(event.currentTarget.checked)
                        }
                      />
                      Yes, replace what is in Ordin now with this backup
                    </label>
                  </li>
                </ol>
                <div className="ordin-setting-actions">
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="danger"
                    data-size="lg"
                    disabled={
                      busy ||
                      !restoreFile ||
                      restorePassphrase.length < 12 ||
                      !confirmRestore
                    }
                    onClick={() => void restoreBackup()}
                  >
                    Restore backup
                  </button>
                  <button
                    type="button"
                    className="o-btn"
                    data-variant="ghost"
                    data-size="lg"
                    onClick={close}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {result('restore')}
          </section>
        </div>
      </section>
      <section
        className="ordin-settings-group"
        aria-labelledby="ordin-audit-title"
      >
        <div className="ordin-settings-group-head">
          <div>
            <h3 id="ordin-audit-title" className="ordin-settings-group-title">
              History
            </h3>
            <p className="ordin-settings-group-desc">
              {auditLog.length
                ? 'Every backup and restore made on this computer. Ordin keeps this list itself; it is not proof of chain of custody outside Ordin.'
                : 'Nothing recorded yet. Each backup and restore you make will be listed here.'}
            </p>
          </div>
          {auditLog.length > 0 && (
            <button
              type="button"
              className="o-btn"
              aria-label="Check the history (verify audit chain)"
              onClick={() =>
                void verifyAuditLog(auditLog).then(valid => {
                  setChainTone(valid ? 'success' : 'danger');
                  setChainStatus(
                    valid
                      ? 'The history is complete and unchanged.'
                      : 'The history has been changed or damaged.'
                  );
                })
              }
            >
              Check the history
            </button>
          )}
        </div>
        {chainStatus && (
          <p role="status" className="ordin-audit-status">
            <Status tone={chainTone}>{chainStatus}</Status>
          </p>
        )}
        {auditLog.length > 0 && (
          <>
            <ol className="ordin-audit-list">
              {auditLog
                .slice(-8)
                .reverse()
                .map(event => (
                  <li key={event.id}>
                    <span className="ordin-audit-action">
                      <strong>{auditAction(event.action)}</strong>
                      <span>{auditSubject(event.subject)}</span>
                    </span>
                    <time className="o-tnum">
                      {new Date(event.at).toLocaleString()}
                    </time>
                    {codes && (
                      <span className="ordin-audit-digests">
                        record {event.digest.slice(0, 12)}
                        {event.contentDigest
                          ? ' · content ' + event.contentDigest.slice(0, 12)
                          : ''}
                      </span>
                    )}
                  </li>
                ))}
            </ol>
            <button
              type="button"
              className="ok-link ordin-audit-codes"
              aria-pressed={codes}
              onClick={() => setCodes(!codes)}
            >
              {codes ? 'Hide record codes' : 'Show record codes'}
            </button>
          </>
        )}
      </section>
    </div>
  );
}
