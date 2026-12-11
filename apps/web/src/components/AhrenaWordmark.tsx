/* oxlint-disable shadcn/no-raw-colors -- Approved brand artwork keeps its colors across user themes. */
import type { SVGProps } from "react";

export function AhrenaWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
      <rect width="32" height="32" rx="8" fill="#f47720" />
      <path
        d="M9 23 L16 8 L23 23"
        stroke="#17171b"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13 16.5 L19 16.5 L16 21.5 Z"
        fill="#df285d"
        stroke="#df285d"
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}
