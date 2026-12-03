"use client";

/**
 * The lantern's light: one dark layer with one hole of warm light, moved only
 * by transform (the `--light-x` and `--light-y` it reads). On the landing page
 * it rests beside the headline, follows a mouse or pen with a short delay and
 * moves to where a finger taps; it also moves the figure on. On the scan page
 * (`reading`) it stays still. With reduced motion it rests and nothing moves.
 * Without script the CSS rest point holds.
 */

import { useEffect, useRef } from "react";
import { figureAfter, follow, type FigureState, type Point } from "../../lib/lantern/motion";

/** Share of the way the light moves each frame: a short, soft delay. */
const SHARE = 0.16;
/** The light's reach for the figure, in px: about the clear middle of the hole. */
const REACH = 150;
/** The event the landing form sends when a scan starts. */
export const SCAN_START_EVENT = "lantern:scan";

export function LanternScene({ mode }: { mode: "landing" | "reading" }) {
  const dark = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = dark.current;
    if (el === null || mode !== "landing") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const place = (p: Point) => {
      el.style.setProperty("--light-x", `${p.x}px`);
      el.style.setProperty("--light-y", `${p.y}px`);
    };

    // Rest beside the headline, measured once.
    const headline = document.querySelector("[data-lantern-rest]");
    let rest: Point = { x: window.innerWidth * 0.74, y: window.innerHeight * 0.26 };
    if (headline !== null) {
      const r = headline.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(headline);
      const lines = [...range.getClientRects()];
      const end = lines.length > 0 ? Math.max(...lines.map((l) => l.right)) : r.right;
      rest = { x: Math.min(end + 150, window.innerWidth - 60), y: r.top + r.height / 2 };
    }
    let light = rest;
    let target = rest;
    place(light);
    if (reduce) return;

    // The figure: centres measured on load and on resize, never on pointer move.
    const svg = document.querySelector<SVGSVGElement>("svg.lantern-figure");
    const positions = svg === null ? [] : [...svg.querySelectorAll<SVGPathElement>(".figure-pos")];
    let centres: Point[] = [];
    const measure = () => {
      centres = positions.map((p) => {
        const r = p.getBoundingClientRect();
        return { x: r.left + r.width / 2 + window.scrollX, y: r.top + r.height / 2 + window.scrollY };
      });
      if (svg !== null && svg.getBoundingClientRect().width === 0) centres = [];
    };
    measure();
    let figure: FigureState = { index: 0, seen: false };
    let gone = false;
    const watchFigure = () => {
      const c = centres[figure.index];
      if (gone || c === undefined) return;
      const distance = Math.hypot(light.x - (c.x - window.scrollX), light.y - (c.y - window.scrollY));
      const next = figureAfter(figure, distance, REACH);
      if (next.index !== figure.index) {
        positions[figure.index]?.removeAttribute("data-current");
        positions[next.index]?.setAttribute("data-current", "");
      }
      figure = next;
    };

    let frame = 0;
    const tick = () => {
      const step = follow(light, target, SHARE);
      light = step.point;
      place(light);
      watchFigure();
      frame = step.done ? 0 : requestAnimationFrame(tick);
    };
    const aim = (p: Point) => {
      target = p;
      if (frame === 0) frame = requestAnimationFrame(tick);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch") aim({ x: e.clientX, y: e.clientY });
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") aim({ x: e.clientX, y: e.clientY });
    };
    const onScroll = () => watchFigure();
    const onScan = () => {
      gone = true;
      svg?.setAttribute("data-gone", "");
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", measure);
    window.addEventListener(SCAN_START_EVENT, onScan);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      window.removeEventListener(SCAN_START_EVENT, onScan);
    };
  }, [mode]);

  return (
    <div ref={dark} className="lantern-dark" data-mode={mode} aria-hidden="true">
      <div className="lantern-tint" />
    </div>
  );
}
