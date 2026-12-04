import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIGURE_PLACES } from "../../components/lantern/Figure";
import { FIGURE_POSITIONS, figureAfter, follow, type FigureState } from "../../lib/lantern/motion";
import { WALL_HEIGHT, WALL_REACH, WALL_SEED, wallRows, type WallRow } from "../../lib/lantern/wall";
import { WALL_LINES } from "../../lib/lantern/wall-lines";
import { inscriptionFor } from "../../lib/ui/inscription";
import type { MomentGroup } from "../../lib/compare/timeline";

describe("the wall's lines", () => {
  it("has about 70 short, different lines", () => {
    expect(WALL_LINES.length).toBeGreaterThanOrEqual(65);
    expect(WALL_LINES.length).toBeLessThanOrEqual(80);
    expect(new Set(WALL_LINES).size).toBe(WALL_LINES.length);
    for (const line of WALL_LINES) {
      expect(line.length, line).toBeGreaterThan(3);
      expect(line.length, line).toBeLessThanOrEqual(60);
      expect(line, line).toBe(line.trim());
    }
  });

  it("names no address, domain, handle or mark that belongs to anybody", () => {
    for (const line of WALL_LINES) {
      expect(line, line).not.toMatch(/https?:|www\.|\.(?:com|net|org|io|dev)\b|@|™|®|©/i);
    }
  });

  it("includes the lines from the brief", () => {
    for (const line of ["This page has moved.", "Best viewed in 800 by 600.", "Under construction.", "Sign my guestbook."]) expect(WALL_LINES).toContain(line);
  });
});

describe("wallRows", () => {
  const rows = wallRows(WALL_SEED);
  const words = (r: WallRow) => r.parts.map((p) => p.text).join("");

  it("is the same for the same seed, so server and browser draw the same wall", () => {
    expect(wallRows(WALL_SEED)).toEqual(rows);
  });

  it("fills the height with rows from 19 to 53 px, each just under the one before", () => {
    expect(rows[0].top).toBe(0);
    for (let i = 1; i < rows.length; i++) expect(rows[i].top).toBeCloseTo(rows[i - 1].top + rows[i - 1].size * 1.16, 5);
    const last = rows[rows.length - 1];
    expect(last.top + last.size * 1.16).toBeGreaterThanOrEqual(WALL_HEIGHT);
    for (const r of rows) {
      expect(Number.isInteger(r.size)).toBe(true);
      expect(r.size).toBeGreaterThanOrEqual(19);
      expect(r.size).toBeLessThanOrEqual(53);
    }
    expect(new Set(rows.map((r) => r.size)).size).toBeGreaterThan(8);
  });

  it("turns each row slightly, shifts it left a little and varies its strength", () => {
    for (const r of rows) {
      expect(Math.abs(r.turn)).toBeLessThanOrEqual(0.45);
      expect(r.shift).toBeLessThanOrEqual(0);
      expect(r.shift).toBeGreaterThan(-90);
      expect(r.opacity).toBeGreaterThanOrEqual(0.55);
      expect(r.opacity).toBeLessThanOrEqual(1);
    }
    expect(new Set(rows.map((r) => r.turn)).size).toBeGreaterThan(5);
  });

  it("writes our own lines across the whole width, with some words struck through", () => {
    for (const r of rows) expect(words(r).length).toBeGreaterThanOrEqual(WALL_REACH / r.size);
    const text = rows.map(words).join(" ");
    for (const line of WALL_LINES) expect(text, line).toContain(line.split(" ")[0]);
    const struck = rows.flatMap((r) => r.parts.filter((p) => p.struck));
    expect(struck.length).toBeGreaterThan(5);
    for (const s of struck) expect(s.text.trim()).not.toContain(" ");
    // Every word comes from a line of the file.
    const known = new Set(WALL_LINES.flatMap((l) => l.split(" ")));
    for (const w of text.split(/\s+/).filter(Boolean)) expect(known.has(w), w).toBe(true);
  });

  it("never puts the same line twice in a row", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const order = wallRows(seed, 400).flatMap((r) => r.lines);
        for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
        for (const r of wallRows(seed, 400)) for (const p of r.parts) expect(p.text).not.toBe("");
      }),
      { numRuns: 30 },
    );
  });
});

describe("follow", () => {
  it("moves a share of the way and stops when it arrives", () => {
    const step = follow({ x: 0, y: 0 }, { x: 100, y: 0 }, 0.2);
    expect(step.point).toEqual({ x: 20, y: 0 });
    expect(step.done).toBe(false);
    expect(follow({ x: 99.8, y: 50 }, { x: 100, y: 50 }, 0.2)).toEqual({ point: { x: 100, y: 50 }, done: true });
  });

  it("always ends nearer the target, never past it", () => {
    fc.assert(
      fc.property(fc.double({ min: -2000, max: 2000, noNaN: true }), fc.double({ min: -2000, max: 2000, noNaN: true }), (a, b) => {
        const { point } = follow({ x: a, y: 0 }, { x: b, y: 0 }, 0.2);
        expect(Math.abs(point.x - b)).toBeLessThanOrEqual(Math.abs(a - b));
        expect(Math.min(a, b) - 1e-9).toBeLessThanOrEqual(point.x);
        expect(point.x).toBeLessThanOrEqual(Math.max(a, b) + 1e-9);
      }),
    );
  });
});

describe("figureAfter", () => {
  const start: FigureState = { index: 0, seen: false };

  it("has three positions: the figure starts at the second place of the prototype, then comes closer, then stays", () => {
    expect(FIGURE_POSITIONS).toBe(3);
    expect(FIGURE_PLACES).toHaveLength(FIGURE_POSITIONS);
    expect(FIGURE_PLACES[0]).toEqual({ x: 0.74, scale: 0.46 });
    expect(FIGURE_PLACES.slice(1).map((p) => p.scale)).toEqual([0.7, 1.05]);
  });

  it("stays while it is unseen, however far the light is", () => {
    expect(figureAfter(start, 2000, 200)).toEqual(start);
  });

  it("is seen once the light reaches it, and stays while the light is near", () => {
    const seen = figureAfter(start, 150, 200);
    expect(seen).toEqual({ index: 0, seen: true });
    expect(figureAfter(seen, 250, 200)).toEqual(seen);
  });

  it("comes one position closer only after it was seen and the light went away", () => {
    expect(figureAfter({ index: 0, seen: true }, 400, 200)).toEqual({ index: 1, seen: false });
    expect(figureAfter({ index: 1, seen: true }, 400, 200)).toEqual({ index: 2, seen: false });
  });

  it("stays at the last position", () => {
    expect(figureAfter({ index: 2, seen: true }, 400, 200)).toEqual({ index: 2, seen: true });
  });

  it("never skips a position", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 3000, noNaN: true }), { maxLength: 60 }), (distances) => {
        let s = start;
        for (const d of distances) {
          const next = figureAfter(s, d, 200);
          expect(next.index - s.index).toBeGreaterThanOrEqual(0);
          expect(next.index - s.index).toBeLessThanOrEqual(1);
          if (next.index > s.index) expect(s.seen).toBe(true);
          s = next;
        }
      }),
    );
  });
});

describe("inscriptionFor", () => {
  const group = (date: string, ...kinds: MomentGroup["moments"][number]["kind"][]): MomentGroup => ({
    date,
    offsetPct: 0,
    moments: kinds.map((kind) => ({ kind, date, label: kind, source: "test" })),
  });

  it("gives the year linked and the year last archived for a dead link", () => {
    const groups = [group("2017-09-20", "linked"), group("2018-08-11", "last-archived"), group("2026-12-03", "checked")];
    expect(inscriptionFor("ghost", groups)).toEqual({ linked: "2017", end: { word: "Last seen", year: "2018" } });
  });

  it("uses the year checked when the last capture is older than the link", () => {
    const groups = [group("2025-11-27", "last-archived"), group("2026-12-03", "linked", "checked")];
    expect(inscriptionFor("vampire", groups)).toEqual({ linked: "2026", end: { word: "Checked", year: "2026" } });
  });

  it("falls back to the year checked when there is no capture", () => {
    expect(inscriptionFor("vampire", [group("2019-03-12", "linked"), group("2025-01-02", "checked")])).toEqual({
      linked: "2019",
      end: { word: "Checked", year: "2025" },
    });
  });

  it("leaves out what the app does not have", () => {
    expect(inscriptionFor("zombie", [group("2025-01-02", "checked")])).toEqual({ end: { word: "Checked", year: "2025" } });
    expect(inscriptionFor("zombie", [group("2019-03-12", "linked")])).toEqual({ linked: "2019" });
    expect(inscriptionFor("ghost", [])).toBeUndefined();
  });

  it("is only for vampire, ghost and zombie links", () => {
    const groups = [group("2017-09-20", "linked"), group("2025-01-02", "checked")];
    for (const v of ["alive", "wanderer", "unknown"] as const) expect(inscriptionFor(v, groups)).toBeUndefined();
  });
});
