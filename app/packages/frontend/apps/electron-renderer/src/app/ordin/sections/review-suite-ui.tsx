import './review-suite.css';

import { recordingKind } from '@affine/electron/ordin-recordings';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

import { plainLocator } from './source-label';

/*
 * Presentational pieces shared by the defense review worksheet, witness
 * casebook, hearing binder, client and team page and tabular review grid.
 * Nothing here reads or writes workspace state. Icons are decorative
 * (aria-hidden) so the accessible names of the controls around them are
 * unchanged.
 */

type IconProps = { className?: string };
function Svg({ children, className }: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}
export const RsIcon = {
  ShieldCheck: (p: IconProps) => (
    <Svg {...p}>
      <path d="M8 1.75 2.75 3.6v4.1c0 3.1 2.2 5.4 5.25 6.55 3.05-1.15 5.25-3.45 5.25-6.55V3.6L8 1.75Z" />
      <path d="m5.6 8.1 1.6 1.6 3.2-3.3" />
    </Svg>
  ),
  Clock: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.6V8l2.3 1.5" />
    </Svg>
  ),
  Alert: (p: IconProps) => (
    <Svg {...p}>
      <path d="M7.1 2.4a1 1 0 0 1 1.8 0l5.4 9.9a1 1 0 0 1-.9 1.45H2.6a1 1 0 0 1-.9-1.45l5.4-9.9Z" />
      <path d="M8 6.2v3" />
      <path d="M8 11.3h.01" strokeWidth="2" />
    </Svg>
  ),
  Lock: (p: IconProps) => (
    <Svg {...p}>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.25 7V5.1a2.75 2.75 0 0 1 5.5 0V7" />
    </Svg>
  ),
  LinkOff: (p: IconProps) => (
    <Svg {...p}>
      <path d="M6.6 4.4 7.7 3.3a3 3 0 0 1 4.25 4.25l-1.1 1.1" />
      <path d="M9.4 11.6 8.3 12.7a3 3 0 0 1-4.25-4.25l1.1-1.1" />
      <path d="m2.5 2.5 11 11" />
    </Svg>
  ),
  Dashed: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="8" cy="8" r="6" strokeDasharray="2.4 2.2" />
    </Svg>
  ),
  Calendar: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.75" />
      <path d="M2.25 6.5h11.5M5.5 1.75v2.5M10.5 1.75v2.5" />
    </Svg>
  ),
  File: (p: IconProps) => (
    <Svg {...p}>
      <path d="M9.25 1.75H4.5A1.25 1.25 0 0 0 3.25 3v10a1.25 1.25 0 0 0 1.25 1.25h7A1.25 1.25 0 0 0 12.75 13V5.25l-3.5-3.5Z" />
      <path d="M9.25 1.75v3.5h3.5" />
    </Svg>
  ),
  Video: (p: IconProps) => (
    <Svg {...p}>
      <rect x="1.75" y="3.75" width="9" height="8.5" rx="1.5" />
      <path d="m10.75 7 3.5-2v6l-3.5-2" />
    </Svg>
  ),
  Audio: (p: IconProps) => (
    <Svg {...p}>
      <path d="M2.5 6.5v3M5 4.5v7M7.5 2.5v11M10 5v6M12.5 6.75v2.5" />
    </Svg>
  ),
  Image: (p: IconProps) => (
    <Svg {...p}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
      <circle cx="5.75" cy="6.25" r="1.1" />
      <path d="m2.5 12 3.6-3.4 2.6 2.3 2.2-2 2.6 2.5" />
    </Svg>
  ),
  Screen: (p: IconProps) => (
    <Svg {...p}>
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.25" />
      <path d="M5.5 13.75h5M8 11v2.75" />
    </Svg>
  ),
  Play: (p: IconProps) => (
    <Svg {...p}>
      <path d="M5 3.3v9.4a.5.5 0 0 0 .76.43l7.4-4.7a.5.5 0 0 0 0-.86l-7.4-4.7A.5.5 0 0 0 5 3.3Z" />
    </Svg>
  ),
  Check: (p: IconProps) => (
    <Svg {...p}>
      <path d="m3.5 8.4 2.9 2.9 6-6.3" />
    </Svg>
  ),
  Compare: (p: IconProps) => (
    <Svg {...p}>
      <rect x="1.75" y="2.25" width="5.25" height="11.5" rx="1.25" />
      <rect x="9" y="2.25" width="5.25" height="11.5" rx="1.25" />
    </Svg>
  ),
  Quote: (p: IconProps) => (
    <Svg {...p}>
      <path d="M3 9.5c0-2.6 1.1-4.3 3.2-5M9 9.5c0-2.6 1.1-4.3 3.2-5" />
      <circle cx="4.6" cy="10.4" r="1.6" />
      <circle cx="10.6" cy="10.4" r="1.6" />
    </Svg>
  ),
  Scale: (p: IconProps) => (
    <Svg {...p}>
      <path d="M8 2v12M4.5 14h7M3 4.5h10" />
      <path d="m3 4.5-1.75 4.25a1.9 1.9 0 0 0 3.5 0L3 4.5ZM13 4.5l-1.75 4.25a1.9 1.9 0 0 0 3.5 0L13 4.5Z" />
    </Svg>
  ),
  Grid: (p: IconProps) => (
    <Svg {...p}>
      <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" />
      <path d="M1.75 6h12.5M6 6v7.75M1.75 9.9h12.5" />
    </Svg>
  ),
  Sparkle: (p: IconProps) => (
    <Svg {...p}>
      <path d="M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3" />
    </Svg>
  ),
  Search: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </Svg>
  ),
  User: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="8" cy="5.25" r="2.75" />
      <path d="M2.75 14c.6-2.6 2.7-4.25 5.25-4.25S12.65 11.4 13.25 14" />
    </Svg>
  ),
  Doc: (p: IconProps) => (
    <Svg {...p}>
      <path d="M9.25 1.75H4.5A1.25 1.25 0 0 0 3.25 3v10a1.25 1.25 0 0 0 1.25 1.25h7A1.25 1.25 0 0 0 12.75 13V5.25l-3.5-3.5Z" />
      <path d="M5.75 8.25h4.5M5.75 10.75h3" />
    </Svg>
  ),
};

/**
 * An (i) that reveals a caveat on hover or keyboard focus. The text stays in
 * the document, so screen readers and search reach it, but it no longer sits
 * on the page as a paragraph of grey prose.
 */
export function InfoTip({
  label = 'Details',
  children,
  align = 'start',
}: {
  label?: string;
  children: ReactNode;
  align?: 'start' | 'end';
}) {
  return (
    <span className="ordin-rs-info" data-align={align}>
      <button type="button" className="ordin-rs-info-btn" aria-label={label}>
        <Svg>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 7.25v3.5" />
          <path d="M8 5.1h.01" strokeWidth="2" />
        </Svg>
      </button>
      <span className="ordin-rs-info-tip" role="note">
        {children}
      </span>
    </span>
  );
}

/**
 * A button at the app's standard size (40 px) with a word on it. `primary`
 * is the one main action of a view; `plain` is a quiet text button.
 */
export function Btn({
  variant,
  prefix,
  className,
  children,
  type = 'button',
  ...rest
}: {
  variant?: 'primary' | 'secondary' | 'plain';
  prefix?: ReactNode;
} & Omit<ComponentPropsWithoutRef<'button'>, 'prefix'>) {
  return (
    <button
      {...rest}
      type={type}
      className={'o-btn' + (className ? ' ' + className : '')}
      data-variant={
        variant === 'primary'
          ? 'primary'
          : variant === 'plain'
            ? 'ghost'
            : undefined
      }
    >
      {prefix}
      {children}
    </button>
  );
}

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'accent';

/** A status pill that always pairs tone, icon and text. */
export function StatusPill({
  tone,
  icon,
  children,
  className,
}: {
  tone?: Tone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={'o-pill ordin-rs-pill' + (className ? ' ' + className : '')}
      data-tone={tone}
      data-icon={icon ? '' : undefined}
    >
      {icon}
      {children}
    </span>
  );
}

export function fileKind(name: string) {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const recording = recordingKind(name);
  if (recording) return recording;
  if (
    ['jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'webp', 'heic'].includes(ext)
  )
    return 'image';
  return 'doc';
}
export function FileGlyph({ name }: { name: string }) {
  const kind = fileKind(name);
  const Icon =
    kind === 'video'
      ? RsIcon.Video
      : kind === 'audio'
        ? RsIcon.Audio
        : kind === 'image'
          ? RsIcon.Image
          : RsIcon.File;
  return <Icon className="ordin-rs-glyph" />;
}

/**
 * Where to look, as a lawyer would say it: "Page 2" for a document, "0:31"
 * for a moment in a recording. The stored locator also notes how the text was
 * read and which audio track; that stays in the chip's tooltip.
 */
export function shortLocator(locator = '') {
  const plain = plainLocator(locator);
  const time = plain.match(
    /^(?:audio|video|frame at|clip)?\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.\d+)?/i
  );
  if (time) {
    const [, hours, minutes, seconds] = time;
    return Number(hours)
      ? Number(hours) + ':' + minutes.padStart(2, '0') + ':' + seconds
      : Number(minutes) + ':' + seconds;
  }
  return plain.replace(/\s*·\s*recording index.*$/i, '');
}

/** A file name without its extension, shortened to fit a chip. */
export function shortFileName(name: string, max = 34) {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  return base.length > max ? base.slice(0, max - 2).trimEnd() + '…' : base;
}

/**
 * The one citation chip used across Review: a file icon, the file's name and
 * where to look ("Page 2", "0:31"). The whole chip opens that exact place in
 * the viewer on the right. Without `onOpen` it is shown as text only, with
 * `problem` saying why it cannot be opened.
 */
export function CiteChip({
  name,
  locator,
  onOpen,
  label,
  title,
  problem,
  text,
}: {
  name: string;
  locator?: string;
  onOpen?: (trigger: HTMLButtonElement) => void;
  /** The accessible name; defaults to the visible words. */
  label?: string;
  title?: string;
  /** Why the file cannot be opened, in a word or two. */
  problem?: string;
  /** Visible words in place of the file name, such as "Open prior statement". */
  text?: string;
}) {
  const where = shortLocator(locator);
  const body = (
    <>
      <FileGlyph name={name} />
      <span className="ordin-cite-name">{text ?? shortFileName(name)}</span>
      {text && <span className="ordin-cite-file">{shortFileName(name)}</span>}
      {where && (
        <span className="ordin-cite-loc" data-tnum>
          {where}
        </span>
      )}
      {problem && <span className="ordin-cite-problem">{problem}</span>}
    </>
  );
  if (!onOpen)
    return (
      <span
        className="ordin-cite"
        data-kind={fileKind(name)}
        data-static=""
        data-problem={problem ? '' : undefined}
        title={title}
      >
        {body}
      </span>
    );
  return (
    <button
      type="button"
      className="ordin-cite"
      data-kind={fileKind(name)}
      title={
        title ??
        'Open ' +
          name +
          (where ? ', ' + where.toLowerCase() : '') +
          ' beside this page'
      }
      aria-label={label}
      onClick={event => onOpen(event.currentTarget)}
    >
      {body}
    </button>
  );
}

/**
 * Source chip: the whole chip opens the exact original. Its accessible name
 * stays the bare file name (or `label`); the place is shown beside it.
 */
export function SourceChip({
  name,
  locator,
  onOpen,
  label,
}: {
  name: string;
  locator?: string;
  onOpen: () => void;
  label?: string;
}) {
  return (
    <CiteChip
      name={name}
      locator={locator}
      onOpen={onOpen}
      label={label ?? name}
      text={label}
    />
  );
}

/** A source that can no longer be opened, with its reason in words. */
export function SourceBlocked({ children }: { children: ReactNode }) {
  return (
    <span className="ordin-cite" data-static="" data-problem="">
      <RsIcon.LinkOff className="ordin-rs-glyph" />
      <span className="ordin-cite-problem">{children}</span>
    </span>
  );
}

export function SectionHead({
  icon,
  title,
  count,
  description,
  action,
  level = 2,
  id,
}: {
  icon?: ReactNode;
  title: string;
  count?: number;
  description?: ReactNode;
  action?: ReactNode;
  level?: 2 | 3;
  id?: string;
}) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <header className="ordin-rs-head">
      <div className="ordin-rs-head-text">
        <Heading id={id}>
          {icon && <span className="ordin-rs-head-icon">{icon}</span>}
          {title}
          {count !== undefined && (
            <span className="ordin-rs-count" data-tnum aria-hidden="true">
              {count}
            </span>
          )}
        </Heading>
        {description}
      </div>
      {action && <div className="ordin-rs-head-actions">{action}</div>}
    </header>
  );
}

export function RsEmpty({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="ordin-rs-empty">
      <span className="ordin-rs-empty-icon">{icon}</span>
      <strong>{title}</strong>
      {children}
    </div>
  );
}

const dayMs = 86400_000;
/** Days from today to an ISO date (YYYY-MM-DD); undefined if unparseable. */
export function daysUntil(iso?: string) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(y, m - 1, d).getTime();
  const now = new Date();
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  return Math.round((target - today) / dayMs);
}
const longDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
export function isoDateLabel(iso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  return longDate.format(new Date(y, m - 1, d));
}
export function relativeDays(days: number) {
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return days > 0 ? 'In ' + days + ' days' : Math.abs(days) + ' days ago';
}
/** Date pill: tone escalates as the date approaches; always has text. */
export function DatePill({
  iso,
  prefix,
  soonDays = 7,
}: {
  iso: string;
  prefix?: string;
  soonDays?: number;
}) {
  const days = daysUntil(iso);
  const tone: Tone | undefined =
    days === undefined
      ? undefined
      : days < 0
        ? 'danger'
        : days <= soonDays
          ? 'warning'
          : 'info';
  return (
    <StatusPill
      tone={tone}
      icon={<RsIcon.Calendar />}
      className="ordin-rs-date"
    >
      <span data-tnum>
        {prefix ? prefix + ' ' : ''}
        {isoDateLabel(iso)}
        {days !== undefined && ' · ' + relativeDays(days)}
      </span>
    </StatusPill>
  );
}
