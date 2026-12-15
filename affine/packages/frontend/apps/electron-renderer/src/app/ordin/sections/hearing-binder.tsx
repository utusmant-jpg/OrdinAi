import './defense-review.css';

import type { PresentationRequest } from '@affine/electron/ordin-presentation';
import { useEffect, useRef, useState } from 'react';

import type {
  LibraryFile,
  Project,
  SectionPageProps,
} from '../workspace-state';
import {
  findingSourceState,
  type HearingExhibit,
  type HearingExhibitStatus,
  hearingExhibitStatuses,
} from './defense-record';
import { HearingRehearsal } from './hearing-rehearsal';
import { hearingExportItem } from './hearing-selection';
import {
  approvedMedia,
  approvedPage,
  presentationKind,
} from './presentation-rules';
import {
  Btn as Button,
  DatePill,
  InfoTip,
  RsEmpty,
  RsIcon,
  SourceBlocked,
  SourceChip,
  StatusPill,
} from './review-suite-ui';

function accountSources(project: Project, files: LibraryFile[]) {
  const rows = project.findings ?? [];
  return (project.statementPairs ?? [])
    .filter(pair => pair.assessment === 'contradiction')
    .map(pair => ({
      pair,
      accounts: (
        [
          ['Prior statement', rows.find(row => row.id === pair.priorFindingId)],
          ['Later account', rows.find(row => row.id === pair.laterFindingId)],
        ] as const
      ).map(([label, row]) => ({
        label,
        row,
        file: row ? files.find(file => file.id === row.fileId) : undefined,
      })),
    }));
}
function exhibitKey(fileId: string, locator: string) {
  return fileId + '|' + locator;
}
/**
 * Hearing: the pages and clips to show in court, as three steps. Pick what
 * to show, check each one in private, then put an admitted exhibit on the
 * audience screen. The list under the steps is the same list throughout.
 */
export function HearingBinder({
  project,
  state,
  update,
  openSource,
  openFiles,
  openWitnesses,
}: {
  project: Project;
  openSource: (file: LibraryFile, locator?: string) => void;
  /** Goes to Files, where pages and clips are added to this list. */
  openFiles?: () => void;
  /** Goes to the witness comparisons that feed the outline. */
  openWitnesses?: () => void;
} & Pick<SectionPageProps, 'state' | 'update'>) {
  const [rehearsal, rehearse] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const request = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const previewLease = useRef<string | undefined>(undefined);
  const presentationAttempt = useRef(0);
  useEffect(
    () => () => {
      presentationAttempt.current++;
      const lease = previewLease.current;
      if (lease) window.ordinRecordings?.closePreview?.(lease)?.catch(() => {});
    },
    []
  );
  const files = state.files.filter(file => file.projectId === project.id);
  const originals = files.filter(file => file.sourceStatus);
  const outline = accountSources(project, files);
  const exhibits = project.hearingExhibits ?? [];
  const rehearsalIndex = exhibits.findIndex(e => e.id === rehearsal);
  const cancelExport = () => {
    const id = request.current;
    request.current = undefined;
    if (id) void window.ordinDiscovery?.cancelPreview?.(id)?.catch(() => {});
  };
  useEffect(() => () => cancelExport(), [project.id, project.hearingExhibits]);
  const currentExhibits = useRef(exhibits);
  currentExhibits.current = exhibits;
  const outlineSources = new Map<
    string,
    { file: LibraryFile; locator: string }
  >();
  for (const item of outline)
    for (const account of item.accounts) {
      if (!account.row || !account.file) continue;
      if (findingSourceState(account.row, originals) !== 'current') continue;
      outlineSources.set(exhibitKey(account.file.id, account.row.locator), {
        file: account.file,
        locator: account.row.locator,
      });
    }
  const saveExhibits = (
    change: (previous: HearingExhibit[]) => HearingExhibit[]
  ) => {
    update(previous => ({
      ...previous,
      projects: previous.projects.map(saved =>
        saved.id === project.id
          ? {
              ...saved,
              hearingExhibits: change(saved.hearingExhibits ?? []),
              updatedAt: Date.now(),
            }
          : saved
      ),
    }));
  };
  const move = (id: string, direction: number) => {
    saveExhibits(previous => {
      const at = previous.findIndex(item => item.id === id);
      if (at < 0 || !previous[at + direction]) return previous;
      const next = [...previous];
      next.splice(at + direction, 0, ...next.splice(at, 1));
      return next;
    });
  };
  const exportOffline = async () => {
    const api = window.ordinDiscovery?.exportHearing;
    if (!api || working) return;
    const items = [];
    for (const exhibit of exhibits) {
      if (exhibit.status !== 'admitted') continue;
      const item = hearingExportItem(
        exhibit,
        files.find(f => f.id === exhibit.fileId)
      );
      if (!item) {
        setNotice(
          'Check the page or clip for ' + exhibit.label + ' before exporting.'
        );
        return;
      }
      items.push(item);
    }
    if (!items.length) return;
    const id = crypto.randomUUID();
    request.current = id;
    setNotice('');
    setWorking(true);
    setExporting(true);
    try {
      const result = await api(project.id, items, id);
      if (request.current !== id)
        setNotice('Export stopped. Check any previously created copies.');
      else if (!result.ok) setNotice(result.error);
      else if (result.value)
        setNotice(
          'Open Hearing.html in ' +
            result.value +
            ' to play offline. ' +
            (items.some(item => item.mode === 'interval')
              ? 'Video requires current Google Chrome. Test each clip in Chrome on the presentation computer before the hearing. '
              : '') +
            'External copies stay separate from later edits.'
        );
    } catch {
      setNotice(
        'The hearing folder could not be saved. Check the destination and try again.'
      );
    } finally {
      request.current = undefined;
      setExporting(false);
      setWorking(false);
    }
  };
  const pinOutline = async () => {
    setWorking(true);
    setNotice('');
    try {
      const now = Date.now();
      const additions: HearingExhibit[] = [];
      let index = 0;
      for (const source of outlineSources.values()) {
        index++;
        if (source.locator.length > 240) {
          setNotice(
            source.file.name +
              ' has a citation locator over 240 characters. Shorten the pinpoint before hearing verification.'
          );
          return;
        }
        const result = await window.ordinDiscovery?.originalDigest?.(
          project.id,
          source.file.id
        );
        const digest = result?.ok ? result.value : '';
        if (!/^[\da-f]{64}$/.test(digest)) {
          setNotice(
            source.file.name +
              ' could not be verified. Resolve the original before hearing verification.'
          );
          return;
        }
        additions.push({
          id: exhibitKey(source.file.id, source.locator),
          fileId: source.file.id,
          locator: source.locator,
          label: 'Outline exhibit ' + index,
          status: 'proposed',
          digest,
          pinnedAt: now,
          updatedAt: now,
        });
      }
      if (!additions.length) {
        setNotice('No current witness-outline originals are available to pin.');
        return;
      }
      saveExhibits(previous => {
        // Preserve the existing order: re-verified exhibits refresh in place,
        // only genuinely new pins append.
        const byId = new Map(
          additions.map(addition => [addition.id, addition] as const)
        );
        const merged = previous.map(item => {
          const addition = byId.get(item.id);
          return addition
            ? {
                ...addition,
                status:
                  item.digest === addition.digest ? item.status : 'proposed',
                pinnedAt: item.pinnedAt,
              }
            : item;
        });
        const existing = new Set(previous.map(item => item.id));
        return [
          ...merged,
          ...additions.filter(addition => !existing.has(addition.id)),
        ];
      });
      setNotice(
        additions.length + ' outline exhibits verified for hearing use.'
      );
    } finally {
      setWorking(false);
    }
  };
  const cancelPreparedPresentation = () => {
    presentationAttempt.current++;
    const lease = previewLease.current;
    previewLease.current = undefined;
    if (lease)
      void window.ordinRecordings?.closePreview?.(lease)?.catch(() => {});
  };
  const blankPublic = () => {
    cancelPreparedPresentation();
    void window.ordinPresentation?.blank()?.catch(() => {});
  };
  const closePresentation = async () => {
    cancelPreparedPresentation();
    const result = await window.ordinPresentation?.close();
    const lease = previewLease.current;
    previewLease.current = undefined;
    if (lease) await window.ordinRecordings?.closePreview?.(lease);
    setNotice(
      result?.ok
        ? 'Presentation window closed.'
        : result?.error || 'Could not close the presentation window.'
    );
  };
  const selectRehearsal = (index: number) => {
    if (index >= 0) {
      blankPublic();
      setNotice('');
    }
    rehearse(exhibits[index]?.id);
  };
  const present = async (exhibit: HearingExhibit) => {
    rehearse(undefined);
    blankPublic();
    const attempt = presentationAttempt.current;
    const file = files.find(item => item.id === exhibit.fileId);
    if (!file) {
      setNotice('The verified original is unavailable.');
      return;
    }
    if (exhibit.status !== 'admitted') {
      setNotice(
        file.name +
          ' is not admitted for public presentation. The audience window was blanked.'
      );
      return;
    }
    setWorking(true);
    setNotice('');
    try {
      const checked = await window.ordinDiscovery?.originalDigest?.(
        project.id,
        exhibit.fileId
      );
      if (!checked?.ok || checked.value !== exhibit.digest) {
        setNotice(
          file.name + ' no longer matches the verified original bytes.'
        );
        return;
      }
      const kind = presentationKind(file.name);
      const request: PresentationRequest = {
        projectId: project.id,
        fileId: exhibit.fileId,
        locator: exhibit.locator,
        kind,
        pdfPages: file.pdfCoverage?.pages ?? undefined,
      };
      if (kind === 'pdf') {
        const page = approvedPage(exhibit.locator);
        if (!page) {
          blankPublic();
          setNotice(
            file.name +
              ' has no approved page in this citation. Choose the exact page before presenting.'
          );
          return;
        }
        const previewId = crypto.randomUUID();
        const approved = await window.ordinDiscovery?.pdfPage?.(
          project.id,
          file.id,
          page,
          'low',
          previewId
        );
        void window.ordinDiscovery?.cancelPreview?.(previewId).catch(() => {});
        if (!approved?.ok || approved.value.page !== page) {
          blankPublic();
          setNotice(
            file.name +
              ' page ' +
              page +
              ' is not a valid approved page: ' +
              (approved?.ok
                ? 'the page could not be selected.'
                : approved?.error)
          );
          return;
        }
      } else if (kind === 'audio' || kind === 'video') {
        const decision = approvedMedia(exhibit.locator, kind);
        if (!decision.approval) {
          blankPublic();
          setNotice(file.name + ': ' + decision.error);
          return;
        }
        const approval = decision.approval;
        const playback = await window.ordinRecordings?.playback?.(
          project.id,
          file.id
        );
        if (!playback?.ok) {
          blankPublic();
          setNotice(
            file.name +
              ' could not be checked before presentation: ' +
              (playback?.error || 'recording metadata unavailable')
          );
          return;
        }
        if (approval.start >= playback.value.duration) {
          blankPublic();
          setNotice(
            file.name +
              ' starts after the original ends; no public media was shown.'
          );
          return;
        }
        if (
          approval.track !== undefined &&
          !playback.value.tracks.some(track => track.index === approval.track)
        ) {
          blankPublic();
          setNotice(
            file.name +
              ' names a recording track that is not available; no public media was shown.'
          );
          return;
        }
        if (
          approval.mode === 'interval' &&
          (approval.end > playback.value.duration + 0.001 ||
            approval.end - approval.start > 45)
        ) {
          blankPublic();
          setNotice(
            file.name +
              ' has an invalid approved interval. Choose an end inside the original, no more than 45 seconds after the start.'
          );
          return;
        }
        const lease = await window.ordinRecordings?.openPreview?.({
          projectId: project.id,
          fileId: file.id,
          start: approval.start,
          end: approval.mode === 'interval' ? approval.end : undefined,
          frame: approval.mode === 'frame' ? true : undefined,
          track: approval.track,
        });
        if (!lease?.ok) {
          blankPublic();
          setNotice(
            file.name +
              ' could not prepare the approved presentation material: ' +
              (lease?.error || 'presentation lease unavailable')
          );
          return;
        }
        if (attempt !== presentationAttempt.current) {
          void window.ordinRecordings
            ?.closePreview?.(lease.value)
            ?.catch(() => {});
          return;
        }
        const previousLease = previewLease.current;
        previewLease.current = lease.value;
        request.lease = lease.value;
        if (previousLease)
          window.ordinRecordings
            ?.closePreview?.(previousLease)
            ?.catch(() => {});
      } else {
        blankPublic();
        setNotice(
          file.name +
            ' is not a PDF, audio recording, or video recording approved for bounded presentation.'
        );
        return;
      }
      const current = currentExhibits.current.find(
        item => item.id === exhibit.id
      );
      if (
        current?.status !== 'admitted' ||
        current.digest !== exhibit.digest ||
        current.fileId !== exhibit.fileId ||
        current.locator !== exhibit.locator ||
        attempt !== presentationAttempt.current
      ) {
        blankPublic();
        setNotice(
          file.name +
            ' is no longer admitted. The audience window was blanked before opening the exhibit.'
        );
        return;
      }
      const result = await window.ordinPresentation?.open(request);
      if (result?.ok && attempt === presentationAttempt.current) {
        setNotice('Exhibit is on the public presentation window.');
      } else {
        if (result?.ok) blankPublic();
        setNotice(
          result?.ok
            ? 'Presentation selection changed before the exhibit opened. The audience window was blanked.'
            : result?.error || 'Could not open the presentation window.'
        );
      }
    } catch {
      blankPublic();
      setNotice('Check the original before opening this exhibit.');
    } finally {
      setWorking(false);
    }
  };
  const admitted = exhibits.filter(item => item.status === 'admitted').length;
  const canExport = !!admitted && !!window.ordinDiscovery?.exportHearing;
  return (
    <section
      aria-label="Hearing binder"
      className="ordin-hearing-binder ordin-rs"
    >
      <header className="ordin-rs-head">
        <div className="ordin-rs-head-text">
          <h2 className="ok-h2">Hearing</h2>
          <p>
            The pages and clips you plan to show in court. Nothing reaches the
            audience screen until you mark it admitted and choose to present it.
          </p>
        </div>
        <div className="ordin-binder-meta">
          <strong>{project.hearingTitle || 'Next hearing'}</strong>
          {project.hearingDate ? (
            <DatePill iso={project.hearingDate} soonDays={14} />
          ) : (
            <StatusPill icon={<RsIcon.Calendar />}>No date set</StatusPill>
          )}
          {!!exhibits.length && (
            <span data-tnum>
              {exhibits.length} {exhibits.length === 1 ? 'exhibit' : 'exhibits'}
              {admitted ? ' · ' + admitted + ' admitted' : ''}
            </span>
          )}
        </div>
      </header>
      <ol className="ordin-binder-steps">
        <li>
          <span className="ordin-binder-step-num" aria-hidden="true">
            1
          </span>
          <h3>Pick what to show</h3>
          <p>
            Open a file, go to the page or the moment you want, and choose Add
            to hearing. It lands in the list below.
          </p>
          <div className="ordin-defense-actions">
            {openFiles && (
              <button
                type="button"
                className="o-btn"
                data-variant={exhibits.length ? undefined : 'primary'}
                onClick={openFiles}
              >
                Open Files
              </button>
            )}
            <button
              type="button"
              className="o-btn"
              disabled={working || !outlineSources.size}
              title={
                outlineSources.size
                  ? 'Checks each file has not changed, then adds it to the list'
                  : 'There are no confirmed witness conflicts to add yet'
              }
              onClick={() => void pinOutline()}
            >
              {working && <span className="o-spinner" aria-hidden="true" />}
              Add sources from witness comparisons
            </button>
          </div>
        </li>
        <li>
          <span className="ordin-binder-step-num" aria-hidden="true">
            2
          </span>
          <h3>Check each one in private</h3>
          <p>
            Practice shows the exact page or clip on your own screen only, so
            you know what the court will see.
          </p>
          <div className="ordin-defense-actions">
            <Button
              variant="secondary"
              prefix={<RsIcon.Play />}
              disabled={working || !exhibits.length || rehearsalIndex >= 0}
              onClick={() => selectRehearsal(0)}
            >
              Rehearse privately
            </Button>
          </div>
        </li>
        <li>
          <span className="ordin-binder-step-num" aria-hidden="true">
            3
          </span>
          <h3>Show it in court</h3>
          <p>
            Set an exhibit to Admitted, then choose Present exhibit. Ordin first
            checks the file has not changed.
            <InfoTip
              label="About verification and the audience window"
              align="end"
            >
              The audience window is a separate Ordin window that shows only the
              selected admitted exhibit, from verified original bytes. For a
              linked original, verification is not an offline copy: if its drive
              is disconnected it remains unavailable unless counsel explicitly
              creates and relinks an available copy. Save offline writes local
              copies of admitted pages and clips only. A saved folder can be
              opened without Ordin. Offline video requires current Google
              Chrome. Test each clip on the presentation computer before court.
              Keep it private and replace it after any change in admission.
            </InfoTip>
          </p>
          <div className="ordin-defense-actions">
            <Button
              variant="secondary"
              onClick={() => void closePresentation()}
            >
              Close presentation
            </Button>
            {canExport &&
              (exporting ? (
                <Button variant="secondary" onClick={cancelExport}>
                  Stop export
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  disabled={working}
                  onClick={() => void exportOffline()}
                >
                  Save offline ({admitted} admitted)
                </Button>
              ))}
          </div>
        </li>
      </ol>
      {notice && (
        <p role="status" className="ok-note ordin-binder-notice">
          <RsIcon.Screen />
          <span>{notice}</span>
        </p>
      )}
      <section aria-label="Hearing exhibits" className="ordin-binder-exhibits">
        <h3 className="ordin-binder-label">Your hearing list</h3>
        {rehearsalIndex >= 0 && (
          <HearingRehearsal
            projectId={project.id}
            files={files}
            exhibits={exhibits}
            index={rehearsalIndex}
            choose={selectRehearsal}
          />
        )}
        {exporting && (
          <p role="status" className="ordin-rs-quiet">
            Preparing admitted pages and clips…
          </p>
        )}
        {!exhibits.length ? (
          <RsEmpty icon={<RsIcon.Screen />} title="Nothing to show yet">
            <p>
              Start with step 1: open a file, find the page or the moment in a
              recording, and choose Add to hearing.
            </p>
          </RsEmpty>
        ) : (
          <ol>
            {exhibits.map((exhibit, index) => {
              const file = files.find(item => item.id === exhibit.fileId);
              return (
                <li
                  key={exhibit.id}
                  data-status={exhibit.status}
                  data-rehearsing={rehearsal === exhibit.id}
                >
                  <span
                    className="ordin-binder-num"
                    data-tnum
                    aria-hidden="true"
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div className="ordin-binder-exhibit">
                    <strong>{exhibit.label}</strong>
                    {file ? (
                      <SourceChip
                        name={file.name}
                        locator={exhibit.locator}
                        onOpen={() => openSource(file, exhibit.locator)}
                      />
                    ) : (
                      <SourceBlocked>
                        The file is missing · {exhibit.locator}
                      </SourceBlocked>
                    )}
                    <div className="ordin-hearing-edit">
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => selectRehearsal(index)}
                        aria-label={'Rehearse exhibit ' + (index + 1)}
                      >
                        Rehearse
                      </button>
                      {exhibits.length > 1 && (
                        <>
                          <button
                            type="button"
                            aria-label={'Move exhibit ' + (index + 1) + ' up'}
                            disabled={!index || working}
                            onClick={() => move(exhibit.id, -1)}
                          >
                            Move up
                          </button>
                          <button
                            type="button"
                            aria-label={'Move exhibit ' + (index + 1) + ' down'}
                            disabled={index === exhibits.length - 1 || working}
                            onClick={() => move(exhibit.id, 1)}
                          >
                            Move down
                          </button>
                        </>
                      )}
                      {exhibit.status === 'proposed' && (
                        <button
                          type="button"
                          aria-label={
                            'Remove exhibit ' + (index + 1) + ' from binder'
                          }
                          disabled={working}
                          onClick={() => {
                            if (rehearsal === exhibit.id) rehearse(undefined);
                            saveExhibits(previous =>
                              previous.filter(
                                e =>
                                  e.id !== exhibit.id || e.status !== 'proposed'
                              )
                            );
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <label className="ordin-binder-status">
                    {exhibit.status === 'admitted' ? (
                      <RsIcon.ShieldCheck />
                    ) : exhibit.status === 'offered' ? (
                      <RsIcon.Clock />
                    ) : (
                      <RsIcon.Dashed />
                    )}
                    <span className="ordin-binder-status-label">Status</span>
                    <select
                      value={exhibit.status}
                      onChange={event => {
                        const status = event.currentTarget
                          .value as HearingExhibitStatus;
                        saveExhibits(previous =>
                          previous.map(item =>
                            item.id === exhibit.id
                              ? { ...item, status, updatedAt: Date.now() }
                              : item
                          )
                        );
                        if (status !== 'admitted') {
                          cancelPreparedPresentation();
                          void window.ordinPresentation
                            ?.blank({
                              projectId: project.id,
                              fileId: exhibit.fileId,
                              locator: exhibit.locator,
                            })
                            ?.catch(() => {});
                          setNotice(
                            'Exhibit approval was revoked. If it was on the audience window, that window was blanked.'
                          );
                        }
                      }}
                    >
                      {Object.entries(hearingExhibitStatuses).map(
                        ([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        )
                      )}
                    </select>
                  </label>
                  <Button
                    variant={
                      exhibit.status === 'admitted' ? 'secondary' : 'plain'
                    }
                    className="ordin-binder-present"
                    disabled={working}
                    prefix={<RsIcon.Play />}
                    onClick={() => void present(exhibit)}
                  >
                    Present exhibit
                  </Button>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      <section
        aria-label="Witness examination outline"
        className="ordin-binder-outline"
      >
        <h3 className="ordin-binder-label">Questions for witnesses</h3>
        {!outline.length ? (
          <div className="ordin-binder-outline-empty">
            <p className="ordin-rs-quiet">
              When you confirm that two things a witness said conflict, both
              appear here with their sources, ready for cross-examination.
            </p>
            {openWitnesses && (
              <button type="button" className="o-btn" onClick={openWitnesses}>
                Go to witness comparisons
              </button>
            )}
          </div>
        ) : (
          outline.map(item => (
            <article
              key={item.pair.id}
              aria-label={item.pair.witness + ' examination point'}
              className="ordin-binder-point"
            >
              <h4>
                <RsIcon.User />
                {item.pair.witness}
              </h4>
              {item.pair.reason && (
                <p className="ordin-binder-note">{item.pair.reason}</p>
              )}
              <div className="ordin-pair-sides">
                {item.accounts.map((account, index) => {
                  const sourceFile = account.file;
                  const sourceRow = account.row;
                  return (
                    <dl key={account.label} className="ordin-pair-side">
                      <dt className="ordin-pair-label">
                        <span className="ordin-pair-mark" aria-hidden="true">
                          {index ? 'B' : 'A'}
                        </span>
                        {account.label}
                      </dt>
                      <dd className="ordin-pair-quote">
                        {sourceRow?.observation || 'Finding unavailable'}
                      </dd>
                      <dt>Question answered</dt>
                      <dd>{sourceRow?.question || 'Not recorded'}</dd>
                      <dt>Where it comes from</dt>
                      <dd>
                        {sourceFile && sourceRow ? (
                          <SourceChip
                            label={'Open ' + account.label.toLowerCase()}
                            name={sourceFile.name}
                            locator={sourceRow.locator}
                            onOpen={() =>
                              openSource(sourceFile, sourceRow.locator)
                            }
                          />
                        ) : (
                          <SourceBlocked>Source unavailable</SourceBlocked>
                        )}
                      </dd>
                    </dl>
                  );
                })}
              </div>
            </article>
          ))
        )}
      </section>
    </section>
  );
}
