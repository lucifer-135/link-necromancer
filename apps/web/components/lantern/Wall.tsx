/**
 * The wall behind every page: the last words of dead pages, in a fixed
 * order from a fixed seed so the server and the browser draw the same wall.
 * Decoration only: hidden from assistive technology, inert, not selectable.
 */

import { WALL_COUNT, WALL_SEED, wallEntries } from "../../lib/lantern/wall";

const ENTRIES = wallEntries(WALL_SEED, WALL_COUNT);

export function Wall() {
  return (
    <div className="wall" aria-hidden="true" inert>
      {ENTRIES.map((e, i) => (
        <span key={i} className="wall-line" data-size={e.size}>
          {e.text}{" "}
        </span>
      ))}
    </div>
  );
}
