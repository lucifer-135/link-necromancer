/**
 * Pure steps of the lantern's motion: the light following its target, and
 * the figure coming closer while the light is somewhere else.
 */

export interface Point {
  x: number;
  y: number;
}

/** Within this many pixels the light is where it should be. */
const ARRIVED = 0.5;

/** One animation frame: move a share of the way to the target; snap and stop when nearly there. */
export function follow(current: Point, target: Point, share: number): { point: Point; done: boolean } {
  const dx = target.x - current.x;
  const dy = target.y - current.y;
  if (Math.hypot(dx, dy) <= ARRIVED) return { point: { x: target.x, y: target.y }, done: true };
  return { point: { x: current.x + dx * share, y: current.y + dy * share }, done: false };
}

/** The figure stands at one of three positions, each closer than the last. */
export const FIGURE_POSITIONS = 3;

/** The light must go this many radii away before the figure moves. */
const AWAY = 1.6;

export interface FigureState {
  /** 0 is the farthest position. */
  index: number;
  /** The light has reached the figure at this position. */
  seen: boolean;
}

/**
 * The next state for the light's distance from the figure's centre. The
 * figure is seen once the light reaches it, and takes the next position only
 * after it was seen and the light went away. The last position stays.
 */
export function figureAfter(state: FigureState, distance: number, radius: number): FigureState {
  if (!state.seen) return distance <= radius ? { index: state.index, seen: true } : state;
  if (distance > radius * AWAY && state.index < FIGURE_POSITIONS - 1) return { index: state.index + 1, seen: false };
  return state;
}
