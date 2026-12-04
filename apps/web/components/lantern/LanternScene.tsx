"use client";

/**
 * The lantern's light: one dark layer with one hole of warm light, moved only
 * by transform (the `--light-x` and `--light-y` it reads). On the landing page
 * it rests beside the headline, follows a mouse or pen with a short delay and
 * moves to where a finger taps; it also moves the figure, and its eyes, on. On the scan page
 * (`reading`) it stays still. With reduced motion it rests and nothing moves.
 * Without script the CSS rest point holds.
 */

import { useEffect, useRef } from "react";
import { figureAfter, follow, type FigureState, type Point } from "../../lib/lantern/motion";

/** Share of the way the light moves each frame: a short, soft delay. */
const SHARE = 0.16;
/** The light's reach for the figure, in px: the prototype's. */
const REACH = 330;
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

    // Rest where the prototype rests: right of the headline, a little above the middle.
    const rest: Point = { x: window.innerWidth * 0.72, y: window.innerHeight * 0.42 };
    let light = rest;
    let target = rest;
    place(light);
    if (reduce) return;

    // The figure: centres measured on load and on resize, never on pointer move.
    const figureBox = document.querySelector<HTMLElement>(".lantern-figure");
    const positions = figureBox === null ? [] : [...figureBox.querySelectorAll<SVGSVGElement>(".figure-pos")];
    // The eyes are in a layer of their own and move with the body of the same place.
    const eyeBox = document.querySelector<HTMLElement>(".lantern-eyes");
    const eyes = eyeBox === null ? [] : [...eyeBox.querySelectorAll<SVGSVGElement>(".eye-pos")];
    const setCurrent = (index: number, on: boolean) => {
      for (const el of [positions[index], eyes[index]]) {
        if (on) el?.setAttribute("data-current", "");
        else el?.removeAttribute("data-current");
      }
    };
    let centres: Point[] = [];
    const measure = () => {
      centres = positions.map((p) => {
        const r = p.getBoundingClientRect();
        return { x: r.left + r.width / 2 + window.scrollX, y: r.top + r.height / 2 + window.scrollY };
      });
      if (figureBox !== null && figureBox.getBoundingClientRect().width === 0) centres = [];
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
        setCurrent(figure.index, false);
        setCurrent(next.index, true);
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
      figureBox?.setAttribute("data-gone", "");
      eyeBox?.setAttribute("data-gone", "");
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
