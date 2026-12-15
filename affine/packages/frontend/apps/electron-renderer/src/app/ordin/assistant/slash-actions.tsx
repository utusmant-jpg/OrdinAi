import './composer-controls.css';

import { EditIcon } from '@blocksuite/icons/rc';
import { type RefObject, useEffect, useId, useMemo, useState } from 'react';

import { quickActionPrompt } from './prompts';
import { starterLook } from './quick-actions';

export function SlashActions({
  value,
  actions,
  onApply,
  inputRef,
}: {
  value: string;
  actions: string[];
  onApply: (text: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const listId = useId();
  const [cursor, setCursor] = useState({ query: '', index: 0 });
  const [dismissed, dismiss] = useState<string>();
  const matches = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n')) return [];
    const query = value.slice(1).trim().toLocaleLowerCase();
    return actions.filter(name => name.toLocaleLowerCase().includes(query));
  }, [actions, value]);
  const index =
    cursor.query === value && cursor.index < matches.length ? cursor.index : 0;
  const visible = matches.length > 0 && dismissed !== value;
  useEffect(() => {
    if (dismissed !== undefined && dismissed !== value) dismiss(undefined);
  }, [dismissed, value]);
  useEffect(() => {
    const input = inputRef.current;
    if (!visible || !input) return;
    input.setAttribute('aria-controls', listId);
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-activedescendant', listId + '-' + index);
    document
      .getElementById(listId + '-' + index)
      ?.scrollIntoView({ block: 'nearest' });
    function handleKey(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey
      )
        return;
      if (!['ArrowDown', 'ArrowUp', 'Escape', 'Enter'].includes(event.key))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') dismiss(value);
      else if (event.key === 'Enter')
        onApply(quickActionPrompt(matches[index]));
      else
        setCursor({
          query: value,
          index:
            (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) %
            matches.length,
        });
    }
    input.addEventListener('keydown', handleKey, true);
    return () => {
      input.removeEventListener('keydown', handleKey, true);
      for (const name of [
        'aria-controls',
        'aria-activedescendant',
        'aria-autocomplete',
      ])
        input.removeAttribute(name);
    };
  }, [index, inputRef, listId, matches, onApply, value, visible]);
  if (!visible) return null;
  return (
    <div className="ordin-slash-menu">
      <p className="ordin-slash-title" aria-hidden="true">
        Saved questions
      </p>
      <div
        className="ordin-slash-actions"
        id={listId}
        role="listbox"
        aria-label="Quick actions"
      >
        {matches.map((label, i) => (
          <button
            key={label}
            type="button"
            role="option"
            aria-selected={i === index}
            aria-label={label}
            tabIndex={-1}
            id={listId + '-' + i}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              onApply(quickActionPrompt(label));
              inputRef.current?.focus();
            }}
          >
            <span className="ordin-slash-icon" aria-hidden="true">
              {starterLook[label]?.icon ?? <EditIcon />}
            </span>
            <span className="ordin-slash-label" aria-hidden="true">
              {label}
            </span>
            {starterLook[label] && (
              <span className="ordin-slash-hint" aria-hidden="true">
                {starterLook[label].hint}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="ordin-slash-footer" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> to choose
        </span>
        <span>
          <kbd>Enter</kbd> to use it
        </span>
        <span>
          <kbd>Esc</kbd> to close
        </span>
      </div>
    </div>
  );
}
