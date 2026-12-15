import { CloseIcon } from '@blocksuite/icons/rc';
import { type KeyboardEvent, useState } from 'react';

import {
  courtLabel,
  MAX_COURTS,
  resolveCourt,
  suggestCourts,
} from './research-courts';

/**
 * The courts a public search covers, as removable chips. Counsel types a
 * court the way they would say it ("6th cir", "ohio suprme court"); Ordin
 * reads the name, fixes small spelling mistakes, and adds the court.
 */
export function CourtPicker({
  courts,
  basis,
  onChange,
}: {
  courts: string[];
  /** Where the starting courts came from, e.g. "the matter (Ohio)". */
  basis?: string;
  onChange: (courts: string[]) => void;
}) {
  const [typed, setTyped] = useState('');
  const [unknown, setUnknown] = useState('');
  const suggestions = suggestCourts(typed, courts);
  const add = (id: string) => {
    if (!courts.includes(id) && courts.length < MAX_COURTS)
      onChange([...courts, id]);
    setTyped('');
    setUnknown('');
  };
  const commit = () => {
    const text = typed.trim();
    if (!text) return;
    const id = resolveCourt(text);
    if (id) add(id);
    else setUnknown(text);
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Backspace' && !typed && courts.length)
      onChange(courts.slice(0, -1));
  };
  return (
    <div className="ordin-court-picker">
      <span className="ordin-court-picker-label" id="ordin-court-label">
        Courts to search
        {basis && <small> · from {basis}</small>}
      </span>
      <div
        className="ordin-court-picker-box"
        role="group"
        aria-labelledby="ordin-court-label"
      >
        {courts.map(id => (
          <span key={id} className="ordin-court-chip">
            {courtLabel(id)}
            <button
              type="button"
              aria-label={'Remove ' + courtLabel(id)}
              onClick={() => onChange(courts.filter(item => item !== id))}
            >
              <CloseIcon aria-hidden="true" />
            </button>
          </span>
        ))}
        {courts.length < MAX_COURTS && (
          <input
            className="ordin-court-picker-input"
            aria-label="Add a court"
            placeholder={
              courts.length ? 'Add a court' : 'Type a court or state'
            }
            value={typed}
            onChange={event => {
              setTyped(event.target.value);
              setUnknown('');
            }}
            onKeyDown={keyDown}
            onBlur={commit}
          />
        )}
      </div>
      {suggestions.length > 0 && (
        <div className="ordin-court-suggestions" role="list">
          {suggestions.map(id => (
            <button
              key={id}
              type="button"
              role="listitem"
              className="o-btn"
              data-variant="ghost"
              onMouseDown={event => event.preventDefault()}
              onClick={() => add(id)}
            >
              {courtLabel(id)}
            </button>
          ))}
        </div>
      )}
      {unknown && (
        <p className="ordin-court-picker-error" role="alert">
          No court Ordin can search matches “{unknown}”. Try a state, a circuit
          such as “6th Cir.”, or “Supreme Court”.
        </p>
      )}
    </div>
  );
}
