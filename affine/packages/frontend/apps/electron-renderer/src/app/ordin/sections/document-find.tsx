import { IconButton } from '@affine/component/ui/button';
import type {
  DiscoveryContent,
  TextFindResult,
} from '@affine/electron/ordin-discovery';
import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  CloseIcon,
  SearchIcon,
} from '@blocksuite/icons/rc';
import {
  type RefObject,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { isUnconfirmedSpeech, unconfirmedSpeechLabel } from '../speech-lead';
import { plainLocator } from './source-label';

export type DocumentMatch = {
  locator: string;
  before: string;
  text: string;
  after: string;
  unconfirmedSpeech?: true;
  /** UTF-16 offset in the saved passage, where repeated matches differ. */
  source?: { index: number; start: number };
};
const maximum = 200;
export function matchesInSource(
  data: DiscoveryContent | undefined,
  query: string
) {
  const matches: DocumentMatch[] = [];
  if (!data || !query.trim()) return { matches, limited: false };
  const escaped = query
    .trim()
    .split(/\s+/u)
    .map(word =>
      Array.from(word, ch =>
        '\\^$.*+?()[]{}|'.includes(ch) ? '\\' + ch : ch
      ).join('')
    )
    .join('\\s+');
  const pattern = new RegExp(escaped, 'giu');
  for (const [index, p] of data.passages.entries()) {
    const unconfirmedSpeech = isUnconfirmedSpeech(p);
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(p.text))) {
      if (matches.length === maximum) return { matches, limited: true };
      const start = m.index,
        end = start + m[0].length;
      matches.push({
        locator: p.locator,
        source: { index, start },
        ...(unconfirmedSpeech && { unconfirmedSpeech: true }),
        before:
          (start > 55 ? '…' : '') +
          p.text.slice(Math.max(0, start - 55), start),
        text: m[0],
        after:
          p.text.slice(end, end + 85) + (p.text.length > end + 85 ? '…' : ''),
      });
    }
  }
  return { matches, limited: false };
}
export function DocumentFind({
  input,
  data,
  issue,
  indexedFile,
  hasText,
  readerNavigation,
  onMatch,
  onClose,
}: {
  input: RefObject<HTMLInputElement | null>;
  data?: DiscoveryContent;
  issue: string;
  indexedFile?: { projectId: string; fileId: string };
  hasText: boolean;
  readerNavigation: RefObject<number>;
  onMatch: (match: DocumentMatch) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState({ value: '', navigation: 0 }),
    deferred = useDeferredValue(query);
  const [position, setPosition] = useState({ query: '', index: 0 });
  const indexed = !!indexedFile;
  const projectId = indexedFile?.projectId,
    fileId = indexedFile?.fileId;
  const [hits, setHits] = useState<{ query: string; value?: TextFindResult }>();
  useEffect(() => {
    const find = window.ordinDiscovery?.findText;
    if (!find || !projectId || !fileId || !deferred.value.trim()) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void find(projectId, fileId, deferred.value)
        .then(result => {
          if (live)
            setHits({
              query: deferred.value,
              value: result.ok ? result.value : undefined,
            });
        })
        .catch(() => {
          if (live) setHits({ query: deferred.value });
        });
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
      void find(projectId, fileId, '').catch(() => {});
    };
  }, [deferred.value, projectId, fileId]);
  const result = useMemo(
    () =>
      indexed
        ? hits?.query === deferred.value
          ? hits.value
          : undefined
        : matchesInSource(data, deferred.value),
    [data, deferred.value, hits, indexed]
  );
  const matches = deferred === query ? (result?.matches ?? []) : [];
  const limited = result?.limited;
  const index =
    position.query === deferred.value
      ? Math.min(position.index, Math.max(0, matches.length - 1))
      : 0;
  const current = matches[index],
    show = useRef(onMatch);
  const attempted = useRef<typeof query>(undefined);
  show.current = onMatch;
  useEffect(() => {
    input.current?.focus();
  }, [input]);
  useEffect(() => {
    if ((indexed ? !result : !data) || attempted.current === deferred) return;
    attempted.current = deferred;
    if (current && readerNavigation.current === deferred.navigation)
      show.current(current);
  }, [current, data, deferred, indexed, readerNavigation, result]);
  const move = (offset: number) => {
    if (!matches.length) return;
    const next = (index + matches.length + offset) % matches.length;
    setPosition({ query: deferred.value, index: next });
    onMatch(matches[next]);
  };
  const info = !hasText
    ? 'Ordin has no text for this file, so there is nothing to search.'
    : indexed
      ? !deferred.value.trim()
        ? 'Type a word or phrase to find it in this file.'
        : hits?.query !== deferred.value
          ? 'Searching this file…'
          : !hits.value
            ? 'Ordin could not search this file. Close this and try again.'
            : 'Nothing in this file matches. Check the spelling or try fewer words.'
      : issue
        ? issue
        : !data
          ? 'Getting the text of this file ready…'
          : deferred.value.trim()
            ? 'Nothing in this file matches. Check the spelling or try fewer words.'
            : 'Type a word or phrase to find it in this file.';
  return (
    <div
      className="odi-find"
      role="search"
      aria-label="Find in this file"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (
          e.key === 'F3' ||
          (e.key === 'Enter' && e.target === input.current)
        ) {
          e.preventDefault();
          move(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <div className="odi-find-line">
        <span className="odi-find-field">
          <SearchIcon aria-hidden="true" />
          <input
            ref={input}
            value={query.value}
            maxLength={256}
            aria-label="Find in this file"
            placeholder="Find a word or phrase"
            onChange={e =>
              setQuery({
                value: e.currentTarget.value,
                navigation: readerNavigation.current,
              })
            }
          />
          <span className="odi-find-count" aria-live="polite">
            {current
              ? `${index + 1} of ${matches.length}${limited ? '+' : ''}`
              : ''}
          </span>
        </span>
        <IconButton
          icon={<ArrowLeftSmallIcon />}
          aria-label="Previous match"
          tooltip="Previous match"
          disabled={matches.length < 2}
          onClick={() => move(-1)}
        />
        <IconButton
          icon={<ArrowRightSmallIcon />}
          aria-label="Next match"
          tooltip="Next match"
          disabled={matches.length < 2}
          onClick={() => move(1)}
        />
        <IconButton
          icon={<CloseIcon />}
          aria-label="Close find"
          tooltip="Close find"
          onClick={onClose}
        />
      </div>
      {current ? (
        <p className="odi-match">
          <strong>
            {'unconfirmedSpeech' in current && current.unconfirmedSpeech
              ? unconfirmedSpeechLabel
              : 'Match'}{' '}
            · {plainLocator(current.locator)}
          </strong>
          <span>
            {current.before}
            <mark>{current.text}</mark>
            {current.after}
          </span>
        </p>
      ) : (
        <p className="odi-find-info">{info}</p>
      )}
    </div>
  );
}
