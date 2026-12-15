import './location-view.css';

import { ArrowLeftSmallIcon, ArrowRightSmallIcon } from '@blocksuite/icons/rc';
import { useEffect, useMemo, useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type { LibraryFile } from '../workspace-state';
import { comparePlaces, extent, plot } from './location-grid';
import {
  type LocationResults,
  type Place,
  placeType,
  readPlaces,
} from './location-records';
import { plainLocator } from './source-label';

function coordinate(num: number, axis: 'lat' | 'lon', digits: number) {
  return (
    Math.abs(num).toFixed(digits) +
    '°' +
    (axis === 'lat' ? (num < 0 ? 'S' : 'N') : num < 0 ? 'W' : 'E')
  );
}

function Grid({
  rows,
  current,
  select,
}: {
  rows: Place[];
  current: number;
  select: (i: number) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const bounds = useMemo(() => extent(rows), [rows]);
  const { points, bar, meridians, parallels } = useMemo(
    () => plot(bounds, zoom, current),
    [bounds, zoom, current]
  );
  const digits = Math.max(
    1,
    Math.min(7, Math.ceil(Math.log10(bounds.scale * zoom * 2000)))
  );
  return (
    <div className="oloc-grid">
      <div className="oloc-controls" role="group" aria-label="Map scale">
        <button
          type="button"
          aria-label="Zoom out on map"
          disabled={zoom === 1}
          onClick={() => setZoom(zoom / 2)}
        >
          −
        </button>
        <button
          type="button"
          aria-label="Fit all coordinates"
          onClick={() => setZoom(1)}
        >
          {zoom === 1 ? 'Fit all' : zoom + '×'}
        </button>
        <button
          type="button"
          aria-label="Zoom in on map"
          disabled={zoom >= 64}
          onClick={() => setZoom(zoom * 2)}
        >
          +
        </button>
      </div>
      <svg
        viewBox="0 0 780 366"
        role="group"
        aria-label="Offline coordinate map, north up"
      >
        {meridians.map(({ x, degree }) => (
          <g className="oloc-axis" key={x}>
            <line x1={x} x2={x} y1={0} y2={366} />
            <text x={x} y={352} textAnchor="middle">
              {coordinate(degree, 'lon', digits)}
            </text>
          </g>
        ))}
        {parallels.map(({ y, degree }) => (
          <g className="oloc-axis" key={y}>
            <line x1={0} x2={780} y1={y} y2={y} />
            <text x={10} y={y - 7}>
              {coordinate(degree, 'lat', digits)}
            </text>
          </g>
        ))}
        <text x={749} y={295} textAnchor="middle">
          N
        </text>
        <path d="M749 300l-7 20 7-4 7 4z" fill="var(--o-ink-2)" />
        {bar && (
          <g transform="translate(18,29)">
            <path
              d={'M0 -5 V0 h' + bar.width + ' v-5'}
              stroke="var(--o-ink-2)"
              strokeWidth="1.5"
              fill="none"
            />
            <text y={-9}>{bar.label}</text>
          </g>
        )}
        {points
          .filter(p => p.r > 0)
          .map(p => (
            <circle
              className="oloc-range"
              key={p.i}
              cx={p.x}
              cy={p.y}
              r={p.r}
            />
          ))}
        {points.map(({ x, y, i, n }) => {
          const row = rows[i],
            selected = current === i;
          const summary =
            row.label +
            ' · ' +
            (row.when || row.source.locator) +
            (n > 1 ? ' · ' + n + ' records nearby' : '');
          return (
            <g
              role="button"
              aria-label={'Select ' + summary}
              key={i}
              tabIndex={0}
              aria-pressed={selected}
              transform={'translate(' + x + ',' + y + ')'}
              className="oloc-marker"
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  select(i);
                }
              }}
              onClick={() => select(i)}
            >
              <title>{summary}</title>
              <circle className="oloc-hit" r={19} />
              {row.kind === 'Site' ||
              row.kind === 'Mention' ||
              row.kind === 'Area' ? (
                <path d="M0 -11L11 0 0 11 -11 0Z" />
              ) : (
                <circle r={9} />
              )}
              {n > 1 && (
                <text className="oloc-count" textAnchor="middle" y={-17}>
                  ×{n}
                </text>
              )}
              {selected && (
                <g
                  className="oloc-pin"
                  transform={
                    'translate(' +
                    (x > 570 ? -164 : 16) +
                    ',' +
                    (y < 60 ? 16 : -46) +
                    ')'
                  }
                >
                  <rect width={148} height={33} rx={9} />
                  <text x={74} y={22} textAnchor="middle">
                    {row.label.length > 17
                      ? row.label.slice(0, 16) + '…'
                      : row.label}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <div className="oloc-legend">
        <span>
          <i />
          Record
        </span>
        <span>
          <i />
          Site or mention
        </span>
        {bar && points.some(p => p.r > 0) && (
          <span>
            <i />
            Reported radius
          </span>
        )}
      </div>
    </div>
  );
}

// Display the source clock rather than the machine's local timezone.
function sourceClock(p: Place) {
  if (p.instant === undefined) return p.when || plainLocator(p.source.locator);
  const [date, time] = p.when.split(/[T ]/);
  const month = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ][Number(date.slice(5, 7)) - 1];
  const hour = Number(time.slice(0, 2));
  const minutes = time.match(/^\d{2}(:\d{2}(?::\d{2})?)/)?.[1];
  return (
    month +
    ' ' +
    Number(date.slice(8)) +
    ', ' +
    (hour % 12 || 12) +
    minutes +
    (hour < 12 ? ' AM' : ' PM')
  );
}

function LocationBrowser({
  rows,
  files,
}: {
  rows: Place[];
  files: readonly LibraryFile[];
}) {
  const dock = useDocumentDock();
  const [selection, setSelection] = useState(0);
  const [pin, setPin] = useState<number>();
  const current = Math.min(rows.length - 1, selection);
  const record = rows[current];
  const origin = pin !== undefined ? rows[pin] : undefined;
  const comparison =
    origin && pin !== current ? comparePlaces(origin, record) : undefined;
  const { source } = record;
  const file = files.find(
    f =>
      f.id === source.sourceId &&
      f.projectId === source.projectId &&
      f.sha256 === source.sourceSha256
  );
  const count = rows.length,
    start = Math.max(0, Math.min(current - 2, count - 6));
  const alert =
    record.kind === 'Site'
      ? 'A site coordinate identifies infrastructure. The device may be elsewhere.'
      : record.kind === 'Mention'
        ? 'The coordinates appear in this source. They may refer to a different time or place.'
        : record.kind === 'Area'
          ? 'Only the reported reference point is shown. The extent must come from the record.'
          : '';
  return (
    <>
      <div className="oloc-split">
        <Grid rows={rows} current={current} select={setSelection} />
        <div className="oloc-list" role="group" aria-label="Location records">
          <div className="oloc-title">
            {rows.some(p => p.instant !== undefined)
              ? 'Recorded times'
              : 'Source order'}
            <span>
              {current + 1} of {count.toLocaleString()}
            </span>
          </div>
          {rows.slice(start, start + 6).map((r, i) => (
            <button
              type="button"
              aria-pressed={start + i === current}
              key={start + i}
              title={r.when || r.source.locator}
              onClick={() => setSelection(start + i)}
            >
              <span>{r.label}</span>
              <small>{sourceClock(r)}</small>
            </button>
          ))}
          <div className="oloc-slider">
            <button
              aria-label="Previous location"
              type="button"
              disabled={!current}
              onClick={() => setSelection(current - 1)}
            >
              <ArrowLeftSmallIcon />
            </button>
            <input
              type="range"
              min="0"
              max={Math.max(count - 1, 1)}
              disabled={count < 2}
              value={current}
              aria-label="Browse location records"
              aria-valuetext={
                current + 1 + ' of ' + count + ' · ' + record.label
              }
              onChange={e => setSelection(Number(e.target.value))}
            />
            <button
              aria-label="Next location"
              type="button"
              disabled={current === count - 1}
              onClick={() => setSelection(current + 1)}
            >
              <ArrowRightSmallIcon />
            </button>
          </div>
        </div>
      </div>
      <div className="oloc-excerpt" aria-live="polite">
        <div className="oloc-line">
          <strong>{record.label}</strong>
          <button
            type="button"
            className="os-brain-cite"
            disabled={!dock || !file}
            title={source.sourceName}
            onClick={e =>
              file &&
              dock?.openDocument(
                file,
                source.locator,
                {
                  excerpt: source.text,
                  label: 'Locations',
                  pinpointQuotes: [source.text],
                },
                e.currentTarget
              )
            }
          >
            {source.sourceName} · {plainLocator(source.locator)}
          </button>
        </div>
        <p>
          {[
            placeType(record),
            record.coordinates,
            record.radius && record.radius + ' m reported radius',
            record.when,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <div className="oloc-source">{source.text}</div>
        {alert && <p className="oloc-hint">{alert}</p>}
        {count > 1 && (
          <div className="oloc-line">
            {origin && pin !== undefined && (
              <button
                type="button"
                className="os-brain-cite"
                onClick={() => setSelection(pin)}
              >
                From {origin.label} · {sourceClock(origin)}
              </button>
            )}
            {comparison ? (
              <span>
                Coordinate separation ≈{' '}
                {comparison.distance >= 1000
                  ? (comparison.distance / 1000).toFixed(2) + ' km'
                  : Math.round(comparison.distance) + ' m'}
                {comparison.elapsed
                  ? ' · ' + comparison.elapsed + ' apart'
                  : ''}
              </span>
            ) : origin ? (
              <span>Select another record to compare.</span>
            ) : null}
            <button
              type="button"
              className="os-brain-cite"
              onClick={() => setPin(origin ? undefined : current)}
            >
              {origin ? 'End comparison' : 'Compare distance and time'}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function LocationView({
  projectId,
  files,
  query = '',
}: {
  projectId: string;
  files: readonly LibraryFile[];
  query?: string;
}) {
  const [refresh, retry] = useState(0);
  const [result, setResult] = useState<{
    projectId: string;
    data: LocationResults;
  }>();
  const [source, setSource] = useState('');
  const [timed, setTimed] = useState(false);
  const [error, fail] = useState(false);
  useEffect(() => {
    let active = true;
    fail(false);
    setResult(undefined);
    readPlaces(files, projectId, () => active)
      .then(data => {
        if (active) setResult({ projectId, data });
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, files, refresh]);
  const data = result?.projectId === projectId ? result.data : undefined;
  const byFile = useMemo(
    () =>
      new Map(
        data?.rows.map(row => [row.source.sourceId, row.source.sourceName])
      ),
    [data]
  );
  const restrict = byFile.has(source) ? source : '';
  const find = query.toLowerCase().trim();
  const rows = useMemo(
    () =>
      data?.rows.filter(
        r =>
          (!restrict || restrict === r.source.sourceId) &&
          (!timed || r.instant !== undefined) &&
          (!find ||
            [
              r.source.sourceName,
              r.label,
              r.coordinates,
              sourceClock(r),
              r.source.text,
              r.when,
            ].some(s => s.toLowerCase().includes(find)))
      ) ?? [],
    [data, restrict, timed, find]
  );
  if (error)
    return (
      <button className="o-btn" type="button" onClick={() => retry(i => i + 1)}>
        Read location records again
      </button>
    );
  if (!data)
    return (
      <p role="status" className="os-brain-empty">
        Looking for coordinates in saved readings…
      </p>
    );
  return (
    <section className="oloc" aria-label="Location evidence">
      {!!data.rows.length && (
        <>
          <div className="oloc-line">
            <strong>
              {rows.length.toLocaleString()}{' '}
              {rows.length === 1 ? 'record' : 'records'}
            </strong>
            <div className="oloc-filter">
              <label>
                <input
                  type="checkbox"
                  checked={timed}
                  onChange={e => setTimed(e.target.checked)}
                />
                Timed only
              </label>
              <select
                className="ordin-field"
                aria-label="Location source"
                value={restrict}
                onChange={e => setSource(e.target.value)}
              >
                <option value="">All files</option>
                {[...byFile].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {rows.length ? (
            <LocationBrowser
              key={JSON.stringify([projectId, find, restrict, timed])}
              rows={rows}
              files={files}
            />
          ) : (
            <p className="os-brain-empty">
              No matching location records. Clear the filters to see all
              records.
            </p>
          )}
        </>
      )}
      {!data.rows.length && (
        <div className="oloc-excerpt">
          <strong>No coordinates found in the available readings</strong>
          <p>
            Import a CSV with latitude and longitude in Files. Add a timestamp,
            label, type or radius in metres to see more detail.
          </p>
          <code>timestamp,label,type,latitude,longitude,radius_m</code>
        </div>
      )}
      <details className="oloc-info">
        <summary>
          Map and source details
          {data.skipped.length
            ? ' · ' + data.skipped.length + ' unavailable'
            : ''}
          {data.omitted
            ? ' · ' + data.omitted + ' rows without usable coordinates'
            : ''}
        </summary>
        <p>
          This offline plot uses decimal coordinates in saved readings and
          structured rows. It does not send locations to a map service or guess
          routes between observations. A shared marker groups nearby records at
          this zoom. Use the slider to visit each one.
        </p>
        <p>
          The comparison measures straight-line separation of coordinates. It
          does not estimate travel or adjust for location accuracy. A device
          location does not identify who was present. ISO timestamps with an
          offset or Z are ordered by instant. Other times stay as written after
          those records, in source order. Timed only shows comparable instants.
          Circles use the source’s radius or accuracy in metres on local views.
          A diamond marks a mention or reference point, never a coverage
          boundary.
        </p>
        {!!data.skipped.length && (
          <p>Unavailable files · {data.skipped.join(', ')}</p>
        )}
      </details>
    </section>
  );
}
