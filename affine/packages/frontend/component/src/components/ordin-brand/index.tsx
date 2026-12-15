import type { SVGProps } from 'react';

/** The same O is used by the desktop icon, workspace marks and wordmark. */
export const ordinMarkPath =
  'M34 7C47 7 55 16 55 30C55 45 45 57 30 57C17 57 9 48 9 34C9 19 19 7 34 7ZM36 14C28 14 23 23 21 34C19 45 22 50 28 50C36 50 41 41 43 30C45 19 42 14 36 14Z';

export function OrdinMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 64 64"
      fill="currentColor"
      aria-hidden="true"
      {...props}
    >
      <path d={ordinMarkPath} fillRule="evenodd" />
    </svg>
  );
}

export function OrdinWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 149 48"
      width={149}
      height={48}
      fill="currentColor"
      role="img"
      aria-label="Ordin"
      {...props}
    >
      <path d={ordinMarkPath} transform="scale(.75)" fillRule="evenodd" />
      <text
        x="43"
        y="38"
        fontFamily="Inter, system-ui, sans-serif"
        fontSize="42"
        fontWeight="600"
        letterSpacing="-1.6"
      >
        rdin
      </text>
    </svg>
  );
}
