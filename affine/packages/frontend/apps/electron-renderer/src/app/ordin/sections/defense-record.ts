import type { DefenseFinding } from '@affine/electron/ordin-drafting';
export * from '@affine/electron/ordin-drafting';

// Counsel may save a finding without confirming its accuracy. Keep those
// (and legacy findings with no origin) in My work, whatever their status.
export function isPersonalFinding(row: DefenseFinding) {
  return (
    !row.automaticDraft || row.status !== 'proposed' || !!row.history?.length
  );
}
