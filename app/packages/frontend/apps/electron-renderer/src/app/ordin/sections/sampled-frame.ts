import { useEffect, useState } from 'react';

export type FrameSample = { at: number; seek: number; src: string };

// A native player's currentTime describes the requested position, not the
// picture on screen. Ask the original decoder for the actual cited picture.
export async function readSample(
  projectId: string,
  fileId: string,
  start: number,
  track: number | undefined,
  signal: AbortSignal
) {
  const api = window.ordinRecordings;
  if (!api?.openPreview || !api.readPreview || !api.closePreview)
    throw new Error('Frame preview unavailable.');
  const opened = await api.openPreview({
    projectId,
    fileId,
    start,
    track,
    frame: true,
    sampled: true,
    warm: true,
  });
  if (!opened.ok) throw new Error(opened.error);
  let closed = false;
  const close = () => {
    if (!closed) void api.closePreview?.(opened.value).catch(() => {});
    closed = true;
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const result = await api.readPreview(opened.value);
    signal.throwIfAborted();
    const sample = result.ok && result.value.sample;
    if (
      !sample ||
      !sample.src.startsWith('data:image/png;base64,') ||
      !Number.isFinite(sample.at) ||
      !Number.isFinite(sample.seek) ||
      sample.seek < sample.at ||
      Math.abs(sample.at - start) > 0.000501
    )
      throw new Error('Frame unavailable at the cited time.');
    return sample;
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

// Hosts remount on a new citation. Play and manual seeks take precedence
// over any outstanding decode, including a slow read from an external disk.
export function useCitedFrame(
  projectId: string,
  fileId: string,
  start: number | undefined,
  track?: number
) {
  const [released, release] = useState(false);
  const [sample, setSample] = useState<FrameSample | 'failed'>();
  const active =
    start !== undefined && !released && !!window.ordinRecordings?.readPreview;
  useEffect(() => {
    if (!active || start === undefined) return;
    const controller = new AbortController();
    void readSample(projectId, fileId, start, track, controller.signal).then(
      value => {
        if (!controller.signal.aborted) setSample(value);
      },
      () => {
        if (!controller.signal.aborted) setSample('failed');
      }
    );
    return () => controller.abort();
  }, [active, projectId, fileId, start, track]);
  return {
    active,
    pending: active && !sample,
    failed: active && sample === 'failed',
    frame: sample !== 'failed' ? sample : undefined,
    release: () => {
      if (active) release(true);
    },
  };
}
