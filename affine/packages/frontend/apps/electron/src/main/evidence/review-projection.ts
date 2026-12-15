import {
  type CaseBrain,
  type OverviewPage,
  type OverviewRequest,
  type ReviewFocus,
  type ReviewItem,
  type ReviewResult,
} from '../../shared/ordin-case-brain';
import { overviewPage } from './case-brain-review';
import { buildBrief } from './review-brief';
import { type ChangeBase, reviewChanges } from './review-changes';
import { buildAll } from './review-index';
import { buildPeople } from './review-people';
import { buildTimeline } from './review-timeline';

const builders = {
  all: buildAll,
  brief: buildBrief,
  people: buildPeople,
  timeline: buildTimeline,
};
export function projection(
  brain: CaseBrain,
  items: ReviewItem[],
  base?: ChangeBase
) {
  const readers = new Map<string, (f: ReviewFocus) => ReviewResult>();
  let summary: OverviewPage | undefined;
  let changes: ReviewResult['changes'];
  return (request: OverviewRequest): OverviewPage => {
    const f = request.focus;
    if (!f) return overviewPage(brain, request, items);
    // Focus pages never carry a second list of raw entries.
    summary ??= overviewPage(brain, { section: 'review', size: 1 }, items);
    let reader = readers.get(f.view);
    if (!reader) {
      reader = builders[f.view](brain, items);
      readers.set(f.view, reader);
    }
    const result = reader(f);
    if (f.view !== 'brief') return { ...summary, review: [], focus: result };
    changes ??= reviewChanges(brain, items, base);
    const start = f.mode === 'changes' ? (f.offset ?? 0) : 0;
    return {
      ...summary,
      review: [],
      focus: {
        ...result,
        changeCount: changes.length,
        changes:
          f.mode === 'changes'
            ? changes.slice(start, start + Math.min(100, f.size ?? 20))
            : [],
      },
    };
  };
}
