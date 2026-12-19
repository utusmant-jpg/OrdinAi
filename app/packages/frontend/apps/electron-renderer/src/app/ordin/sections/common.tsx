import { Button } from '@affine/component/ui/button';
import { Input } from '@affine/component/ui/input';
import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  SearchIcon,
} from '@blocksuite/icons/rc';
import { type ComponentPropsWithoutRef, type ReactNode, useState } from 'react';

export type Crumb = { label: string; onClick?: () => void };
const noCrumbs: Crumb[] = [];

/**
 * The heading every section page shares: a way back (`crumbs`, the first one
 * drawn as a back link), a large title, and the page's actions on the right.
 * When `current` is given it closes the trail as the name of this page.
 * `description` and `meta` sit under the title as one quiet line of help.
 */
export function PageHeader({
  title,
  action,
  description,
  meta,
  className,
  crumbs = noCrumbs,
  current,
  titleAction,
}: {
  title: string;
  action?: ReactNode;
  description?: ReactNode;
  /** Status chips or facts shown under the page bar (hearing, counts). */
  meta?: ReactNode;
  className?: string;
  crumbs?: Crumb[];
  /** Last breadcrumb label when the heading is shown under the bar. */
  current?: string;
  /** Quiet controls beside a heading shown under the bar. */
  titleAction?: ReactNode;
}) {
  const classes = className
    ? 'ordin-sec-header ' + className
    : 'ordin-sec-header';
  return (
    <header className={classes} data-bar="">
      {(crumbs.length > 0 || current) && (
        <nav className="ordin-sec-crumbs" aria-label="Breadcrumb">
          <ol>
            {crumbs.map((crumb, index) => (
              <li key={crumb.label}>
                {crumb.onClick ? (
                  <button
                    type="button"
                    className="ordin-sec-crumb"
                    title={
                      index === 0 ? 'Back to ' + crumb.label : crumb.label
                    }
                    onClick={crumb.onClick}
                  >
                    {index === 0 && <ArrowLeftSmallIcon aria-hidden="true" />}
                    {crumb.label}
                  </button>
                ) : (
                  <span className="ordin-sec-crumb" title={crumb.label}>
                    {crumb.label}
                  </span>
                )}
              </li>
            ))}
            {current && (
              <li aria-current="page">
                <span className="ordin-sec-current">{current}</span>
              </li>
            )}
          </ol>
        </nav>
      )}
      <div className="ordin-sec-bar">
        <div className="ordin-sec-title">
          <h1 title={title}>{title}</h1>
          {titleAction}
        </div>
        {action && <div className="ordin-sec-actions">{action}</div>}
      </div>
      {(description || meta) && (
        <div className="ordin-sec-intro">
          {meta && <div className="ordin-sec-meta">{meta}</div>}
          {description && <p>{description}</p>}
        </div>
      )}
    </header>
  );
}

export function Empty({
  icon,
  title,
  children,
  variant,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  /** `panel` frames the empty state as an inviting card or drop area. */
  variant?: 'panel';
}) {
  return (
    <div className="ordin-sec-empty" data-variant={variant}>
      <span className="ordin-sec-empty-icon" aria-hidden="true">
        {icon}
      </span>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Entry({
  icon,
  name,
  detail,
  badge,
  onClick,
}: {
  icon: ReactNode;
  name: string;
  detail?: string;
  /** Optional status pill shown beside the name. */
  badge?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="ordin-sec-entry" onClick={onClick}>
      <span className="ordin-sec-entry-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ordin-sec-entry-name">
        {name}
        {badge}
      </span>
      {detail && <span className="ordin-sec-entry-detail">{detail}</span>}
      <ArrowRightSmallIcon className="ordin-sec-arrow" aria-hidden="true" />
    </button>
  );
}

function focusOnMount(input: HTMLInputElement | null) {
  input?.focus();
}

export function NameInput(
  props: Omit<ComponentPropsWithoutRef<typeof Input>, 'autoFocus'>
) {
  // The shared Input's autofocus waits a tick, which can drop the first key.
  return <Input {...props} ref={focusOnMount} size="large" />;
}

export function NameField({
  label,
  initial = '',
  confirm,
  onSave,
  onCancel,
  placeholder,
  hint,
}: {
  label: string;
  initial?: string;
  confirm: string;
  onSave: (name: string) => void;
  onCancel: () => void;
  placeholder?: string;
  /** One plain line under the field saying what happens next. */
  hint?: string;
}) {
  const [name, setName] = useState(initial);
  function save() {
    const value = name.trim();
    if (value) onSave(value);
  }
  return (
    <div className="ordin-sec-form">
      <label>
        <span>{label}</span>
        <NameInput
          aria-label={label}
          maxLength={180}
          placeholder={placeholder}
          value={name}
          onChange={setName}
          onEnter={save}
          onKeyDown={event => {
            if (event.key === 'Escape') onCancel();
          }}
        />
      </label>
      {hint && <p className="ordin-sec-form-hint">{hint}</p>}
      <div className="ordin-sec-actions">
        <Button
          type="button"
          onClick={save}
          disabled={!name.trim()}
          variant="primary"
        >
          {confirm}
        </Button>
        <Button type="button" onClick={onCancel} variant="plain">
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function SearchField({
  label,
  placeholder = label + '…',
  type = 'search',
  value,
  onChange,
}: {
  label: string;
  placeholder?: string;
  /** `text` keeps the textbox role for screens that already expose one. */
  type?: 'search' | 'text';
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      aria-label={label}
      className="ordin-sec-search ordin-search-field"
      placeholder={placeholder}
      preFix={<SearchIcon aria-hidden="true" />}
      size="large"
      type={type}
      value={value}
      onChange={onChange}
    />
  );
}

const dates = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});
export function dateLabel(timestamp: number) {
  return dates.format(timestamp);
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}
