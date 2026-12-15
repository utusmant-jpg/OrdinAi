import './transcript-card.css';

import {
  ArrowDownSmallIcon,
  ArrowRightSmallIcon,
  MicrophoneIcon,
} from '@blocksuite/icons/rc';
import { useEffect, useState } from 'react';

import { transcriptChanged } from '../sections/recording-transcript';
import type { CaseCitation } from '../workspace-state';
import { recordingTime, transcriptData } from './recording-chat';

type Data = ReturnType<typeof transcriptData>;
const pageSize = 12;
export function transcriptParts(name: string, data: Data) {
  const header =
    name +
    '\n' +
    (data.partial
      ? 'Available machine transcript (coverage incomplete)'
      : 'Machine transcript') +
    '\n\n';
  const tracks = new Set(data.rows.map(r => r.track));
  const parts: string[] = [];
  let text = header;
  for (const row of data.rows) {
    const line =
      recordingTime(row.start) +
      ' – ' +
      recordingTime(row.end) +
      (tracks.size > 1 && row.track !== undefined
        ? ' · Track ' + row.track
        : '') +
      '  ' +
      row.text +
      '\n';
    if (text.length + line.length > 490000) {
      parts.push(text);
      text = header;
    }
    text += line;
  }
  parts.push(text);
  return parts;
}
export function TranscriptCard({
  file,
  initial,
}: {
  file: CaseCitation;
  initial: boolean;
}) {
  const [open, setOpen] = useState(initial);
  const [data, setData] = useState<Data>();
  const [page, setPage] = useState(0);
  const [failure, setFailure] = useState(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailure(false);
    setPage(0);
    setData(undefined);
    const load = async () => {
      const bridge = window.ordinDiscovery;
      const result = await bridge?.read(file.projectId, file.sourceId);
      if (
        !result?.ok ||
        result.value.projectId !== file.projectId ||
        result.value.id !== file.sourceId ||
        result.value.name !== file.sourceName
      )
        throw new Error();
      if (live) setData(transcriptData(result.value, file.sourceSha256));
    };
    const refresh = () =>
      void load().catch(() => {
        if (live) setFailure(true);
      });
    refresh();
    const changed = (event: Event) => {
      const { fileId, projectId } = (event as CustomEvent).detail ?? {};
      if (fileId === file.sourceId && projectId === file.projectId) refresh();
    };
    window.addEventListener(transcriptChanged, changed);
    return () => {
      window.removeEventListener(transcriptChanged, changed);
      live = false;
    };
  }, [open, file.projectId, file.sourceId, file.sourceName, file.sourceSha256]);
  const save = async () => {
    if (!data || saving) return;
    setSaving(true);
    setNotice('');
    try {
      const parts = transcriptParts(file.sourceName, data);
      for (const [i, part] of parts.entries()) {
        const name =
          file.sourceName.replace(/[\\/:*?"<>|]/g, '-').slice(0, 135) +
          ' - transcript' +
          (parts.length > 1 ? ' ' + (i + 1) + ' of ' + parts.length : '') +
          '.txt';
        const saved = await window.ordinDiscovery?.saveText?.(name, part);
        if (!saved?.ok) throw new Error();
        if (!saved.value) {
          if (i) setNotice(i + ' of ' + parts.length + ' parts saved.');
          return;
        }
      }
      setNotice('Saved');
    } finally {
      setSaving(false);
    }
  };
  const pages = data ? Math.ceil(data.rows.length / pageSize) : 0;
  return (
    <section
      className="ordin-transcript-card"
      aria-label={'Transcript for ' + file.sourceName}
    >
      <header>
        <button
          type="button"
          className="ordin-transcript-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="ordin-transcript-icon" aria-hidden="true">
            <MicrophoneIcon />
          </span>
          <span className="ordin-transcript-name">
            <small>Transcript</small>
            {file.sourceName}
          </span>
          <span className="ordin-transcript-state" aria-hidden="true">
            {open ? 'Hide' : 'Show'}
            {open ? <ArrowDownSmallIcon /> : <ArrowRightSmallIcon />}
          </span>
        </button>
        {open && !!data?.rows.length && (
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            onClick={() => {
              save().catch(() => setNotice('Couldn’t save the transcript.'));
            }}
            disabled={saving}
          >
            Save transcript
          </button>
        )}
      </header>
      {open &&
        (failure ? (
          <p>
            Ordin could not open the recording. Check that the file is still
            where it was.
          </p>
        ) : !data ? (
          <p role="status">Loading transcript…</p>
        ) : !data.rows.length ? (
          <p>This recording has no transcript yet.</p>
        ) : (
          <>
            <small>
              {data.partial
                ? 'Written by a computer, and parts are missing. Check it against the recording.'
                : 'Written by a computer. Check important words against the recording.'}{' '}
              {notice}
            </small>
            <div className="ordin-transcript-page" key={page}>
              {data.rows
                .slice(page * pageSize, (page + 1) * pageSize)
                .map((r, i) => (
                  <p key={i}>
                    <time>
                      {recordingTime(r.start)} – {recordingTime(r.end)}
                      {r.track !== undefined ? ' · Track ' + r.track : ''}
                    </time>
                    {r.text}
                  </p>
                ))}
            </div>
            {pages > 1 && (
              <footer>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </button>
                <span data-tnum>
                  Part {page + 1} of {pages}
                </span>
                <button
                  type="button"
                  className="o-btn"
                  data-size="sm"
                  disabled={page + 1 >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </footer>
            )}
          </>
        ))}
    </section>
  );
}
