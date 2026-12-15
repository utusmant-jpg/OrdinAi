import { DoneIcon } from '@blocksuite/icons/rc';
import { useEffect, useState } from 'react';

// Presentational waiting state for a pending chat turn. It only shows what
// the request itself reports: the current activity string, the earlier
// activity strings of the same turn (collapsed per stage), and the real time
// elapsed since this view first saw the turn pending. Nothing is simulated.

type Trail = { started: number; steps: string[] };
// Keyed by the turn's own identity (its cancel handle survives every
// activity update), so a remount keeps the same trail and elapsed time and a
// repeated prompt starts fresh.
const trails = new WeakMap<object, Trail>();

// Counts change within one stage ("Searching case file 3 of 40…"); the stage
// itself is what the trail lists.
const stage = (text: string) => text.replace(/\d+/g, '#');

const pastTense: Record<string, string> = {
  'Review what to share.': 'Reviewed what to share',
  'Preparing the approved request…': 'Prepared the approved request',
  'Gathering results…': 'Gathered results',
  'Searching the case files…': 'Searched the case files',
  'Inspecting the original evidence…': 'Inspected the original evidence',
};
// Progress lines of a multi-step case answer.
const pastPrefixes: [string, string][] = [
  ['Going over ', 'Went over '],
  ['Looking through ', 'Looked through '],
  ['Looking at ', 'Looked at '],
  ['Re-watching ', 'Re-watched '],
  ['Re-listening to ', 'Re-listened to '],
  ['Re-reading ', 'Re-read '],
  ['Reading ', 'Read '],
  ['Watching ', 'Watched '],
  ['Listening to ', 'Listened to '],
  ['Checking ', 'Checked '],
  ['Reviewing ', 'Reviewed '],
];
const countedStages: [RegExp, (total: string) => string][] = [
  [
    /^Searching case file \d+ of (\d+)/u,
    total => `Searched ${total} case file${total === '1' ? '' : 's'}`,
  ],
  [
    /^Sampling unrepresented case file \d+ of (\d+)/u,
    total => `Sampled ${total} unrepresented file${total === '1' ? '' : 's'}`,
  ],
];
function completed(text: string) {
  const known = pastTense[text];
  if (known) return known;
  for (const [pattern, label] of countedStages) {
    const match = pattern.exec(text);
    if (match) return label(match[1]);
  }
  for (const [present, past] of pastPrefixes)
    if (text.startsWith(present))
      return past + text.slice(present.length).replace(/[….]+$/u, '');
  if (text.startsWith('Searching '))
    return 'Searched ' + text.slice(10).replace(/[….]+$/u, '');
  if (text.startsWith('Writing '))
    return 'Wrote ' + text.slice(8).replace(/[….]+$/u, '');
  return text.replace(/[….]+$/u, '');
}

function useTurnTrail(turn: object, activity: string) {
  const [now, setNow] = useState(() => Date.now());
  const [, refreshTrail] = useState(0);
  useEffect(() => {
    let trail = trails.get(turn);
    if (!trail) {
      trail = { started: Date.now(), steps: [] };
      trails.set(turn, trail);
    }
    const last = trail.steps.at(-1);
    if (last === undefined) trail.steps.push(activity);
    else if (last !== activity) {
      if (stage(last) === stage(activity))
        trail.steps[trail.steps.length - 1] = activity;
      else trail.steps.push(activity);
    }
    setNow(Date.now());
    refreshTrail(version => version + 1);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [turn, activity]);
  const trail = trails.get(turn);
  const seconds = Math.max(
    0,
    Math.floor((now - (trail?.started ?? now)) / 1000)
  );
  return { steps: trail?.steps ?? [], seconds };
}

function elapsedLabel(seconds: number) {
  if (seconds < 60) return seconds + ' s';
  const minutes = Math.floor(seconds / 60);
  return minutes + ':' + String(seconds % 60).padStart(2, '0');
}

const SHOWN_STEPS = 2;
function StepList({ steps }: { steps: string[] }) {
  return (
    <ol className="ordin-thinking-steps" aria-label="Completed steps">
      {steps.map((step, index) => (
        <li key={index}>
          <DoneIcon aria-hidden="true" />
          {completed(step)}
        </li>
      ))}
    </ol>
  );
}

export function ThinkingState({
  turn,
  activity,
  awaitingReview,
}: {
  turn: object;
  activity: string;
  awaitingReview: boolean;
}) {
  const { steps, seconds } = useTurnTrail(turn, activity);
  const earlier = steps.slice(0, -1);
  return (
    <div
      className="ordin-assistant-thinking"
      data-review={awaitingReview || undefined}
    >
      {earlier.length > 0 && earlier.length <= SHOWN_STEPS && (
        <StepList steps={earlier} />
      )}
      {earlier.length > SHOWN_STEPS && (
        // A long answer can take many steps: keep them folded, with the
        // latest one in view.
        <details className="ordin-thinking-fold">
          <summary>
            <DoneIcon aria-hidden="true" />
            <span>{completed(earlier.at(-1) ?? '')}</span>
            <span className="ordin-thinking-fold-count" data-tnum>
              · {earlier.length} steps done
            </span>
          </summary>
          <StepList steps={earlier} />
        </details>
      )}
      <div
        className="ordin-assistant-progress"
        data-working={!awaitingReview || undefined}
      >
        {awaitingReview ? (
          <span className="ordin-thinking-pause" aria-hidden="true" />
        ) : (
          <span className="o-spinner" aria-hidden="true" />
        )}
        <div className="ordin-thinking-now">
          <strong>
            {awaitingReview
              ? 'Ordin is waiting for your choice'
              : 'Ordin is working on your answer'}
          </strong>
          <span>
            <span role="status" aria-atomic="true">
              <span key={activity} className="ordin-thinking-text">
                {activity}
              </span>
            </span>
            {seconds >= 5 && (
              <span className="ordin-thinking-elapsed" data-tnum>
                {' '}
                · {elapsedLabel(seconds)} total
              </span>
            )}
          </span>
        </div>
      </div>
      {!awaitingReview && (
        <p className="ordin-thinking-hint">
          You can keep typing. Press Stop if you want to cancel.
        </p>
      )}
    </div>
  );
}
