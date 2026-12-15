import type {
  CaseBrain,
  CaseBrainCitation,
} from '@affine/electron/ordin-case-brain';
import { type ReactNode, useMemo, useState } from 'react';

import { shortFileName, shortLocator } from './sections/review-suite-ui';
import {
  type Account,
  accountQuestion,
  compareAccounts,
  differingDetail,
  relatedPassage,
  saveWitnessFindings,
  witnessAccounts,
} from './witness-accounts';
import type { LibraryFile, WorkspaceState } from './workspace-state';

export function WitnessComparison({
  brain,
  files,
  query,
  cite,
  update,
  initialId,
  reviewNames,
}: {
  brain: CaseBrain;
  files: LibraryFile[];
  query: string;
  cite: (value: CaseBrainCitation[]) => ReactNode;
  update?: (fn: (state: WorkspaceState) => WorkspaceState) => void;
  initialId?: string;
  reviewNames?(name: string): void;
}) {
  const groups = useMemo(() => witnessAccounts(brain, files), [brain, files]);
  const [personId, setPersonId] = useState(initialId);
  const [choices, setChoices] = useState<string[]>([]);
  const [saved, setSaved] = useState('');
  const [includeRelated, setIncludeRelated] = useState<string>();
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of groups) {
      const key = g.person.name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [groups]);
  const available = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return groups;
    return groups
      .map(group => {
        const person = [group.person.name, ...group.person.aliases]
          .join(' ')
          .toLowerCase();
        const terms = words.filter(w => !person.includes(w));
        if (!terms.length) return group;
        const accounts = group.accounts.filter(row => {
          const body = [
            row.kind,
            row.citation.quote,
            row.citation.sourceName,
            row.citation.locator,
            ...row.dates,
          ]
            .join(' ')
            .toLowerCase();
          return terms.every(term => body.includes(term));
        });
        return { ...group, accounts };
      })
      .filter(g => g.accounts.length);
  }, [groups, query]);
  if (personId && !query && !groups.some(g => g.person.id === personId)) {
    return (
      <div className="os-brain-empty">
        <p>
          Ordin has not linked anything this person said to a page or moment
          yet.
        </p>
        {groups.length > 0 && (
          <button
            className="o-btn"
            type="button"
            onClick={() => {
              setPersonId(undefined);
              setChoices([]);
              setIncludeRelated(undefined);
              setSaved('');
            }}
          >
            View other accounts
          </button>
        )}
      </div>
    );
  }
  const group = available.find(x => x.person.id === personId) ?? available[0];
  if (!group)
    return (
      <p className="os-brain-empty">
        {query
          ? 'No one matches your search.'
          : 'What each person said appears here as Ordin links people to pages and recordings.'}
      </p>
    );
  const { person } = group;
  const related = available.filter(
    g =>
      g.person.id !== person.id &&
      g.person.name.toLowerCase() === person.name.toLowerCase()
  );
  const together = related.length > 0 && includeRelated === person.id;
  const accounts = together
    ? [
        ...new Map(
          [...group.accounts, ...related.flatMap(g => g.accounts)].map(r => [
            r.key,
            r,
          ])
        ).values(),
      ]
    : group.accounts;
  const first = accounts.find(x => x.key === choices[0]) ?? accounts[0];
  const other = accounts.filter(x => x !== first);
  const second =
    other.find(x => x.key === choices[1]) ?? relatedPassage(first, other);
  const emphasis = second && differingDetail(first, second)?.facet.words;
  const rows = second ? [first, second] : [first];
  const mixed = rows.some(row => !group.accounts.some(r => r.key === row.key));
  const choiceKey = JSON.stringify([person.id, ...rows.map(r => r.key)]);
  const save = () => {
    update?.(s =>
      saveWitnessFindings(s, brain.projectId, person.name, rows, Date.now())
    );
    setSaved(choiceKey);
  };
  const select = (value: Account, index: number) => {
    const a = index === 0 ? value : first,
      b = index === 1 ? value : second;
    setChoices(a === b ? [value.key, first.key] : [a.key, b?.key ?? '']);
    setSaved('');
  };
  return (
    <section className="ov-accounts" aria-label="Witness accounts">
      <div className="ov-accounts-tools">
        <label className="ov-field">
          Compare accounts for
          <select
            className="ordin-field"
            value={person.id}
            onChange={e => {
              setPersonId(e.target.value);
              setChoices([]);
              setIncludeRelated(undefined);
              setSaved('');
            }}
          >
            {available.map(g => (
              <option key={g.person.id} value={g.person.id}>
                {g.person.name} · {g.accounts.length}
                {(nameCounts.get(g.person.name.toLowerCase()) ?? 0) > 1
                  ? ' · ' + g.accounts[0].citation.sourceName
                  : ''}
              </option>
            ))}
          </select>
        </label>
        {reviewNames && (
          <button
            type="button"
            className="o-btn"
            title="See the names Ordin thinks may belong to this person"
            onClick={() => reviewNames(person.name)}
          >
            Review names
          </button>
        )}
      </div>
      {!!related.length && (
        <label className="ov-check">
          <input
            type="checkbox"
            checked={together}
            onChange={e => {
              setIncludeRelated(e.target.checked ? person.id : undefined);
              setChoices([]);
              setSaved('');
            }}
          />
          Compare other entries named {person.name} without joining them
        </label>
      )}
      <div className="ov-sides">
        {rows.map((row, i) => (
          <article key={i} className="ov-side">
            <p className="ov-side-label">
              {rows.length === 1
                ? 'What they said'
                : i
                  ? 'Compared with'
                  : 'One account'}
            </p>
            {accounts.length > 1 && (
              <select
                className="ordin-field"
                aria-label={i ? 'Second passage' : 'First passage'}
                value={accounts.indexOf(row)}
                onChange={e => select(accounts[Number(e.target.value)], i)}
              >
                {accounts.map((x, index) => (
                  <option
                    key={x.key}
                    value={index}
                    disabled={i === 1 && x === first}
                  >
                    {index + 1}. {shortFileName(x.citation.sourceName)} ·{' '}
                    {shortLocator(x.citation.locator)} ·{' '}
                    {x.citation.quote.slice(0, 52)}
                  </option>
                ))}
              </select>
            )}
            <blockquote>
              {emphasis
                ? row.citation.quote
                    .split(
                      new RegExp('(' + emphasis.source + ')', emphasis.flags)
                    )
                    .map((part, index) =>
                      index % 2 ? <strong key={index}>{part}</strong> : part
                    )
                : row.citation.quote}
            </blockquote>
            <div className="ov-account-caption">
              <span>{row.kind}</span>
              <span>{row.attribution}</span>
              {row.dates.map(d => (
                <span key={d}>{d}</span>
              ))}
            </div>
            {cite([row.citation])}
          </article>
        ))}
      </div>
      {second ? (
        <p className="ov-compare" aria-live="polite">
          {compareAccounts(first, second)}
        </p>
      ) : (
        <p className="ov-quiet">
          {query
            ? 'Clear the search to compare more of what they said.'
            : 'Ordin has linked one thing this person said so far. A second one will appear here to compare.'}
        </p>
      )}
      <div className="ov-outline">
        <h3>Questions for {person.name}</h3>
        <ol>
          {[...new Set(rows.map(r => accountQuestion(r)))].map(q => (
            <li key={q}>{q}</li>
          ))}
        </ol>
        {mixed ? (
          <p className="ov-quiet">
            The names match. Choose Review names to link the records before
            saving a joint outline.
          </p>
        ) : (
          update && (
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              onClick={save}
              disabled={saved === choiceKey}
            >
              {saved === choiceKey ? 'Saved to My work' : 'Save to My work'}
            </button>
          )
        )}
      </div>
    </section>
  );
}
