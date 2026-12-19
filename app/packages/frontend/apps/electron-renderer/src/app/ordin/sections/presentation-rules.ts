import { recordingKind } from '@affine/electron/ordin-recordings';

export function timeValues(locator = '') {
  return [
    ...locator.matchAll(
      /(?:^|[^\d:])(?:(\d+):)?(\d{1,3}):([0-5]\d(?:\.\d+)?)(?![\d:])/g
    ),
  ].map(
    match =>
      Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  );
}
export function approvedPage(locator = '') {
  const match = /\b(?:pages?\s+|p\.\s*)(\d{1,3}(?:,\d{3})+|\d+)\b/i.exec(
    locator
  );
  if (!match) return undefined;
  const after = locator.slice((match.index ?? 0) + match[0].length);
  if (/^\s*[–—-]\s*\d/.test(after)) return undefined;
  const page = Number(match[1].replaceAll(',', ''));
  return Number.isSafeInteger(page) && page > 0 ? page : undefined;
}
export type MediaApproval =
  | { mode: 'interval'; start: number; end: number; track?: number }
  | { mode: 'frame'; start: number; track?: number };
export function approvedTrack(locator = '') {
  const match = /\btrack\s+(\d+)\b/i.exec(locator);
  if (!match) return undefined;
  const track = Number(match[1]);
  return Number.isSafeInteger(track) && track >= 0 ? track : undefined;
}
export function approvedMedia(
  locator: string | undefined,
  kind: 'audio' | 'video'
): { approval?: MediaApproval; error?: string } {
  const times = timeValues(locator);
  const track = approvedTrack(locator);
  if (!times.length)
    return {
      error:
        'This citation has no approved time. Choose a specific frame or interval before presenting.',
    };
  if (times.length === 2 && times[1] > times[0])
    return {
      approval: {
        mode: 'interval',
        start: times[0],
        end: times[1],
        ...(track === undefined ? {} : { track }),
      },
    };
  if (times.length === 1 && kind === 'video')
    return {
      approval: {
        mode: 'frame',
        start: times[0],
        ...(track === undefined ? {} : { track }),
      },
    };
  if (times.length === 1)
    return {
      error:
        'This audio citation is only a bookmarked moment. Choose a start and end interval before presenting audio.',
    };
  return {
    error:
      'This citation does not define a valid ordered interval. Choose the approved start and end before presenting.',
  };
}
export function presentationKind(name: string) {
  if (/\.pdf$/i.test(name)) return 'pdf';
  return recordingKind(name);
}
