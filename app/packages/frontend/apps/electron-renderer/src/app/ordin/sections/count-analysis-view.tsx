import { useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';
import {
  chargeSuggestions,
  competingAccounts,
  countAnalysis,
  countAvailable,
  lawReview,
  statutorySources,
} from './count-analysis';
import type { CountSource, DefenseFinding } from './defense-record';
import { SourceChip } from './review-suite-ui';

export function CountPicker({
  files,
  select,
  selected,
}: {
  files: LibraryFile[];
  select: (source?: CountSource) => void;
  selected?: CountSource;
}) {
  const [suggestions, setSuggestions] = useState<CountSource[]>([]);
  const [message, setMessage] = useState('');
  const [choice, setChoice] = useState('');
  const sequence = useRef(0);
  const read = async (id: string) => {
    const token = ++sequence.current;
    setChoice('');
    setSuggestions([]);
    select();
    setMessage('');
    const file = files.find(f => f.id === id);
    if (!file?.projectId) return;
    setMessage('Reading count headings…');
    try {
      const result = await window.ordinDiscovery?.read(file.projectId, id);
      if (sequence.current !== token) return;
      if (
        result?.ok &&
        result.value.projectId === file.projectId &&
        result.value.id === id
      ) {
        const counts = chargeSuggestions(file, result.value.passages);
        setSuggestions(counts);
        setMessage(
          counts.length
            ? 'Check the count and alleged date against the original.'
            : 'No count headings found. Enter the charge above.'
        );
        return;
      }
    } catch {
      if (sequence.current !== token) return;
    }
    setMessage(
      'The charging document could not be read. Enter the charge above.'
    );
  };
  return (
    <details className="wide">
      <summary>Link a charging document</summary>
      <label>
        Charging document
        <select
          defaultValue=""
          onChange={e => void read(e.currentTarget.value)}
        >
          <option value="">Choose a file</option>
          {files.map(f => (
            <option value={f.id} key={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      {message && <p role="status">{message}</p>}
      {!!suggestions.length && (
        <label>
          Count heading
          <select
            value={choice}
            onChange={e => {
              const key = e.currentTarget.value;
              setChoice(key);
              select(key === '' ? undefined : suggestions[Number(key)]);
            }}
          >
            <option value="">Choose a count</option>
            {suggestions.map((s, i) => (
              <option value={i} key={i}>
                {s.count} · {s.locator} · {s.allegedDate || 'Date unspecified'}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected && (
        <label>
          Alleged date as charged
          <input
            value={selected.allegedDate}
            maxLength={120}
            onChange={e => select({ ...selected, allegedDate: e.target.value })}
          />
        </label>
      )}
    </details>
  );
}

export function ReviewLaw({ row }: { row: DefenseFinding }) {
  const candidates = statutorySources(row);
  const saved = lawReview(row);
  const [authority, setAuthority] = useState(saved?.authorityId ?? '');
  if (!row.countSource?.allegedDate.trim()) return null;
  if (!candidates.length)
    return (
      <p className="wide">
        To check the element, attach the statutory text with its subsection and
        weight.
      </p>
    );
  return (
    <details className="wide">
      <summary>Check the element for {row.countSource.allegedDate}</summary>
      <label>
        Applicable statutory text
        <select
          name="authorityId"
          value={authority}
          onChange={e => setAuthority(e.target.value)}
        >
          <option value="">Leave law open</option>
          {candidates.map(a => (
            <option key={a.id} value={a.id}>
              {a.citation} · {a.pinpoint}
            </option>
          ))}
        </select>
      </label>
      {authority && (
        <div key={authority}>
          <blockquote>
            {candidates.find(a => a.id === authority)?.passage}
          </blockquote>
          <label>
            Statute version in force
            <input
              name="edition"
              required
              pattern=".*\S.*"
              maxLength={250}
              defaultValue={
                authority === saved?.authorityId
                  ? saved.edition
                  : candidates.find(a => a.id === authority)?.edition
              }
            />
          </label>
          <label>
            Jury instruction and edition
            <input
              name="instruction"
              required
              pattern=".*\S.*"
              maxLength={300}
              defaultValue={
                authority === saved?.authorityId ? saved.instruction : ''
              }
            />
          </label>
          <label className="ordin-defense-check">
            <input type="checkbox" name="lawChecked" required />I checked this
            element against the law and instructions for this count and date.
          </label>
        </div>
      )}
    </details>
  );
}

export function CountAnalysisView({
  rows,
  files,
  open,
  active,
}: {
  rows: DefenseFinding[];
  files: LibraryFile[];
  open: (file: LibraryFile, locator?: string) => void;
  /** The comparison is only worked out while its view is on screen. */
  active: boolean;
}) {
  if (!rows.some(r => !r.privateNote))
    return (
      <div className="ordin-rs-empty">
        <strong>Nothing to compare yet</strong>
        <p>
          Add findings that say which charge they are about. They will be
          grouped here by charge, with what supports it on one side and what
          undercuts it on the other.
        </p>
      </div>
    );
  const source = (id: string | undefined, locator?: string) => {
    const file = files.find(f => f.id === id);
    return (
      file && (
        <SourceChip
          name={file.name}
          locator={locator ?? ''}
          onOpen={() => open(file, locator)}
        />
      )
    );
  };
  const findings = (items: DefenseFinding[]) => (
    <ul>
      {items.map(r => (
        <li key={r.id}>
          {r.correction || r.observation} {source(r.fileId, r.locator)}
          {r.secondFileId && (
            <p>
              {r.secondObservation} {source(r.secondFileId, r.secondLocator)}
            </p>
          )}
          {r.nextStep && <p>Follow up · {r.nextStep}</p>}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="ordin-counts">
      {active && (
        <>
          <p className="ordin-rs-note">
            This uses every finding that is not private, whatever filter is on
            in Findings. These are possible arguments built from your notes.
            They do not show what the prosecution has argued.
          </p>
          {countAnalysis(rows, files).map((issue, i) => {
            const {
              charge,
              element,
              source: count,
              support,
              contrary,
              unresolved,
              gaps,
            } = issue;
            const hypotheses = competingAccounts(issue);
            const laws = [...support, ...contrary, ...unresolved].flatMap(
              r => lawReview(r) ?? []
            );
            return (
              <section key={i}>
                <h4>
                  {charge} · {element}
                </h4>
                {count && countAvailable(count, files) ? (
                  <p>
                    {count.count} · {count.allegedDate || 'Date unspecified'}{' '}
                    {source(count.fileId, count.locator)}
                  </p>
                ) : (
                  <p>No charging document is linked, or it was replaced.</p>
                )}
                {laws.length ? (
                  laws.map((l, j) => (
                    <p key={j}>
                      Counsel checked · {l.authority.citation} ·{' '}
                      {l.authority.pinpoint} · {l.edition} · {l.instruction}
                    </p>
                  ))
                ) : (
                  <p className="ordin-rs-note">
                    The law and jury instructions for this element have not been
                    checked yet.
                  </p>
                )}
                <strong>What supports the charge</strong>
                {support.length ? (
                  <>
                    <p>If credited, these accounts support {element}.</p>
                    {findings(support)}
                  </>
                ) : (
                  <p>No confirmed finding supports this element yet.</p>
                )}
                <strong>What undercuts it</strong>
                {contrary.length ? (
                  <>
                    <p>
                      If credited, these accounts call {element} into question.
                    </p>
                    {findings(contrary)}
                  </>
                ) : (
                  <p>No confirmed finding undercuts this element yet.</p>
                )}
                {!!hypotheses.length && (
                  <details>
                    <summary>Test competing accounts</summary>
                    <p>
                      Assume both accounts concern the same event. First check
                      that the sources are independent and the times and places
                      match.
                    </p>
                    {hypotheses.map((hypothesis, index) => (
                      <div key={index}>
                        <strong>
                          {index === 0
                            ? 'If the supporting account is accurate'
                            : 'If the contrary account is accurate'}
                        </strong>
                        <p>
                          Look for independent evidence consistent with “
                          {hypothesis.account.join('” and “')}”.
                        </p>
                        <p>
                          Test against “{hypothesis.counter.join('” and “')}”.
                        </p>
                        {hypothesis.next && <p>{hypothesis.next}</p>}
                      </div>
                    ))}
                    <p>{hypotheses[0].check}</p>
                  </details>
                )}
                {!!unresolved.length && (
                  <>
                    <strong>Not decided or disputed</strong>
                    {findings(unresolved)}
                  </>
                )}
                {!!gaps && (
                  <p>
                    Left out because the file is missing, replaced or incomplete
                    · {gaps}
                  </p>
                )}
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
