/**
 * Self-hosted fonts (design, Fonts). Latin-subset woff2 files under the SIL
 * Open Font License 1.1; the licence texts sit beside them in `app/fonts/`.
 *
 * - Jacquard 24: the logo name, the headline, section headings, big numbers
 *   and verdict names, always at a multiple of 24 px, never bold.
 * - Atkinson Hyperlegible: all other text of the tool.
 * - IM Fell Double Pica: only the wall and the inscription of years.
 *
 * The archived page uses the browser's own default serif, so it needs no file.
 * Each family exposes a CSS variable; the root layout adds `fontVariables` to
 * <html> and the theme tokens in globals.css read them.
 */

import localFont from "next/font/local";

export const jacquard = localFont({
  src: [{ path: "./fonts/Jacquard24-Regular.woff2", weight: "400", style: "normal" }],
  variable: "--font-jacquard",
  display: "swap",
  fallback: ["ui-serif", "Georgia", "serif"],
});

export const atkinson = localFont({
  src: [
    { path: "./fonts/AtkinsonHyperlegible-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/AtkinsonHyperlegible-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-atkinson",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "Roboto", "sans-serif"],
});

export const fell = localFont({
  src: [{ path: "./fonts/IMFellDoublePica-Regular.woff2", weight: "400", style: "normal" }],
  variable: "--font-im-fell",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
});

/** Class names that define every font variable; put them on <html>. */
export const fontVariables = `${jacquard.variable} ${atkinson.variable} ${fell.variable}`;
