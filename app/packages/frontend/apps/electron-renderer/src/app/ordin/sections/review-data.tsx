import type {
  CaseBrainCitation,
  ReviewFocus,
} from '@affine/electron/ordin-case-brain';
import { useMemo, useState } from 'react';

import { Citations, useCaseBrain } from '../case-overview';
import type { LibraryFile } from '../workspace-state';

export function useReviewData(
  projectId: string,
  focus: ReviewFocus,
  refresh = 0
) {
  const { view, id, query, filter, offset, size, mode } = focus;
  const request = useMemo(
    () => ({
      section: 'review' as const,
      size: 1,
      focus: { view, id, query, filter, offset, size, mode },
      refresh,
    }),
    [view, id, query, filter, offset, size, mode, refresh]
  );
  const { page, loading, loadFailed } = useCaseBrain(projectId, request);
  return {
    result: page?.focus,
    loading,
    error: loadFailed
      ? 'Could not open this view. Your saved work is still available.'
      : undefined,
  };
}

export function ReviewSources({
  citations,
  files,
}: {
  citations: CaseBrainCitation[];
  files: LibraryFile[];
}) {
  const lookup = useMemo(() => new Map(files.map(f => [f.id, f])), [files]);
  const [limit, setLimit] = useState(5);
  return (
    <div className="orv-passages">
      {citations.slice(0, limit).map((c, i) => (
        <div key={i}>
          <Citations citations={[c]} files={lookup} />
          {c.quote && <blockquote>{c.quote}</blockquote>}
        </div>
      ))}
      {limit < citations.length && (
        <button
          type="button"
          className="ok-link"
          onClick={() => setLimit(n => n + 10)}
        >
          Show more passages ({citations.length - limit} left)
        </button>
      )}
    </div>
  );
}
