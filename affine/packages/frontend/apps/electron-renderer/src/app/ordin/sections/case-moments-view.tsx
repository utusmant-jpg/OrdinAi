import './recording-panels.css';

import { useEffect, useMemo, useRef } from 'react';

import { SegTabs } from '../ui/kit';
import {
  type CaseMoment,
  type CaseMomentFilter,
  caseMomentLabel,
  momentsShown,
} from './case-moments';
import { plainClock } from './media-transport';

const filters: { key: CaseMomentFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'contradiction', label: 'Conflicts' },
  { key: 'event', label: 'Timeline' },
  { key: 'question', label: 'Open questions' },
  { key: 'fact', label: 'Facts' },
  { key: 'misread', label: 'Possible misreads' },
];

/**
 * What the case review found in this recording, in playback order. Each
 * row plays from its moment; the row under the playhead is marked.
 */
export function CaseMoments({
  moments,
  elapsed,
  jump,
  filter,
  setFilter,
}: {
  moments: readonly CaseMoment[];
  elapsed: number;
  jump: (seconds: number, continuePlaying?: boolean) => void;
  filter: CaseMomentFilter;
  setFilter: (filter: CaseMomentFilter) => void;
}) {
  const counts = useMemo(() => {
    const result: Record<string, number> = { all: 0 };
    for (const moment of moments) {
      result[moment.kind] = (result[moment.kind] ?? 0) + 1;
      if (moment.kind !== 'misread') result.all += 1;
    }
    return result;
  }, [moments]);
  const shown = useMemo(() => momentsShown(moments, filter), [moments, filter]);
  // The latest moment that has started: what the lawyer is watching now.
  let current: CaseMoment | undefined;
  for (const moment of shown) {
    if (moment.at > elapsed + 0.25) break;
    current = moment;
  }
  const currentRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const row = currentRef.current;
    if (row && row.offsetParent !== null)
      row.scrollIntoView?.({ block: 'nearest' });
  }, [current?.id]);
  if (!moments.length) return null;
  const kinds = filters.filter(f => f.key === 'all' || counts[f.key]);
  return (
    <section className="rec-moments" aria-label="Key moments">
      <p className="rec-lede">
        What Ordin’s review of the case found in this recording. Choose one to
        play from that moment.
      </p>
      {kinds.length > 2 && (
        <SegTabs
          label="Show key moments"
          size="sm"
          value={filter}
          onChange={setFilter}
          options={kinds.map(f => ({
            value: f.key,
            label: f.label,
            count: counts[f.key],
          }))}
        />
      )}
      <ol className="rec-moment-list">
        {shown.map(moment => {
          const isCurrent = moment === current;
          return (
            <li
              key={moment.id}
              ref={isCurrent ? currentRef : undefined}
              aria-current={isCurrent ? 'time' : undefined}
              data-kind={moment.kind}
            >
              <button
                type="button"
                className="rec-moment"
                title="Play from here"
                onClick={() => jump(moment.at, true)}
              >
                <span className="rec-moment-time">
                  {plainClock(moment.at)}
                </span>
                <span className="rec-moment-text">{moment.text}</span>
                <span className="rec-moment-kind">
                  {caseMomentLabel[moment.kind]}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
