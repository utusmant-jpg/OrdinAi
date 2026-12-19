import { locationAnswer } from '../sections/location-records';
import { productionChangeAnswer } from '../sections/production-changes';
import {
  originalFrameReply,
  searchVisualReply,
  visualKind,
  visualQuery,
} from '../sections/visual-search';
import { witnessAccountAnswer } from '../witness-accounts';
import type {
  CaseCitation,
  LibraryFile,
  WorkspaceState,
} from '../workspace-state';

// Never turn a question about a subset, an attachment or a viewer selection
// into a matter-wide lookup. The caller checks scope before entering here.
export async function discoveryAnswer(
  question: string,
  id: string,
  state: WorkspaceState,
  active: () => boolean,
  activity: (label: string) => void
) {
  const files = state.files.filter(f => f.projectId === id);
  const frame = await originalFrameReply(files, id, question, active);
  if (!active() || frame) return frame;
  const delivery = await productionChangeAnswer(
    state,
    id,
    question,
    new Date(),
    active,
    activity
  );
  if (!active()) return;
  if (delivery) return delivery;
  const visual = visualQuery(question);
  if (visual) {
    const media = files.filter(
      f => !!visualKind(f) && (!visual.kind || visualKind(f) === visual.kind)
    );
    if (!media.length) return;
    return searchVisualReply(media, id, visual.query, active, (n, total) =>
      activity('Searching photos and frames · ' + n + ' of ' + total)
    );
  }
  const places = await locationAnswer(files, id, question, active);
  if (!active()) return;
  if (places) return labeled(places, id, files);
  if (
    !/\b(?:accounts?|versions?|statements?|testimony|stories|story)\b/i.test(
      question
    ) ||
    question.length > 200 ||
    /\b(?:why|draft|explain|analy[sz]e|outline|prepare|how many|also)\b/i.test(
      question
    )
  )
    return;
  const brain = await window.ordinCaseBrain?.get(id).catch(() => undefined);
  if (!active() || !brain || brain.projectId !== id) return;
  const accounts = witnessAccountAnswer(question, brain, files);
  if (accounts) return labeled(accounts, id, files);
  return undefined;
}
function labeled(
  result: { text: string; sources: CaseCitation[] },
  id: string,
  files: LibraryFile[]
) {
  const known = new Map(files.map(f => [f.id, f]));
  if (
    result.sources.length > 40 ||
    result.sources.some(
      s =>
        s.projectId !== id ||
        !known.has(s.sourceId) ||
        (s.sourceSha256 && s.sourceSha256 !== known.get(s.sourceId)?.sha256)
    )
  )
    return;
  return {
    ...result,
    text: result.text.replace(/(?<!\\)\[S(\d+)\]/g, '[E:$1]'),
    contextProjectId: id,
  };
}
