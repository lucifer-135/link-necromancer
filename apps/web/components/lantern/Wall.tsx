/**
 * The wall behind every page: the last words of dead pages, in rows of
 * different sizes, each slightly turned, some words struck through. The rows
 * come from a fixed seed so the server and the browser draw the same wall.
 * Decoration only: hidden from assistive technology, inert, not selectable.
 * On the landing page (`mode="landing"`) app/lantern.css fades the wall
 * under the first screen's text with a mask.
 */

import { WALL_SEED, wallRows } from "../../lib/lantern/wall";

const ROWS = wallRows(WALL_SEED);

export function Wall({ mode }: { mode: "landing" | "reading" }) {
  return (
    <div className="wall" data-mode={mode} aria-hidden="true" inert>
      {ROWS.map((row, i) => (
        <div
          key={i}
          className="wall-line"
          style={{ top: row.top, fontSize: row.size, opacity: row.opacity, transform: `translateX(${row.shift}px) rotate(${row.turn}deg)` }}
        >
          {row.parts.map((p, j) => (p.struck ? <s key={j}>{p.text}</s> : p.text))}
        </div>
      ))}
    </div>
  );
}
