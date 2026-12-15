import './model-choice.css';

import { Popover } from '@affine/component/ui/popover';
import {
  type ModelSelection,
  type ModelSettings,
  PROVIDER_IDS,
  providerName,
} from '@affine/electron/ordin-models';
import { SearchIcon } from '@blocksuite/icons/rc';
import { type ReactNode, useRef, useState } from 'react';

import { menuModels, recommendedModel, shortModelName } from '../model-menu';

export type ModelOption = {
  value: string;
  model: string;
  group: string;
  recommended?: boolean;
};

export function modelKey(item?: ModelSelection | null) {
  return item ? item.provider + ':' + item.model : '';
}

// Use the complete discovered catalog, including dated snapshots and routed
// IDs. A pin identifies both the model and the account that processes it.
export function textOptions(settings: ModelSettings) {
  return PROVIDER_IDS.flatMap(provider => {
    const account = settings.providers[provider];
    if (!account?.connected || !account.models.length) return [];
    const recommended = recommendedModel(provider, account);
    return menuModels(provider, account.models, account.models).map(model => ({
      value: modelKey({ provider, model }),
      model,
      group: providerName(provider),
      recommended: model === recommended,
      selection: { provider, model },
    }));
  });
}

type List = 'pins' | 'recent';
const storageKey = (list: List) => 'ordin.models.' + list + '.v1';
function read(list: List): string[] {
  try {
    const ids: unknown = JSON.parse(
      localStorage.getItem(storageKey(list)) ?? '[]'
    );
    if (Array.isArray(ids)) return ids.filter(id => typeof id === 'string');
  } catch {
    /* Preferences are optional on a locked-down device. */
  }
  return [];
}
function remember(list: List, id: string, remove = false) {
  const next = read(list).filter(item => item !== id);
  if (!remove) next.unshift(id);
  if (list === 'recent') next.splice(12);
  try {
    localStorage.setItem(storageKey(list), JSON.stringify(next));
  } catch {
    /* session only */
  }
  return next;
}

type Props = {
  label: string;
  title: string;
  value: string;
  options: ModelOption[];
  fallback?: { label: string; detail?: string };
  disabled?: boolean;
  onChange: (id: string) => void;
  onConnections?: () => void;
  trigger?: ReactNode;
  scope?: string;
};

export function ModelChoice(props: Props) {
  const [open, setOpen] = useState(false);
  const { value, options, label, disabled, trigger, fallback, title } = props;
  const selected = options.find(item => item.value === value);
  const missing = value && !selected;
  const name = selected
    ? shortModelName(selected.model)
    : missing
      ? 'Model unavailable'
      : (fallback?.label ?? 'Choose a model');
  const detail = selected?.group ?? (missing ? value : fallback?.detail);
  return (
    <Popover
      open={open && !disabled}
      onOpenChange={setOpen}
      contentOptions={{
        align: 'end',
        side: trigger ? 'top' : 'bottom',
        collisionPadding: 12,
        className: 'ordin-picker',
        'aria-label': title,
        style: { zIndex: 1002 },
        onEscapeKeyDown: e => e.stopPropagation(),
      }}
      content={
        open ? <ModelList {...props} close={() => setOpen(false)} /> : null
      }
    >
      {trigger ?? (
        <button
          type="button"
          className="ordin-model-choice"
          aria-label={label}
          title={
            selected ? selected.group + ' · ' + selected.model : detail || name
          }
          disabled={disabled}
        >
          <span>
            {name}
            {detail && <small>{detail}</small>}
          </span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="m5 6 3-3 3 3m-6 4 3 3 3-3" />
          </svg>
        </button>
      )}
    </Popover>
  );
}

function ModelList({
  title,
  options,
  value,
  onChange,
  onConnections,
  close,
  fallback,
  scope,
}: Props & { close: () => void }) {
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [pins, setPins] = useState(() => read('pins'));
  const [recent] = useState(() => read('recent'));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(options.map(item => [item.value, item]));
  const taken = new Set<string>();
  const groups: { label: string; items: ModelOption[] }[] = [];
  function group(label: string, ids: string[], limit = Infinity) {
    const items: ModelOption[] = [];
    for (const id of ids) {
      if (items.length >= limit) break;
      const item = byId.get(id);
      if (item && !taken.has(id)) {
        items.push(item);
        taken.add(id);
      }
    }
    if (items.length) groups.push({ label, items });
  }
  if (words.length) {
    const matches = options.filter(item => {
      const text = [
        item.group,
        item.value,
        shortModelName(item.model),
        item.recommended ? 'recommended' : '',
      ]
        .join(' ')
        .toLowerCase();
      return words.every(word => text.includes(word));
    });
    // Exact IDs precede variants. When several routes serve the same ID
    // prefer the current route for keyboard selection.
    const exact = query.trim().toLowerCase();
    const priority = (item: ModelOption) =>
      item.value.toLowerCase() === exact
        ? 0
        : item.model.toLowerCase() === exact
          ? item.value === value
            ? 1
            : 2
          : 3;
    matches.sort((left, right) => priority(left) - priority(right));
    group(
      'Results',
      matches.map(item => item.value)
    );
  } else {
    group('Selected', [value]);
    group('Pinned', pins);
    group('Recent', recent, 2);
    if (taken.size < 4)
      group(
        'Suggested',
        options.filter(item => item.recommended).map(item => item.value),
        4 - taken.size
      );
    if (all || options.length - taken.size <= 2)
      group('Other models', [...byId.keys()]);
  }
  function choose(id: string) {
    if (id) remember('recent', id);
    close();
    if (id !== value) onChange(id);
  }
  return (
    <div
      className="ordin-picker-inner"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        const buttons = Array.from(
          list.current?.querySelectorAll<HTMLButtonElement>(
            'button[data-choice]'
          ) ?? []
        );
        if (event.key === 'Enter' && event.target === input.current) {
          event.preventDefault();
          if (words.length) buttons[0]?.click();
          else buttons[0]?.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const index = buttons.findIndex(button => button === event.target);
          const next =
            event.key === 'ArrowDown'
              ? index + 1
              : index < 0
                ? buttons.length - 1
                : index - 1;
          (buttons[next] ?? input.current)?.focus();
        }
      }}
    >
      <div className="ordin-picker-head">
        <strong>{title}</strong>
        <button type="button" aria-label="Close model list" onClick={close}>
          ×
        </button>
      </div>
      <label className="ordin-picker-search">
        <SearchIcon width={16} height={16} aria-hidden="true" />
        <input
          ref={input}
          type="search"
          autoFocus
          aria-label="Search models"
          placeholder="Search by name"
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            if (list.current) list.current.scrollTop = 0;
          }}
        />
      </label>
      <div ref={list} className="ordin-picker-list">
        {!words.length && fallback && (
          <button
            type="button"
            data-choice=""
            aria-pressed={!value}
            onClick={() => choose('')}
          >
            <span>
              {fallback.label}
              <small>{fallback.detail}</small>
            </span>
            {!value && <span aria-hidden="true">✓</span>}
          </button>
        )}
        {groups.map(group => (
          <section key={group.label} aria-label={group.label}>
            <div className="ordin-picker-label">{group.label}</div>
            {group.items.map(item => {
              const pinned = pins.includes(item.value);
              const name = shortModelName(item.model);
              const full = item.group + ' · ' + item.model;
              return (
                <div key={item.value} className="ordin-picker-item">
                  <button
                    type="button"
                    data-choice=""
                    aria-label={full}
                    title={full}
                    aria-pressed={value === item.value}
                    onClick={() => choose(item.value)}
                  >
                    <span>
                      {name}
                      <small>{item.group}</small>
                      {(all || words.length > 0) && (
                        <small className="ordin-picker-id">{item.model}</small>
                      )}
                    </span>
                    {value === item.value && <span aria-hidden="true">✓</span>}
                  </button>
                  <button
                    type="button"
                    aria-label={(pinned ? 'Unpin ' : 'Pin ') + full}
                    title={pinned ? 'Unpin' : 'Pin model'}
                    onClick={() => {
                      setPins(remember('pins', item.value, pinned));
                      input.current?.focus();
                    }}
                  >
                    <svg
                      aria-hidden="true"
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill={pinned ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinejoin="round"
                    >
                      <path d="m12 2 3 6.4 7 1-5 5 .95 7L12 18l-6 3.4 1-7-5-5 7-1Z" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </section>
        ))}
        {!groups.length && (
          <p role="status">
            {words.length
              ? 'No match. Try a different name, or open Manage on your AI account and refresh the models.'
              : 'Your AI account has no model for this.'}
          </p>
        )}
        {!words.length && taken.size < options.length && (
          <button
            type="button"
            data-choice=""
            onClick={() => {
              setAll(true);
              input.current?.focus();
            }}
          >
            Show all {options.length} models ↓
          </button>
        )}
      </div>
      <div className="ordin-picker-foot">
        <span>{scope ?? 'Changes your default'}</span>
        {onConnections && (
          <button
            type="button"
            onClick={() => {
              close();
              onConnections();
            }}
          >
            Manage AI accounts
          </button>
        )}
      </div>
    </div>
  );
}
