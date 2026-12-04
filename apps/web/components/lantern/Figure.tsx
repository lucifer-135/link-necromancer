/**
 * The figure between the visitor and the wall (landing page only, from
 * 1024 px), as in the approved prototype: a near-black hooded shape under the
 * dark layer, so it shows where the light falls on it and as words missing
 * from the wall. Three places at the right of the first screen, each closer
 * and larger; the first is current until the lantern scene moves it on, and
 * the last stays. Its two eyes are drawn in a layer of their own above the
 * dark layer, so they are always seen, but under the page's words. They
 * follow the figure from place to place and go with it when a scan starts. It
 * belongs to the first screen and scrolls away with it. Its colours and the
 * blink live in app/lantern.css.
 */

/** The shape, 360 wide and 900 high. */
const BODY =
  "M180 0c-46 4-70 44-68 96 1 30 8 50 20 66-62 22-96 62-104 128C14 420 6 660 0 900h360c-6-240-14-480-28-610-8-66-42-106-104-128 12-16 19-36 20-66C250 44 226 4 180 0z";

const WIDTH = 360;
const HEIGHT = 900;

/** Places, farthest first: the centre as a share of the width, and the scale. The feet stand 40 px below the first screen's view. */
export const FIGURE_PLACES: readonly { x: number; scale: number }[] = [
  { x: 0.74, scale: 0.46 },
  { x: 0.83, scale: 0.7 },
  { x: 0.7, scale: 1.05 },
];

/** The size and place of one of the figure's places, shared by its body and its eyes. */
function placeAt(p: { x: number; scale: number }) {
  const w = Math.round(WIDTH * p.scale);
  const h = Math.round(HEIGHT * p.scale);
  return {
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    width: w,
    height: h,
    focusable: "false" as const,
    style: { left: `calc(${Math.round(p.x * 100)}% - ${w / 2}px)`, top: `calc(100svh + 40px - ${h}px)` },
  };
}

export function Figure() {
  return (
    <>
      <div className="lantern-figure hidden lg:block" aria-hidden="true">
        {FIGURE_PLACES.map((p, i) => (
          <svg key={i} className="figure-pos" data-index={i} {...(i === 0 ? { "data-current": "" } : {})} {...placeAt(p)}>
            <path className="figure-body" d={BODY} />
          </svg>
        ))}
      </div>
      <div className="lantern-eyes hidden lg:block" aria-hidden="true">
        {FIGURE_PLACES.map((p, i) => (
          <svg key={i} className="eye-pos" data-index={i} {...(i === 0 ? { "data-current": "" } : {})} {...placeAt(p)}>
            <ellipse className="figure-eye" cx="158" cy="92" rx="7" ry="4" />
            <ellipse className="figure-eye" cx="202" cy="92" rx="7" ry="4" />
          </svg>
        ))}
      </div>
    </>
  );
}