import './visual-browser.css';

import { ImageIcon, PlayIcon } from '@blocksuite/icons/rc';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';
import { readSample } from './sampled-frame';
import { plainLocator } from './source-label';
import {
  distance,
  readVisualIndex,
  signature,
  type VisualHit,
  type VisualIndex,
  visualKind,
  visualMatches,
} from './visual-search';
const pathFor = (hit: VisualHit) =>
  '/original/' +
  encodeURIComponent(hit.source.projectId) +
  '/' +
  encodeURIComponent(hit.file.id);
async function digest(hit: VisualHit) {
  const image = new Image();
  image.src = pathFor(hit);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Photo comparison is unavailable.');
  ctx.drawImage(image, 0, 0, 9, 8);
  return signature(ctx.getImageData(0, 0, 9, 8).data);
}
// Release the decoder as soon as we have a still. Keeping a player open
// in every cell buffers large recordings and metadata alone can stay black.
const pending = new Set<() => void>();
let decoders = 0;
function runNext() {
  while (decoders < 2 && pending.size) {
    const next = pending.values().next().value;
    if (!next) break;
    pending.delete(next);
    decoders++;
    next();
  }
}
export function Still({ hit, alt = '' }: { hit: VisualHit; alt?: string }) {
  const path = pathFor(hit);
  const { projectId } = hit.source;
  const fileId = hit.file.id;
  const track = hit.source.locator.match(/\btrack (\d+)/i)?.[1];
  const seconds = hit.seconds;
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, fail] = useState(false);
  const [ready, done] = useState(false);
  useEffect(() => {
    if (seconds === undefined || !ref.current) return;
    done(false);
    fail(false);
    const controller = new AbortController();
    const start = () => {
      void readSample(
        projectId,
        fileId,
        seconds,
        track === undefined ? undefined : Number(track),
        controller.signal
      )
        .then(async sample => {
          const image = new Image();
          image.src = sample.src;
          await image.decode();
          if (controller.signal.aborted || !ref.current) return;
          const canvas = ref.current;
          canvas.width = 640;
          canvas.height = 360;
          const scale = Math.min(
            canvas.width / image.naturalWidth,
            canvas.height / image.naturalHeight
          );
          const w = image.naturalWidth * scale,
            h = image.naturalHeight * scale;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Preview unavailable.');
          ctx.drawImage(
            image,
            (canvas.width - w) / 2,
            (canvas.height - h) / 2,
            w,
            h
          );
          done(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) fail(true);
        })
        .finally(() => {
          decoders--;
          runNext();
        });
    };
    let active = true;
    const enqueue = () => {
      if (!active) return;
      active = false;
      pending.add(start);
      runNext();
    };
    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            items => {
              if (items.some(item => item.isIntersecting)) {
                observer?.disconnect();
                enqueue();
              }
            },
            { rootMargin: '200px' }
          )
        : undefined;
    if (observer) observer.observe(ref.current);
    else enqueue();
    return () => {
      active = false;
      observer?.disconnect();
      pending.delete(start);
      controller.abort();
    };
  }, [projectId, fileId, seconds, track]);
  if (failed) return hit.seconds === undefined ? <ImageIcon /> : <PlayIcon />;
  return hit.seconds === undefined ? (
    <img
      loading="lazy"
      decoding="async"
      alt={alt}
      src={path}
      onError={() => fail(true)}
    />
  ) : (
    <>
      {!ready && <i className="o-spinner" aria-label="Loading preview" />}
      <canvas aria-hidden="true" ref={ref} />
    </>
  );
}
function caption(text: string) {
  return text
    .replace(
      /^(?:Sampled frame, machine observation|Machine observation|Description|Visual description|Visible text|Observation)(?: \(verify against original\))?:\s*/i,
      ''
    )
    .replace(
      /^No legible text is visible in this image\.\s*(?:Directly visible features:\s*)?(?=\S)/i,
      ''
    );
}
export function VisualBrowser({
  files,
  projectId,
  onOpen,
}: {
  files: LibraryFile[];
  projectId: string;
  onOpen: (file: LibraryFile, locator: string) => void;
}) {
  const [query, change] = useState('');
  const search = useDeferredValue(query);
  const [kind, filter] = useState('');
  const [page, turn] = useState(0);
  const [index, set] = useState<VisualIndex>();
  const [progress, report] = useState('');
  const [like, compare] = useState<VisualHit>();
  const [ranking, rank] = useState<{ items: VisualHit[]; failed: number }>();
  const [revision, refresh] = useState(0);
  // A progress tick may replace the files array without changing any
  // searchable content. Read only new or revised visual sources.
  const snapshots = useMemo(() => {
    const items = new Map<string, { file: LibraryFile; stamp: string }>();
    for (const file of files) {
      if (file.projectId !== projectId || !visualKind(file)) continue;
      const stamp = JSON.stringify([
        file.name,
        file.sha256,
        file.sourceFormat,
        file.sourceStatus,
        file.passageCount,
        file.imageOcr,
        file.updatedAt,
      ]);
      items.set(file.id, { file, stamp });
    }
    return items;
  }, [files, projectId]);
  const fingerprint = useMemo(
    () => JSON.stringify(Array.from(snapshots, ([id, v]) => [id, v.stamp])),
    [snapshots]
  );
  const currentFiles = useRef(snapshots);
  useEffect(() => {
    currentFiles.current = snapshots;
  }, [snapshots]);
  const cache = useRef(new Map<string, { stamp: string; hits: VisualHit[] }>());
  useEffect(() => {
    cache.current.clear();
    set(undefined);
    compare(undefined);
    turn(0);
  }, [projectId, revision]);
  useEffect(() => {
    const items = currentFiles.current;
    const entries = cache.current;
    const changed: LibraryFile[] = [];
    for (const id of entries.keys()) if (!items.has(id)) entries.delete(id);
    for (const [id, { file, stamp }] of items) {
      if (entries.get(id)?.stamp !== stamp) changed.push(file);
    }
    let active = true;
    const publish = () => {
      const hits: VisualHit[] = [];
      let unread = 0;
      for (const id of items.keys()) {
        const row = entries.get(id);
        if (!row?.hits.length) unread++;
        else for (const hit of row.hits) hits.push(hit);
      }
      set({ hits, unread, examined: items.size });
    };
    readVisualIndex(
      changed,
      projectId,
      () => active,
      (n, total) => {
        if (active)
          report('Reading visual descriptions · ' + n + ' of ' + total);
      }
    )
      .then(result => {
        if (!active) return;
        for (const file of changed) {
          const item = items.get(file.id);
          if (item) entries.set(file.id, { stamp: item.stamp, hits: [] });
        }
        for (const hit of result.hits) entries.get(hit.file.id)?.hits.push(hit);
        publish();
      })
      .catch(() => {
        if (!active) return;
        for (const file of changed) entries.delete(file.id);
        publish();
      });
    return () => {
      active = false;
    };
  }, [projectId, revision, fingerprint]);
  const live = useMemo(
    () =>
      new Map(
        files.filter(f => f.projectId === projectId).map(f => [f.id, f.sha256])
      ),
    [files, projectId]
  );
  const matches = useMemo(
    () => (index ? visualMatches(index, search) : []),
    [index, search]
  );
  const results = useMemo(
    () =>
      matches.filter(
        h =>
          h.file.projectId === projectId &&
          live.has(h.file.id) &&
          live.get(h.file.id) === h.file.sha256 &&
          (!kind || (kind === 'photos') === (h.seconds === undefined))
      ),
    [matches, kind, live, projectId]
  );
  useEffect(() => {
    let active = true;
    rank(undefined);
    if (!like || !index) return;
    const compareAll = async () => {
      const scores: { hit: VisualHit; value: number }[] = [];
      let failed = 0;
      const ref = await digest(like);
      for (const hit of visualMatches(index, '').filter(
        h => h.seconds === undefined && h.file.id !== like.file.id
      )) {
        if (!active) return;
        try {
          scores.push({ hit, value: distance(ref, await digest(hit)) });
        } catch {
          failed++;
        }
      }
      if (active)
        rank({
          items: scores.sort((a, b) => a.value - b.value).map(s => s.hit),
          failed,
        });
    };
    void compareAll().catch(() => {
      if (active) rank({ items: [], failed: 1 });
    });
    return () => {
      active = false;
    };
  }, [like, index]);
  const list = like
    ? (ranking?.items ?? []).filter(
        h =>
          h.file.projectId === projectId &&
          live.has(h.file.id) &&
          live.get(h.file.id) === h.file.sha256
      )
    : results;
  const size = 8,
    last = Math.max(0, Math.ceil(list.length / size) - 1),
    current = Math.min(page, last);
  return (
    <section className="ord-visual" aria-label="Find photos and video frames">
      <div className="ord-vis-controls">
        {like ? (
          <>
            <strong>
              Photos closest in color and layout to {like.file.name}
            </strong>
            <button
              className="o-btn"
              onClick={() => {
                compare(undefined);
                turn(0);
              }}
            >
              Back to matches
            </button>
          </>
        ) : (
          <>
            <input
              className="ordin-field"
              type="search"
              aria-label="Search visual descriptions"
              placeholder="Search for a color, object, clothing or scene"
              value={query}
              onChange={e => {
                change(e.target.value);
                turn(0);
              }}
            />
            <select
              className="ordin-field"
              aria-label="Visual source type"
              value={kind}
              onChange={e => {
                filter(e.target.value);
                turn(0);
              }}
            >
              <option value="">Photos and video</option>
              <option value="photos">Photos</option>
              <option value="video">Video</option>
            </select>
            <button
              className="o-btn"
              data-size="sm"
              onClick={() => refresh(v => v + 1)}
            >
              Refresh
            </button>
          </>
        )}
      </div>
      <div className="ord-vis-caption" role="status">
        {!index
          ? progress
          : like && !ranking
            ? 'Comparing original photos…'
            : like
              ? list.length +
                ' ranked photos' +
                (ranking?.failed
                  ? ' · ' + ranking.failed + ' could not be compared'
                  : '')
              : list.length.toLocaleString() +
                ' ' +
                (list.length === 1 ? 'picture' : 'pictures') +
                ' found · photos and moments from video' +
                (index.unread
                  ? ' · ' +
                    index.unread +
                    (index.unread === 1
                      ? ' file without visual results'
                      : ' files without visual results')
                  : '')}
      </div>
      <div className="ord-vis-grid">
        {list.slice(current * size, current * size + size).map(h => (
          <div
            className="ord-vis-cell"
            key={JSON.stringify([h.file.id, h.source.locator])}
          >
            <button
              className="ord-vis-open"
              title={h.source.text}
              onClick={() => onOpen(h.file, h.source.locator)}
            >
              <span className="ord-vis-thumb">
                <Still hit={h} />
                {h.seconds !== undefined && (
                  <span>
                    {h.source.locator.match(/\d+:\d+:\d+(?:\.\d+)?/)?.[0]}
                  </span>
                )}
              </span>
              <strong>{h.file.name}</strong>
              <span>{caption(h.source.text)}</span>
              <small>
                {like && h.file.sha256 && h.file.sha256 === like.file.sha256
                  ? 'Exact copy'
                  : h.seconds === undefined
                    ? 'Open photo'
                    : plainLocator(h.source.locator)}
              </small>
            </button>
            {h.seconds === undefined && !like && (
              <button
                className="o-btn"
                data-size="sm"
                data-variant="ghost"
                onClick={() => {
                  compare(h);
                  turn(0);
                }}
              >
                Find similar photos
              </button>
            )}
          </div>
        ))}
      </div>
      {last > 0 && (
        <div className="ord-vis-controls">
          <button
            className="o-btn"
            disabled={current === 0}
            onClick={() => turn(current - 1)}
          >
            Previous views
          </button>
          <span>
            {current + 1} of {last + 1}
          </span>
          <button
            className="o-btn"
            disabled={current === last}
            onClick={() => turn(current + 1)}
          >
            More views
          </button>
        </div>
      )}
    </section>
  );
}
