/**
 * Verdict icons (design, Icons): pixel drawings with light from the upper
 * left, in their own colours. The word beside an icon carries the verdict
 * colour token. Beside the word the icon is hidden from assistive
 * technology; standalone it is an image named by <title>.
 */

import type { Verdict } from "@link-necromancer/core/pure";
import type { IconSize } from "../../lib/ui/pixel-icons";
import { PixelIcon } from "./PixelIcon";

export const VERDICT_WORDS: Readonly<Record<Verdict, string>> = Object.freeze({
  vampire: "Vampire",
  ghost: "Ghost",
  zombie: "Zombie",
  wanderer: "Wanderer",
  alive: "Alive",
  unknown: "Unknown",
});

export interface VerdictIconProps {
  verdict: Verdict;
  /** True when no verdict word is beside the icon; it then carries the name. */
  standalone?: boolean;
  /** Accessible name when standalone; defaults to the verdict word. */
  title?: string;
  /** Rendered width and height: 24, 48, 72 or 96 px. */
  size?: IconSize;
  className?: string;
}

export function VerdictIcon({ verdict, standalone = false, title, size = 24, className }: VerdictIconProps) {
  return <PixelIcon name={verdict} size={size} standalone={standalone} title={title ?? VERDICT_WORDS[verdict]} className={className} />;
}

/** The skull beside "Runs code". */
export function RunsCodeIcon({ standalone = false, size = 24, className }: { standalone?: boolean; size?: IconSize; className?: string }) {
  return <PixelIcon name="skull" size={size} standalone={standalone} title="Runs code" className={className} />;
}
