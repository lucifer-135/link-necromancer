/**
 * The landing wipe's one movement: shortly after load the cut goes from all
 * dark (0) to the middle (50) in 900 ms, once. Any input by the visitor
 * stops it. Timers and frames are injected so tests drive the clock.
 */

export const INTRO_FROM = 0;
export const INTRO_TO = 50;
export const INTRO_MS = 900;
/** Wait after load, so the visitor sees the dark page before the white one comes back. */
export const INTRO_DELAY_MS = 400;

/** Ease-out cubic: fast start, slow landing. */
export function introAt(elapsed: number): number {
  const t = Math.min(1, Math.max(0, elapsed / INTRO_MS));
  const eased = 1 - (1 - t) ** 3;
  return INTRO_FROM + (INTRO_TO - INTRO_FROM) * eased;
}

export interface IntroDeps {
  /** Runs `fn` after `ms`; returns a cancel function. */
  later(fn: () => void, ms: number): () => void;
  /** Runs `fn` on the next animation frame with its timestamp; returns a cancel function. */
  frame(fn: (time: number) => void): () => void;
  set(value: number): void;
  /** Called once when the movement reaches the middle. */
  end(): void;
}

export interface Intro {
  /** Stops the movement and returns the value to keep: where it stands, or the middle when it had not started. */
  stop(): number;
}

export function startIntro(deps: IntroDeps): Intro {
  let cancel: (() => void) | undefined;
  let value: number | undefined;
  let start: number | undefined;
  let done = false;

  const step = (time: number) => {
    start ??= time;
    value = introAt(time - start);
    deps.set(value);
    if (time - start >= INTRO_MS) {
      done = true;
      cancel = undefined;
      deps.end();
      return;
    }
    cancel = deps.frame(step);
  };

  cancel = deps.later(() => {
    cancel = deps.frame(step);
  }, INTRO_DELAY_MS);

  return {
    stop() {
      cancel?.();
      cancel = undefined;
      if (done) return INTRO_TO;
      done = true;
      return value ?? INTRO_TO;
    },
  };
}
