/**
 * Verdict icons (design, Verdict icons): 24 × 24 viewBox, 2 px stroke, round
 * caps and joins, `currentColor`. Each has its own silhouette so the verdicts
 * stay apart at 16 px and without colour. Beside the verdict word the icon is
 * hidden from assistive technology; standalone it is an image named by <title>.
 */

import type { ReactElement } from "react";
import type { Verdict } from "@link-necromancer/core/pure";

export const VERDICT_WORDS: Readonly<Record<Verdict, string>> = Object.freeze({
  vampire: "Vampire",
  ghost: "Ghost",
  zombie: "Zombie",
  wanderer: "Wanderer",
  alive: "Alive",
  unknown: "Unknown",
});

const SHAPES: Readonly<Record<Verdict, ReactElement>> = {
  // Wide arc with two filled fangs pointing down.
  vampire: (
    <>
      <path d="M3 6.5c5.5 3.5 12.5 3.5 18 0" />
      <path d="M6.2 8.4 8 17l1.9-7.6Z" fill="currentColor" />
      <path d="M14.1 9.4 16 17l1.8-8.6Z" fill="currentColor" />
    </>
  ),
  // Sheet: dome head, three-scallop hem, two eye dots.
  ghost: (
    <>
      <path d="M5 18.5V11a7 7 0 0 1 14 0v7.5a2.333 2.333 0 0 1-4.667 0 2.333 2.333 0 0 1-4.666 0 2.333 2.333 0 0 1-4.667 0Z" />
      <circle cx="9.5" cy="11" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="11" r="1.25" fill="currentColor" stroke="none" />
    </>
  ),
  // Page with a folded corner, split by a zigzag crack.
  zombie: (
    <>
      <path d="M14 3H6v18h12V7Z" />
      <path d="M14 3v4h4" />
      <path d="M6 14l3-2.5 3 3 3-3 3 2.5" />
    </>
  ),
  // Arrow curving out of an open box to the right.
  wanderer: (
    <>
      <path d="M4 11v9h11v-4" />
      <path d="M8.5 16c0-5.5 3.5-9 11.5-9" />
      <path d="M16.5 3.5 20 7l-3.5 3.5" />
    </>
  ),
  // Pulse line: flat, one sharp peak, flat.
  alive: <path d="M2 14h7l3-10 3 10h7" />,
  // Dashed ring with a question mark.
  unknown: (
    <>
      <circle cx="12" cy="12" r="9" strokeDasharray="3.6 3.47" />
      <path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.25c-.75.4-1.2 1-1.2 1.85v.4" />
      <circle cx="12" cy="17" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
};

export interface VerdictIconProps {
  verdict: Verdict;
  /** True when no verdict word is beside the icon; it then carries the name. */
  standalone?: boolean;
  /** Accessible name when standalone; defaults to the verdict word. */
  title?: string;
  /** Rendered width and height in px. */
  size?: number;
  className?: string;
}

export function VerdictIcon({ verdict, standalone = false, title, size = 16, className }: VerdictIconProps) {
  const a11y = standalone ? { role: "img" } : { "aria-hidden": true as const };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      className={className}
      {...a11y}
    >
      {standalone ? <title>{title ?? VERDICT_WORDS[verdict]}</title> : null}
      {SHAPES[verdict]}
    </svg>
  );
}
