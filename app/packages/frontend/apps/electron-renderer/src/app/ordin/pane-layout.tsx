import { type KeyboardEvent, useRef, useState } from 'react';

const key = 'ordin.pane-layout.v1';
export type Layout = {
  navWidth: number;
  viewerWidth: number;
  navRight: boolean;
  viewerLeft: boolean;
};
const defaults: Layout = {
  navWidth: 232,
  viewerWidth: 510,
  navRight: false,
  viewerLeft: false,
};
const bound = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
function read(): Layout {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? '{}');
    return {
      navWidth: Number.isFinite(p.navWidth)
        ? bound(p.navWidth, 180, 380)
        : defaults.navWidth,
      viewerWidth: Number.isFinite(p.viewerWidth)
        ? bound(p.viewerWidth, 300, 1400)
        : defaults.viewerWidth,
      navRight: p.navRight === true,
      viewerLeft: p.viewerLeft === true,
    };
  } catch {
    return defaults;
  }
}
export function usePaneLayout() {
  const [layout, setLayout] = useState(read);
  const current = useRef(layout);
  function change(patch: Partial<Layout>, save = true) {
    const next = { ...current.current, ...patch };
    current.current = next;
    setLayout(next);
    if (save)
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Layout still applies for this session. */
      }
  }
  return { layout, change };
}

export function PaneDivider({
  name,
  controls,
  value,
  min,
  max,
  edge,
  change,
}: {
  name: string;
  controls: string;
  value: number;
  min: number;
  max: number;
  edge: 'left' | 'right';
  change: (width: number, save: boolean) => void;
}) {
  const drag = useRef<{ x: number; width: number; last: number } | null>(null);
  const direction = edge === 'right' ? 1 : -1;
  function keyboard(e: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    change(
      bound(
        e.key === 'Home'
          ? min
          : e.key === 'End'
            ? max
            : value +
              (e.key === 'ArrowRight' ? 1 : -1) *
                direction *
                (e.shiftKey ? 64 : 16),
        min,
        max
      ),
      true
    );
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={name}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      title={name}
      className={'os-divider os-divider-' + edge}
      onKeyDown={keyboard}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = { x: e.clientX, width: value, last: value };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.dragging = 'true';
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (!d) return;
        d.last = bound(d.width + (e.clientX - d.x) * direction, min, max);
        change(d.last, false);
      }}
      onLostPointerCapture={e => {
        if (drag.current) {
          change(drag.current.last, true);
          drag.current = null;
        }
        delete e.currentTarget.dataset.dragging;
      }}
      onPointerUp={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
      }}
    />
  );
}
