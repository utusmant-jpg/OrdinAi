import type { TextPage } from '@affine/electron/ordin-discovery';
import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  CopyIcon,
} from '@blocksuite/icons/rc';
import { type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';
import { RelinkOriginal } from './relink-original';

function TextAtLocation({
  page,
  anchor,
}: {
  page: TextPage;
  anchor: Ref<HTMLSpanElement>;
}) {
  const { text, offset, citation } = page;
  const anchorEnd = offset + ((text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1);
  const caret = <span ref={anchor}>{text.slice(offset, anchorEnd)}</span>;
  if (!citation)
    return (
      <>
        {text.slice(0, offset)}
        {caret}
        {text.slice(anchorEnd)}
      </>
    );
  const before = text.slice(0, offset);
  const lineStart =
    Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1;
  const nextBreak = text.slice(anchorEnd).search(/[\r\n]/);
  const lineEnd = nextBreak < 0 ? text.length : anchorEnd + nextBreak;
  return (
    <>
      {text.slice(0, lineStart)}
      <mark className="odi-text-location">
        {text.slice(lineStart, offset)}
        {caret}
        {text.slice(anchorEnd, lineEnd)}
      </mark>
      {text.slice(lineEnd)}
    </>
  );
}

export function IndexedTextReader({
  projectId,
  file,
  fileId,
  locator,
  rows,
  onLocationChange,
  onNavigate,
}: {
  projectId: string;
  file: LibraryFile;
  fileId: string;
  locator?: string;
  rows?: boolean;
  onLocationChange?: (location?: string) => void;
  onNavigate?: () => void;
}) {
  const [target, setTarget] = useState<number | string>(locator ?? 0);
  const [line, setLine] = useState('');
  const [row, setRow] = useState('');
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<TextPage>();
  const [issue, setIssue] = useState('');
  const [originalState, setOriginalState] = useState<
    'changed' | 'unavailable' | undefined
  >();
  const [notice, setNotice] = useState('');
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let live = true;
    setPage(undefined);
    setIssue('');
    setOriginalState(undefined);
    setNotice('');
    const fail = () => {
      if (live) setIssue('Ordin could not open this part of the file.');
    };
    const request = window.ordinDiscovery?.textPage?.(
      projectId,
      fileId,
      target
    );
    if (!request) fail();
    else
      void request
        .then(result => {
          if (!live) return;
          if (result.ok) setPage(result.value);
          else {
            setOriginalState(result.originalState);
            if (result.originalState) setIssue(result.error);
            else fail();
          }
        })
        .catch(fail);
    return () => {
      live = false;
    };
  }, [projectId, fileId, target, retry]);
  useEffect(() => {
    anchor.current?.scrollIntoView?.({
      block: page?.citation ? 'center' : 'nearest',
    });
  }, [page]);
  const location = page?.citation ?? page?.locator;
  useLayoutEffect(() => {
    onLocationChange?.(location);
  }, [location, onLocationChange]);
  const copy = window.ordinDiscovery?.copyTextCitation;
  function navigate(next: number | string) {
    if (next === target) return;
    onNavigate?.();
    setPage(undefined);
    setTarget(next);
  }
  async function copyCitation() {
    if (!page || !copy) return;
    try {
      const result = await copy(projectId, fileId, target);
      setNotice(
        result.ok && result.value
          ? 'Citation copied.'
          : 'Ordin could not copy the citation. Try again.'
      );
    } catch {
      setNotice('Ordin could not copy the citation. Try again.');
    }
  }
  const goTo = (label: string, value: string, set: (v: string) => void) => (
    <form
      className="odi-goto"
      onSubmit={event => {
        event.preventDefault();
        if (/^[1-9]\d{0,14}$/.test(value)) navigate(label + ' ' + value);
      }}
    >
      <label>
        Go to {label.toLowerCase()}{' '}
        <input
          className="odi-input"
          value={value}
          inputMode="numeric"
          size={6}
          placeholder="Number"
          onChange={event => set(event.currentTarget.value)}
        />
      </label>
      <button type="submit" className="o-btn">
        Go
      </button>
    </form>
  );
  return (
    <section className="odi-view odi-reader" aria-label="Original text">
      <div className="odi-readbar">
        <div className="odi-pager" role="group" aria-label="Parts of this file">
          <button
            type="button"
            className="o-btn"
            disabled={!page || page.page === 0}
            onClick={() => page && navigate(page.page - 1)}
          >
            <ArrowLeftSmallIcon aria-hidden="true" />
            Previous
          </button>
          {page && page.pages > 1 && (
            <span className="odi-reader-pages">
              Part {page.page + 1} of {page.pages}
            </span>
          )}
          <button
            type="button"
            className="o-btn"
            disabled={!page || page.page >= page.pages - 1}
            onClick={() => page && navigate(page.page + 1)}
          >
            Next
            <ArrowRightSmallIcon aria-hidden="true" />
          </button>
        </div>
        <div className="odi-readbar-jump">
          {goTo('Line', line, setLine)}
          {rows && goTo('Row', row, setRow)}
          {copy && (
            <button
              type="button"
              className="o-btn odi-cite-btn"
              disabled={!page}
              title="Copy a citation to the line shown, ready to paste"
              onClick={() => void copyCitation()}
            >
              <CopyIcon aria-hidden="true" />
              Copy citation
            </button>
          )}
        </div>
      </div>
      {notice && (
        <p role="status" className="odi-notice">
          {notice}
        </p>
      )}
      {issue ? (
        <div role="alert" className="odi-empty odi-empty-card">
          <span className="odi-empty-icon" aria-hidden="true">
            !
          </span>
          <h3>
            {originalState === 'changed'
              ? 'This file has changed since it was added'
              : originalState === 'unavailable'
                ? 'Ordin cannot find this file'
                : 'This part could not be opened'}
          </h3>
          <p>{issue}</p>
          <div className="odi-empty-actions">
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={() => setRetry(n => n + 1)}
            >
              Try again
            </button>
            {!!originalState && (
              <RelinkOriginal
                file={file}
                onRelinked={() => setRetry(n => n + 1)}
              />
            )}
          </div>
        </div>
      ) : page ? (
        <article
          className="odi-text odi-text-plain"
          tabIndex={0}
          aria-label={location}
        >
          <strong>{location}</strong>
          <p>
            <TextAtLocation page={page} anchor={anchor} />
          </p>
        </article>
      ) : (
        <p role="status" className="odi-loading">
          <span className="o-spinner" aria-hidden="true" />
          Reading original text…
        </p>
      )}
    </section>
  );
}
