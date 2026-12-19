import type { DiscoveryFile } from '@affine/electron/ordin-discovery';
import { useEffect, useRef, useState } from 'react';

import {
  atRecordingTime,
  type Readings,
  recordingReadings,
  suggestClocks,
} from './recording-clock';

async function read(projectId: string, fileId: string) {
  const result = await window.ordinDiscovery?.read?.(projectId, fileId);
  return result?.ok &&
    result.value.projectId === projectId &&
    result.value.id === fileId
    ? recordingReadings(result.value.passages)
    : undefined;
}

/** Compare one source at a time, retaining only the match counts, never
 * copying another recording's transcript into this recording or storage. */
export function MatchingAngles({
  projectId,
  fileId,
  peers,
  choose,
}: {
  projectId: string;
  fileId: string;
  peers: DiscoveryFile[];
  choose: (id: string) => void;
}) {
  const active = useRef(0);
  const [count, setCount] = useState<number>();
  const [result, setResult] = useState<{
    matches: Map<string, number>;
    unavailable: number;
  }>();
  useEffect(
    () => () => {
      active.current++;
    },
    []
  );
  async function find() {
    const current = ++active.current;
    setResult(undefined);
    setCount(0);
    const source = await read(projectId, fileId).catch(() => undefined);
    let unavailable = 0;
    const matches = new Map<string, number>();
    if (source) {
      for (const peer of peers) {
        if (current !== active.current) return;
        const other = await read(projectId, peer.id).catch(() => undefined);
        if (current !== active.current) return;
        if (other) {
          const shared = suggestClocks(source, other).reduce(
            (sum, fit) => sum + fit.matches,
            0
          );
          if (shared) matches.set(peer.id, shared);
        } else unavailable++;
        setCount(value => (value ?? 0) + 1);
      }
    } else unavailable = peers.length;
    if (current !== active.current) return;
    setResult({ matches, unavailable });
    setCount(undefined);
  }
  return (
    <div>
      <button
        type="button"
        className="o-btn"
        data-size="sm"
        data-variant="ghost"
        onClick={() => {
          if (count === undefined) {
            const request = active.current + 1;
            find().catch(() => {
              if (request !== active.current) return;
              setResult({ matches: new Map(), unavailable: peers.length });
              setCount(undefined);
            });
          } else {
            active.current++;
            setCount(undefined);
          }
        }}
      >
        {count === undefined
          ? 'Find recordings of the same event'
          : `Stop · ${count} of ${peers.length} checked`}
      </button>
      {result && (
        <>
          <p className="rec-help" role="status">
            {result.matches.size
              ? 'These recordings share some of the same words.'
              : 'Ordin did not find the same words in another recording.'}
            {result.unavailable > 0 &&
              ` Could not compare ${result.unavailable} ${result.unavailable === 1 ? 'recording' : 'recordings'}.`}
          </p>
          <div className="rec-align-actions">
            {peers
              .filter(peer => result.matches.has(peer.id))
              .map(peer => (
                <button
                  type="button"
                  key={peer.id}
                  className="o-btn"
                  data-size="sm"
                  onClick={() => choose(peer.id)}
                >
                  {peer.name} · {result.matches.get(peer.id)} phrases
                </button>
              ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Load only selected matter sources. Ignore late results after changing peers. */
export function useRecordingReadings(projectId: string, fileId: string) {
  const [snapshot, setSnapshot] = useState<{
    projectId: string;
    fileId: string;
    value?: Readings;
  }>();
  useEffect(() => {
    if (!fileId) return;
    let current = true;
    const load = async () => {
      const value = await read(projectId, fileId);
      if (!current) return;
      setSnapshot({ projectId, fileId, value });
    };
    void load().catch(() => {
      if (current) setSnapshot({ projectId, fileId });
    });
    return () => {
      current = false;
    };
  }, [projectId, fileId]);
  if (
    !fileId ||
    !snapshot ||
    snapshot.projectId !== projectId ||
    snapshot.fileId !== fileId
  )
    return;
  return snapshot.value ?? null;
}

export function ReadingAtTime({
  readings,
  at,
  jump,
  label,
}: {
  readings: Readings;
  at: number;
  jump: (seconds: number) => void;
  label: string;
}) {
  const { active, frame } = atRecordingTime(readings, at);
  return (
    <div className="rec-align-saved rec-reading">
      <strong>
        {label} · {at.toFixed(3)}s
      </strong>
      {!active.length && (
        <span className="rec-help">No timed speech here.</span>
      )}
      {active.map((row, i) => (
        <div key={row.locator + i}>
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            data-variant="ghost"
            onClick={() => jump(row.start)}
          >
            Speech {row.start}–{row.end}s
          </button>
          <span className="rec-help">{row.text}</span>
        </div>
      ))}
      {frame ? (
        <div>
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            data-variant="ghost"
            onClick={() => jump(frame.start)}
          >
            Frame {frame.start}s
          </button>
          <span className="rec-help">{frame.text}</span>
        </div>
      ) : (
        <span className="rec-help">No sampled frame within five seconds.</span>
      )}
    </div>
  );
}
