/**
 * The figure between the visitor and the wall (landing page only, from
 * 1024 px). It is the ground colour itself under the dark layer, so it shows
 * only as words missing from the lit wall. Four positions, each closer and
 * larger; the first is current until the lantern scene moves it. It sits in
 * a free zone of the layout, so it never covers text, buttons or the wipe.
 */

/** A hooded shape, 44 wide and 100 high. */
const SHAPE =
  "M22 0C12 0 6 8 6 18c0 6 2 10 4 13C4 34 0 42 0 52l2 48h40l2-48c0-10-4-18-10-21 2-3 4-7 4-13C38 8 32 0 22 0Z";

/** Positions in a 300 × 400 box: farthest first. */
export const FIGURE_PLACES: readonly { x: number; y: number; scale: number }[] = [
  { x: 214, y: 70, scale: 0.9 },
  { x: 40, y: 92, scale: 1.45 },
  { x: 150, y: 64, scale: 2.2 },
  { x: 74, y: 40, scale: 3.3 },
];

export function Figure() {
  return (
    <svg className="lantern-figure" viewBox="0 0 300 400" preserveAspectRatio="xMidYMax meet" aria-hidden="true" focusable="false">
      {FIGURE_PLACES.map((p, i) => (
        <path
          key={i}
          className="figure-pos"
          data-index={i}
          {...(i === 0 ? { "data-current": "" } : {})}
          transform={`translate(${p.x} ${p.y}) scale(${p.scale})`}
          d={SHAPE}
        />
      ))}
    </svg>
  );
}
