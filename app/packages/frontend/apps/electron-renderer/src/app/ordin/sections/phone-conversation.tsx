import './phone-conversation.css';

import type {
  DiscoveryContent,
  PhoneMessage,
  PhonePage,
  PhoneQuery,
} from '@affine/electron/ordin-discovery';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';

function loadedMessages(data?: DiscoveryContent) {
  if (!data || !data.passages.length) return;
  const messages: PhoneMessage[] = [];
  try {
    for (const part of data.passages) {
      if (!/^Messages? \d+(?:–\d+)?$/.test(part.locator)) return;
      for (const line of part.text.split('\n')) {
        const record = JSON.parse(line);
        if (
          !record ||
          ![
            'sender',
            'recipient',
            'timestamp',
            'id',
            'body',
            'thread',
            'reply',
            'attachment',
            'status',
            'locator',
          ].every(key => typeof record[key] === 'string')
        )
          return;
        messages.push({
          ...record,
          reference: record.locator,
          locator: part.locator,
        });
      }
    }
  } catch {
    return;
  }
  return messages;
}

function localQuery(messages: PhoneMessage[], query: PhoneQuery): PhonePage {
  const needle = query.search.trim().toLowerCase();
  const matches = messages.filter(
    m =>
      (!query.thread || query.thread === m.thread) &&
      (!needle || Object.values(m).some(v => v.toLowerCase().includes(needle)))
  );
  return {
    total: matches.length,
    threads: [...new Set(messages.map(m => m.thread).filter(Boolean))],
    messages: matches.slice(query.start, query.start + 50),
    omitted: 0,
  };
}

export function PhoneConversation({
  file,
  data,
  locator,
  onSource,
  children,
}: {
  file: LibraryFile;
  data?: DiscoveryContent;
  locator?: string;
  onSource: (location: string) => void;
  children: ReactNode;
}) {
  const [showSource, setShowSource] = useState(!!locator);
  const [query, setQuery] = useState<PhoneQuery>({
    start: 0,
    search: '',
    thread: '',
  });
  const [found, setFound] = useState<PhonePage | null>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [back, setBack] = useState<number[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const local = useMemo(
    () =>
      /\.(?:html?|ufdr)$/i.test(file.name) ? loadedMessages(data) : undefined,
    [data, file.name]
  );
  const page = useMemo(
    () => (local ? localQuery(local, query) : found),
    [local, found, query]
  );
  const csv = /\.(csv|tsv)$/i.test(file.name) && file.textIndexed;
  useEffect(() => {
    setShowSource(!!locator);
  }, [locator]);
  useEffect(() => {
    if (search === query.search) return;
    const timer = setTimeout(() => {
      setBack([]);
      setQuery(q => ({ ...q, start: 0, search }));
    }, 230);
    return () => clearTimeout(timer);
  }, [search, query.search]);
  useEffect(() => {
    if (!csv || !file.projectId || !window.ordinDiscovery?.phoneMessages)
      return;
    let live = true;
    setLoading(true);
    setFailed(false);
    void window.ordinDiscovery
      .phoneMessages(file.projectId, file.id, query)
      .then(r => {
        if (!live) return;
        if (r.ok) setFound(r.value);
        else {
          setFound(null);
          setFailed(true);
        }
      })
      .catch(() => {
        if (live) {
          setFound(null);
          setFailed(true);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [csv, file.id, file.projectId, file.updatedAt, query]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [page]);
  if (!page)
    return (
      <>
        {failed && query.search && (
          <p role="status" className="odi-notice">
            Ordin could not search the messages. The original is shown below.
          </p>
        )}
        {children}
      </>
    );
  if (showSource)
    return (
      <>
        <div className="odi-controls">
          <button
            type="button"
            className="o-btn"
            onClick={() => setShowSource(false)}
          >
            Back to messages
          </button>
          <span>{file.name}</span>
        </div>
        {children}
      </>
    );
  const next = query.start + page.messages.length;
  const references = new Map<string, PhoneMessage | null>();
  const sides = new Map<string, Set<string>>();
  for (const m of page.messages) {
    const senders = sides.get(m.thread) ?? new Set<string>();
    if (m.sender) senders.add(m.sender);
    if (m.recipient) senders.add(m.recipient);
    sides.set(m.thread, senders);
    if (
      m.id &&
      m.thread &&
      !query.search &&
      page.total === page.messages.length
    ) {
      const key = JSON.stringify([m.thread, m.id]);
      references.set(key, references.has(key) ? null : m);
    }
  }
  return (
    <section className="odi-view" aria-label="Phone messages">
      <div className="odi-controls odi-phone-bar">
        <input
          type="search"
          className="odi-input"
          placeholder="Search messages"
          aria-label="Search messages"
          maxLength={256}
          value={search}
          onChange={e => setSearch(e.currentTarget.value)}
        />
        {!!page.threads.length && (
          <select
            aria-label="Conversation"
            className="odi-select"
            value={query.thread}
            onChange={e => {
              setBack([]);
              setQuery({ ...query, start: 0, thread: e.currentTarget.value });
            }}
          >
            <option value="">All conversations</option>
            {page.threads.map(t => (
              <option value={t} key={t}>
                {t}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="odi-phone-scroll" ref={scroll} aria-busy={loading}>
        {page.messages.map((m, i) => {
          const prev = page.messages[i - 1];
          const reply = references.get(JSON.stringify([m.thread, m.reply]));
          const row =
            'reference' in m && typeof m.reference === 'string'
              ? m.reference
              : m.locator;
          const people = sides.get(m.thread);
          const paired = people?.size === 2;
          const right = paired && m.sender === [...people].sort()[1];
          const stamp =
            /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(.*)$/.exec(
              m.timestamp
            );
          const detail = [
            m.id && 'ID ' + m.id,
            (m.body || m.attachment || m.reply) && m.status,
            m.recipient && 'To ' + m.recipient,
            m.timestamp,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div key={row}>
              {m.thread && prev?.thread !== m.thread && <h4>{m.thread}</h4>}
              {stamp &&
                (!prev ||
                  prev.thread !== m.thread ||
                  !prev.timestamp.startsWith(stamp[1]) ||
                  !prev.timestamp.endsWith(stamp[3])) && (
                  <div className="odi-message-date">
                    {stamp[1]} {stamp[3]}
                  </div>
                )}
              <article
                className="odi-message"
                data-reverse={right || undefined}
              >
                <header>
                  <strong>
                    {m.sender || 'Sender unlisted'}
                    {!paired && m.recipient ? ' → ' + m.recipient : ''}
                  </strong>
                  <span>{stamp?.[2] ?? m.timestamp}</span>
                </header>
                {m.reply && (
                  <blockquote>
                    Reply to {m.reply}
                    {reply && reply !== m && reply.body && <p>{reply.body}</p>}
                  </blockquote>
                )}
                {m.body && <p>{m.body}</p>}
                {!m.body && !m.attachment && !m.reply && m.status && (
                  <p>{m.status}</p>
                )}
                {m.attachment && (
                  <div className="odi-phone-file">
                    Attachment · {m.attachment}
                  </div>
                )}
                <footer>
                  <button
                    type="button"
                    className="odi-phone-link"
                    title={'Open source · ' + m.locator}
                    onClick={() => {
                      setShowSource(true);
                      onSource(m.locator);
                    }}
                  >
                    {row}
                  </button>
                  <details>
                    <summary title={detail} aria-label={'Details for ' + row}>
                      Details
                    </summary>
                    {detail}
                  </details>
                </footer>
              </article>
            </div>
          );
        })}
        {!page.total && <p className="odi-loading">No matching messages.</p>}
      </div>
      <div className="odi-controls odi-phone-end">
        <span role="status">
          {loading
            ? 'Searching…'
            : (page.total > page.messages.length
                ? query.start + 1 + '–' + next + ' of '
                : '') +
              page.total.toLocaleString() +
              (page.total === 1 ? ' message' : ' messages')}
        </span>
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          onClick={() => setShowSource(true)}
        >
          Source text
        </button>
        {!!back.length && (
          <button
            type="button"
            className="o-btn"
            disabled={loading}
            onClick={() => {
              setQuery({ ...query, start: back[back.length - 1] });
              setBack(back.slice(0, -1));
            }}
          >
            Previous
          </button>
        )}
        {next < page.total && (
          <button
            type="button"
            className="o-btn"
            disabled={loading}
            onClick={() => {
              setBack([...back, query.start]);
              setQuery({ ...query, start: next });
            }}
          >
            Next
          </button>
        )}
        {!!page.omitted && (
          <span>{page.omitted} other rows in the original text</span>
        )}
        {local && <span>Messages only · Attachments listed by name</span>}
      </div>
    </section>
  );
}
