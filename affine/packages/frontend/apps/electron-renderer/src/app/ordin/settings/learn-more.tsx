import './learn-more.css';

import { type MouseEvent, type ReactNode, useState } from 'react';

/**
 * A compact disclosure for vendor and legal detail that should stay one
 * click away rather than printed as a paragraph.
 */
export function LearnMore({
  children,
  label = 'Learn more',
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <details className="ordin-learn-more">
      <summary>{label}</summary>
      <div className="ordin-learn-more-body">{children}</div>
    </details>
  );
}

/**
 * A folded group with a plain name, for choices most people never change.
 * The body is only built while it is open, so nothing inside is read out,
 * focused or priced until someone asks for it.
 */
export function Fold({
  summary,
  hint,
  start = false,
  children,
}: {
  summary: string;
  /** A quiet note at the end of the closed row. */
  hint?: string;
  start?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(start);
  return (
    <details className="ok-more ordin-fold" open={open}>
      <summary
        onClick={(event: MouseEvent) => {
          event.preventDefault();
          setOpen(!open);
        }}
      >
        <span>{summary}</span>
        {hint && <small>{hint}</small>}
      </summary>
      {open && <div className="ok-more-body">{children}</div>}
    </details>
  );
}
