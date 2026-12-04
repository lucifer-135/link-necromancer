"use client";

/**
 * The landing page's one object: the featured link's page then and the same
 * address now, as two layers of one frame cut by a handle. Left of the cut is
 * the archived page on white paper; right of it is what is there today, in
 * the dark. Below 768 px the cut runs across instead, then above now.
 *
 * The control is one native range input (mouse, touch, keyboard), described
 * by the date scale under the frame. Every text is in the server HTML, then
 * before now. Until script runs the cut is set by CSS (globals.css: the
 * middle, or the dark while the intro is pending); after one movement to the
 * middle (lib/landing/intro.ts) the component sets it inline.
 */

import { useEffect, useId, useState, type CSSProperties } from "react";
import { INTRO_FROM, INTRO_TO, startIntro } from "../../lib/landing/intro";
import { wipeValueText, type WipeStory } from "../../lib/landing/story";

type IntroState = "pending" | "running" | "done";

const STOP_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/** The drawn handle's grip: two short bars, upright beside the cut on wide screens, flat on phones. */
function Grip({ className }: { className: string }) {
  return (
    <span
      data-decor
      aria-hidden="true"
      className={`flex size-11 items-center justify-center rounded-full border-2 border-ground bg-lamp peer-focus-visible:border-paper-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-lamp ${className}`}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-ground max-md:rotate-90">
        <path d="M6 3v10M10 3v10" />
      </svg>
    </span>
  );
}

export function TimeWipe({ story }: { story: WipeStory }) {
  const id = useId();
  const inputId = `${id}-cut`;
  const scaleId = `${id}-scale`;
  const headingId = `${id}-heading`;
  const [value, setValue] = useState(INTRO_TO);
  const [intro, setIntro] = useState<IntroState>("pending");
  // False until script owns the cut; the server HTML leaves it to CSS.
  const [inline, setInline] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setInline(true);
      setIntro("done");
      return undefined;
    }
    setValue(INTRO_FROM);
    setInline(true);
    setIntro("running");
    const run = startIntro({
      later: (fn, ms) => {
        const t = window.setTimeout(fn, ms);
        return () => window.clearTimeout(t);
      },
      frame: (fn) => {
        const r = window.requestAnimationFrame(fn);
        return () => window.cancelAnimationFrame(r);
      },
      set: setValue,
      end: () => {
        setIntro("done");
        unlisten();
      },
    });
    function stop() {
      setValue(run.stop());
      setIntro("done");
      unlisten();
    }
    function unlisten() {
      for (const e of STOP_EVENTS) window.removeEventListener(e, stop, true);
    }
    for (const e of STOP_EVENTS) window.addEventListener(e, stop, { capture: true, passive: true });
    return () => {
      run.stop();
      unlisten();
    };
  }, []);

  const style = inline ? ({ "--cut": `${value}%` } as CSSProperties) : undefined;

  return (
    <section aria-labelledby={headingId} className="plate flex w-full max-w-[1400px] min-w-0 flex-col gap-4 py-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg text-ink 2xl:text-xl">
          {story.heading}
        </h2>
        <p className="font-mono text-sm text-muted [overflow-wrap:anywhere]">{story.url}</p>
      </div>

      <div className="time-wipe relative" data-intro={intro} style={style}>
        <div className="relative h-[34rem] overflow-hidden border border-rule bg-ground md:h-[27rem] 2xl:h-[34rem]">
          <div
            role="group"
            aria-label={`Then: the page as archived on ${story.then.archivedOn}`}
            className="absolute inset-0 bg-paper text-paper-ink [clip-path:inset(0_0_calc(100%-var(--cut))_0)] md:[clip-path:inset(0_calc(100%-var(--cut))_0_0)]"
          >
            <div className="flex h-full flex-col md:flex-row">
              <article className="flex h-1/2 flex-col gap-3 px-5 py-5 md:h-full md:w-1/2 md:gap-4 md:px-10 md:py-9">
                {story.then.title !== undefined ? (
                  <h3 className="font-serif text-lg font-semibold text-paper-ink md:text-title 2xl:text-2xl">{story.then.title}</h3>
                ) : null}
                <p className="font-serif text-sm text-paper-ink max-md:line-clamp-5 md:text-quote 2xl:text-xl 2xl:font-normal">{story.then.text}</p>
                <p className="mt-auto text-xs text-paper-muted">Archived by the Wayback Machine on {story.then.archivedOn}</p>
              </article>
              <span
                data-decor
                aria-hidden="true"
                className="hidden w-1/2 items-start justify-end px-10 py-9 text-right font-display text-px48 text-paper-muted md:flex 2xl:text-px72"
              >
                {story.then.archivedOn}
              </span>
            </div>
          </div>

          <div
            role="group"
            aria-label={`Now: the address as checked on ${story.now.checkedOn}`}
            className="absolute inset-0 bg-ground text-ink [clip-path:inset(var(--cut)_0_0_0)] md:[clip-path:inset(0_0_0_var(--cut))]"
          >
            <div className="flex h-full flex-col md:flex-row">
              <span
                data-decor
                aria-hidden="true"
                className="hidden w-1/2 items-start px-10 py-9 font-display text-px48 text-muted md:flex 2xl:text-px72"
              >
                {story.now.checkedOn}
              </span>
              <div className="mt-auto flex h-1/2 flex-col justify-center gap-3 px-5 py-5 md:mt-0 md:h-full md:w-1/2 md:gap-5 md:px-10 md:py-9">
                <p className="text-sm text-cold md:text-base 2xl:text-xl 2xl:font-normal">{story.now.headline}</p>
                {story.now.quote !== undefined ? (
                  <p className="text-xl font-semibold text-ink [overflow-wrap:anywhere] md:text-2xl 2xl:text-display-sm">{`“${story.now.quote}”`}</p>
                ) : null}
              </div>
            </div>
          </div>

          <span
            data-decor
            aria-hidden="true"
            className="pointer-events-none absolute z-10 bg-lamp max-md:inset-x-0 max-md:top-[var(--cut)] max-md:h-0.5 max-md:-translate-y-1/2 md:inset-y-0 md:left-[var(--cut)] md:w-0.5 md:-translate-x-1/2"
          />
        </div>

        <div className="relative h-14 md:h-10" data-decor aria-hidden="true">
          <span className="absolute inset-x-0 top-1/2 h-px bg-rule" />
          <span className="absolute top-1/2 left-[var(--cut)] h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 bg-lamp max-md:hidden" />
        </div>

        <ol id={scaleId} aria-label="Dates in this link's life" className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted tabular-nums">
          {story.dates.map((d) => (
            <li key={d.kind} className={d.kind === "checked" ? "sm:ml-auto" : ""}>
              <time dateTime={d.date}>{d.label}</time>
            </li>
          ))}
        </ol>

        <label htmlFor={inputId} className="sr-only">
          Drag through time
        </label>
        <input
          id={inputId}
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(value)}
          aria-valuetext={wipeValueText(value, story)}
          aria-describedby={scaleId}
          onChange={(e) => {
            setValue(Number(e.target.value));
            setInline(true);
            setIntro("done");
          }}
          className="peer absolute inset-x-0 top-[34rem] z-20 h-14 w-full cursor-ew-resize touch-pan-y opacity-0 md:top-0 md:h-[29.5rem] 2xl:h-[36.5rem]"
        />

        <Grip className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 max-md:top-[calc(34rem+1.75rem)] max-md:left-[var(--cut)] md:top-[13.5rem] md:left-[var(--cut)] 2xl:top-[17rem]" />
      </div>
    </section>
  );
}
