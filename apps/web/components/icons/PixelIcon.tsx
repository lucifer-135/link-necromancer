/**
 * One pixel icon as inline SVG: the 24 × 24 grid, crisp edges, one path per
 * colour from `lib/ui/pixel-icons.ts`. Shown only at 24, 48, 72 or 96 px so
 * every pixel stays sharp. Beside a word it is hidden from assistive
 * technology; standalone it is an image named by <title>.
 */

import { FLAME_TONES, GRID, ICON_PATHS, type IconName, type IconSize } from "../../lib/ui/pixel-icons";

export interface PixelIconProps {
  name: IconName;
  size?: IconSize;
  /** True when no word is beside the icon; it then carries the name. */
  standalone?: boolean;
  title?: string;
  className?: string;
  /** Flicker the flame's colours (the lantern while a scan runs). */
  flicker?: boolean;
}

export function PixelIcon({ name, size = 24, standalone = false, title, className, flicker = false }: PixelIconProps) {
  const a11y = standalone ? { role: "img" } : { "aria-hidden": true as const };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${GRID} ${GRID}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      focusable="false"
      data-icon={name}
      className={className}
      {...a11y}
    >
      {standalone ? <title>{title}</title> : null}
      {ICON_PATHS[name].map((p) => (
        <path key={p.fill} fill={p.fill} d={p.d} {...(flicker && FLAME_TONES.has(p.fill) ? { className: "lantern-flicker" } : {})} />
      ))}
    </svg>
  );
}
