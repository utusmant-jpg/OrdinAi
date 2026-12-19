import '../theme/kit.css';

import {
  ArrowRightSmallIcon,
  DoneIcon,
  FileIcon,
  ImageIcon,
  InformationIcon,
  MicrophoneIcon,
  PageIcon,
  PlayIcon,
  TableIcon,
  WarningIcon,
} from '@blocksuite/icons/rc';
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
} from 'react';

import { fileKind } from '../file-kind';

/**
 * Ordin's shared building blocks. Each is large, labelled in plain words and
 * has one obvious state, for people who rarely use a computer.
 */

export type Tone = 'success' | 'warning' | 'danger' | 'info';

export type SegOption<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  count?: number;
};

/** A row of large tabs. Arrow keys, Home and End move between them. */
export function SegTabs<T extends string>({
  label,
  options,
  value,
  onChange,
  size,
  stretch,
  idPrefix,
  className,
}: {
  label: string;
  options: readonly SegOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm';
  stretch?: boolean;
  /** Tabs get `${idPrefix}-tab-${value}` and control `${idPrefix}-panel`. */
  idPrefix?: string;
  className?: string;
}) {
  const fallback = useId();
  const prefix = idPrefix ?? fallback;
  const list = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = options.findIndex(option => option.value === value);
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % options.length
        : event.key === 'ArrowLeft'
          ? (index + options.length - 1) % options.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    onChange(options[next].value);
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[
      next
    ]?.focus();
  };
  return (
    <div
      ref={list}
      className={'ok-seg' + (className ? ' ' + className : '')}
      role="tablist"
      aria-label={label}
      data-size={size}
      data-stretch={stretch || undefined}
      onKeyDown={onKey}
    >
      {options.map(option => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            id={prefix + '-tab-' + option.value}
            aria-controls={prefix + '-panel'}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            {option.label}
            {option.count !== undefined && option.count > 0 && (
              <span className="ok-seg-count">{option.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** A status that always pairs an icon with a word. */
export function Status({
  tone,
  busy,
  children,
  title,
}: {
  tone?: Tone;
  /** Shows a small spinner instead of the tone's icon. */
  busy?: boolean;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className="ok-status" data-tone={tone} title={title}>
      {busy ? (
        <span className="o-spinner" aria-hidden="true" />
      ) : tone === 'success' ? (
        <DoneIcon aria-hidden="true" />
      ) : tone === 'warning' || tone === 'danger' ? (
        <WarningIcon aria-hidden="true" />
      ) : tone === 'info' ? (
        <InformationIcon aria-hidden="true" />
      ) : null}
      {children}
    </span>
  );
}

export function Meter({
  value,
  max,
  label,
  tone,
}: {
  value: number;
  max: number;
  label: string;
  tone?: 'success';
}) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <span
      className="ok-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      data-tone={tone}
      data-empty={share === 0 || undefined}
    >
      <i style={{ width: share * 100 + '%' }} />
    </span>
  );
}

/** A large card that goes somewhere. */
export function Tile({
  icon,
  title,
  detail,
  foot,
  go,
  tone,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  /** A line under the card's text, such as a progress bar. */
  foot?: ReactNode;
  /** The words beside the arrow, such as "Open". */
  go?: string;
  tone?: 'brand' | 'slate';
  onClick: () => void;
}) {
  return (
    <button type="button" className="ok-tile" data-tone={tone} onClick={onClick}>
      <span className="ok-tile-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ok-tile-title">{title}</span>
      {detail && <span className="ok-tile-detail">{detail}</span>}
      {(foot || go) && (
        <span className="ok-tile-foot">
          {foot}
          {go && (
            <span className="ok-tile-go">
              {go}
              <ArrowRightSmallIcon aria-hidden="true" />
            </span>
          )}
        </span>
      )}
    </button>
  );
}

export type PlainKind = 'document' | 'recording' | 'image' | 'other';

/** The four kinds of file a lawyer thinks in. */
export function plainKind(name: string): PlainKind {
  const kind = fileKind(name);
  if (kind === 'PDF' || kind === 'Document') return 'document';
  if (kind === 'Video' || kind === 'Audio') return 'recording';
  if (kind === 'Image') return 'image';
  return 'other';
}

/** What to call one file, in everyday words. */
export function plainKindLabel(name: string) {
  const kind = fileKind(name);
  if (kind === 'PDF') return 'PDF';
  if (kind === 'Document') {
    const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
    if (['csv', 'xls', 'xlsx'].includes(extension)) return 'Spreadsheet';
    return 'Document';
  }
  if (kind === 'Video') return 'Video';
  if (kind === 'Audio') return 'Audio recording';
  if (kind === 'Image') return 'Photo';
  return 'File';
}

/** A square icon that tells documents, recordings and photos apart. */
export function FileKindIcon({ name }: { name: string }) {
  const kind = fileKind(name);
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  return (
    <span className="ok-row-icon" data-kind={plainKind(name)} aria-hidden="true">
      {kind === 'Video' ? (
        <PlayIcon />
      ) : kind === 'Audio' ? (
        <MicrophoneIcon />
      ) : kind === 'Image' ? (
        <ImageIcon />
      ) : ['csv', 'xls', 'xlsx'].includes(extension) ? (
        <TableIcon />
      ) : kind === 'PDF' || kind === 'Document' ? (
        <PageIcon />
      ) : (
        <FileIcon />
      )}
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="ok-empty">
      <span className="ok-empty-icon" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
