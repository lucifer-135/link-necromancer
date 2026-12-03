/**
 * The lantern: the logo, the mark in the header and the favicon. Its flame
 * flickers while a scan runs. `lanternSvg()` is the favicon's markup;
 * `app/icon.svg` holds exactly that text and tests/components/icons.test.tsx
 * checks that it does.
 */

import { GRID, ICON_PATHS, type IconSize } from "../../lib/ui/pixel-icons";
import { PixelIcon } from "./PixelIcon";

export function LanternMark({ size = 24, flicker = false, className }: { size?: IconSize; flicker?: boolean; className?: string }) {
  return <PixelIcon name="lantern" size={size} flicker={flicker} className={className} />;
}

/** The favicon: the lantern on a square of the ground colour. */
export function lanternSvg(): string {
  const paths = ICON_PATHS.lantern.map((p) => `  <path fill="${p.fill}" d="${p.d}"/>`).join("\n");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}" width="48" height="48" shape-rendering="crispEdges">`,
    "  <title>Link Necromancer</title>",
    `  <rect width="${GRID}" height="${GRID}" fill="#100B09"/>`,
    paths,
    "</svg>",
    "",
  ].join("\n");
}
