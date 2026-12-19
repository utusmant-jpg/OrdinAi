import { ordinMarkPath } from '@affine/component/ordin-brand';

export default function Logo() {
  return (
    <svg
      width="120"
      height="120"
      viewBox="0 0 64 64"
      role="img"
      aria-label="Ordin"
    >
      <rect width="64" height="64" rx="14" fill="#263348" />
      <path d={ordinMarkPath} fill="#FAF6ED" fillRule="evenodd" />
    </svg>
  );
}
