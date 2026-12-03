import { describe, expect, it } from "vitest";
import { INTRO_DELAY_MS, INTRO_FROM, INTRO_MS, INTRO_TO, introAt, startIntro } from "../../lib/landing/intro";

/** A clock the test moves by hand: timers and animation frames run when it says. */
function fakeClock() {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  let frames: ((t: number) => void)[] = [];
  return {
    deps: {
      later: (fn: () => void, ms: number) => {
        const t = { at: now + ms, fn };
        timers.push(t);
        return () => {
          timers = timers.filter((x) => x !== t);
        };
      },
      frame: (fn: (t: number) => void) => {
        frames.push(fn);
        return () => {
          frames = frames.filter((x) => x !== fn);
        };
      },
    },
    advance(ms: number) {
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 16);
        for (const t of timers.filter((x) => x.at <= now)) {
          timers = timers.filter((x) => x !== t);
          t.fn();
        }
        const due = frames;
        frames = [];
        for (const f of due) f(now);
      }
    },
    pending: () => timers.length + frames.length,
  };
}

describe("introAt", () => {
  it("goes from all dark to the middle in 900 ms and stays there", () => {
    expect(INTRO_FROM).toBe(0);
    expect(INTRO_TO).toBe(50);
    expect(INTRO_MS).toBe(900);
    expect(introAt(0)).toBe(0);
    expect(introAt(INTRO_MS)).toBe(50);
    expect(introAt(INTRO_MS * 3)).toBe(50);
    expect(introAt(-10)).toBe(0);
  });

  it("only moves forward, slowing at the end", () => {
    let last = -1;
    for (let t = 0; t <= INTRO_MS; t += 30) {
      const v = introAt(t);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    expect(introAt(INTRO_MS / 2)).toBeGreaterThan(25);
  });
});

describe("startIntro", () => {
  it("waits a moment after load, moves once, and reports each value and the end", () => {
    const clock = fakeClock();
    const values: number[] = [];
    let ended = 0;
    startIntro({ ...clock.deps, set: (v) => values.push(v), end: () => (ended += 1) });
    clock.advance(INTRO_DELAY_MS - 20);
    expect(values).toEqual([]);
    clock.advance(INTRO_MS + 100);
    expect(values[values.length - 1]).toBe(50);
    expect(values.length).toBeGreaterThan(10);
    expect(ended).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  it("stops where it is when the visitor does anything, and moves no more", () => {
    const clock = fakeClock();
    const values: number[] = [];
    const intro = startIntro({ ...clock.deps, set: (v) => values.push(v), end: () => undefined });
    clock.advance(INTRO_DELAY_MS + INTRO_MS / 3);
    const at = intro.stop();
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(50);
    const count = values.length;
    clock.advance(INTRO_MS);
    expect(values.length).toBe(count);
    expect(clock.pending()).toBe(0);
  });

  it("stopped before it starts, it gives the middle so the visitor sees both sides", () => {
    const clock = fakeClock();
    const intro = startIntro({ ...clock.deps, set: () => undefined, end: () => undefined });
    expect(intro.stop()).toBe(50);
    expect(clock.pending()).toBe(0);
  });
});
