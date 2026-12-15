// The matching logic lives in the electron shared package so the companion
// server runs the identical implementation. This module keeps the renderer's
// import surface stable.
export * from '@affine/electron/ordin-identifier-matches';
