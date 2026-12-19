import './document-inspector.css';

import type { RedactedPdfPreview } from '@affine/electron/ordin-discovery';
import { useState } from 'react';

import { useAuditRecorder } from '../audit-recorder';
import { Status } from '../ui/kit';
import { redactedPdfReceiptSubject } from './redacted-pdf-receipt';

function terms(input: string) {
  return [
    ...new Map(
      input
        .split(/\r?\n/)
        .map(term => term.trim())
        .filter(term => term)
        .map(term => [term.toLocaleLowerCase(), term])
    ).values(),
  ];
}
function percent(value: number) {
  return (value * 100).toFixed(1) + '%';
}
export function RedactedPdfExport({
  projectId,
  fileId,
  fileName,
}: {
  projectId: string;
  fileId: string;
  fileName: string;
}) {
  const [pages, setPages] = useState('');
  const [phrases, setPhrases] = useState('');
  const [preview, setPreview] = useState<RedactedPdfPreview>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'prepare' | 'save' | ''>('');
  const [saved, setSaved] = useState(false);
  const recordAudit = useAuditRecorder();
  const available = !!window.ordinDiscovery?.prepareRedactedPdf;
  function receipt(
    action:
      | 'redacted-pdf-previewed'
      | 'redacted-pdf-save-completed'
      | 'redacted-pdf-save-canceled'
      | 'redacted-pdf-save-failed',
    exact: RedactedPdfPreview,
    savedFileName?: string
  ) {
    return {
      action,
      subject: redactedPdfReceiptSubject({
        action,
        fileId,
        sourceName: fileName,
        sourceSha256: exact.originalSha256,
        outputFileName: savedFileName ?? exact.fileName,
        outputSha256: exact.sha256,
        includedPages: exact.includedPages,
        withheldTerms: terms(phrases),
      }),
      projectId,
      contentDigest: exact.sha256,
    };
  }
  function auditNotice(recorded: boolean) {
    return recorded
      ? ''
      : ' Ordin could not add this to the case activity record, so keep your own note of it.';
  }
  async function prepare() {
    const api = window.ordinDiscovery?.prepareRedactedPdf;
    if (!api || busy) return;
    setBusy('prepare');
    setNotice('');
    setSaved(false);
    setPreview(undefined);
    try {
      const result = await api(projectId, fileId, {
        pages,
        terms: terms(phrases),
      });
      if (result.ok) {
        setPreview(result.value);
        const recorded = await recordAudit(
          receipt('redacted-pdf-previewed', result.value)
        );
        if (!recorded) setNotice(auditNotice(false).trim());
      } else setNotice(result.error);
    } catch {
      setNotice(
        'Ordin could not make the preview, so nothing was saved. Try again.'
      );
    } finally {
      setBusy('');
    }
  }
  async function save() {
    const api = window.ordinDiscovery?.saveRedactedPdf;
    if (!api || !preview || busy) return;
    setBusy('save');
    setNotice('');
    try {
      const result = await api(projectId, fileId, preview.id);
      if (result.ok && result.value) {
        const recorded = await recordAudit(
          receipt('redacted-pdf-save-completed', preview, result.value.fileName)
        );
        setNotice(
          'Saved the redacted copy: ' +
            result.value.path +
            ' · SHA-256 ' +
            result.value.sha256 +
            auditNotice(recorded)
        );
        setSaved(true);
      } else if (result.ok) {
        const recorded = await recordAudit(
          receipt('redacted-pdf-save-canceled', preview)
        );
        setNotice(
          'Nothing was saved. The preview is still here when you are ready.' +
            auditNotice(recorded)
        );
      } else {
        const recorded = await recordAudit(
          receipt('redacted-pdf-save-failed', preview)
        );
        setNotice(result.error + auditNotice(recorded));
      }
    } catch {
      const recorded = await recordAudit(
        receipt('redacted-pdf-save-failed', preview)
      );
      setNotice(
        'Ordin could not save the redacted copy. Try again, or choose another folder.' +
          auditNotice(recorded)
      );
    } finally {
      setBusy('');
    }
  }
  if (!available) return null;
  const step = preview ? 2 : 1;
  const places = preview?.redactionCount ?? 0;
  return (
    <section className="odr" aria-label="Make a redacted copy">
      <ol className="odr-steps" aria-label="Steps">
        {['Choose what to hide', 'Check the preview', 'Save the copy'].map(
          (label, index) => (
            <li
              key={label}
              data-state={
                saved || index + 1 < step
                  ? 'done'
                  : index + 1 === step
                    ? 'current'
                    : undefined
              }
              aria-current={!saved && index + 1 === step ? 'step' : undefined}
            >
              <span className="odr-step-dot" aria-hidden="true">
                {saved || index + 1 < step ? '✓' : index + 1}
              </span>
              {label}
            </li>
          )
        )}
      </ol>
      <p className="odr-lede">
        Ordin makes a new PDF with the words you list blacked out. Your original
        file is never changed.
      </p>
      <div className="odr-fields">
        <label>
          <span className="odr-label">Words to black out</span>
          <span className="odr-hint">
            One on each line, typed exactly as it appears: a name, a phone
            number, an address.
          </span>
          <textarea
            aria-label="Exact phrases to withhold"
            rows={3}
            value={phrases}
            placeholder={'Jane Doe\n555-0142'}
            onChange={event => {
              setPhrases(event.currentTarget.value);
              setPreview(undefined);
              setSaved(false);
            }}
          />
        </label>
        <label>
          <span className="odr-label">Pages to include</span>
          <span className="odr-hint">
            Leave empty for every page, or type the pages you want, like 1-3, 5.
          </span>
          <input
            aria-label="Pages to include in redacted PDF"
            value={pages}
            placeholder="Every page"
            onChange={event => {
              setPages(event.currentTarget.value);
              setPreview(undefined);
              setSaved(false);
            }}
          />
        </label>
      </div>
      <div className="odr-action">
        <button
          type="button"
          className="o-btn"
          data-variant={preview ? undefined : 'primary'}
          disabled={busy === 'prepare'}
          onClick={() => void prepare()}
        >
          {busy === 'prepare' && (
            <span className="o-spinner" aria-hidden="true" />
          )}
          {busy === 'prepare'
            ? 'Making the preview…'
            : preview
              ? 'Make the preview again'
              : 'Preview the redacted copy'}
        </button>
        <span className="odr-hint">
          Nothing is saved until you have seen the preview.
        </span>
      </div>
      {preview && (
        <div className="odr-preview">
          <div className="odr-preview-head">
            <h4>This is exactly what will be saved</h4>
            <Status tone="warning">Check every page before you save</Status>
          </div>
          <p className="odr-summary">
            {preview.includedPages.length === 1 ? 'Page ' : 'Pages '}
            {preview.includedPages.join(', ')} ·{' '}
            {places === 0
              ? 'nothing blacked out'
              : places === 1
                ? '1 place blacked out'
                : places + ' places blacked out'}
          </p>
          <div className="odr-pages">
            {preview.previews.map(page => (
              <figure key={page.page}>
                <figcaption>Page {page.page} of the original</figcaption>
                <img
                  alt={'Exact redacted PDF output, source page ' + page.page}
                  src={'data:image/png;base64,' + page.png}
                />
              </figure>
            ))}
          </div>
          <p className="odr-label">Words a reader can still find in the copy</p>
          <p className="odr-hint">
            Read this through. Nothing you meant to hide should appear here.
          </p>
          <pre aria-label="Extracted redacted PDF text">
            {preview.extractedText}
          </pre>
          <details className="odi-fold odr-technical">
            <summary>Technical details</summary>
            <dl className="odr-hashes">
              <dt>Fingerprint of the copy (SHA-256)</dt>
              <dd>
                <code>{preview.sha256}</code>
              </dd>
              <dt>Fingerprint of the original (SHA-256)</dt>
              <dd>
                <code>{preview.originalSha256}</code>
              </dd>
            </dl>
            {!!preview.regions.length && (
              <ul aria-label="Redacted regions" className="odr-regions">
                {preview.regions.map((region, index) => (
                  <li key={index}>
                    Page {region.page}: x {percent(region.x)}, y{' '}
                    {percent(region.y)}, width {percent(region.width)}, height{' '}
                    {percent(region.height)}
                  </li>
                ))}
              </ul>
            )}
          </details>
          <div className="odr-save">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              disabled={busy === 'save'}
              onClick={() => void save()}
            >
              {busy === 'save' && (
                <span className="o-spinner" aria-hidden="true" />
              )}
              {busy === 'save' ? 'Saving…' : 'Save this redacted copy'}
            </button>
            <span className="odr-hint">
              Saves exactly the pages shown above, as a new file.
            </span>
          </div>
        </div>
      )}
      {notice && (
        <p className="odr-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
