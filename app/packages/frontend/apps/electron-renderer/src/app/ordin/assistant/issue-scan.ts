// The scan logic lives in the electron shared package so the companion
// server runs the identical deterministic implementation. This module keeps
// the renderer's import surface stable.
export * from '@affine/electron/ordin-issue-scan';
