/**
 * Self-hosted fonts (design, Fonts). Latin-subset woff2 files under the SIL
 * Open Font License 1.1; the licence texts sit beside them in `app/fonts/`.
 *
 * - Source Serif 4: quoted page text, the comparison sentence, the landing line.
 * - IBM Plex Sans: the tool's own text.
 *
 * Each family exposes a CSS variable; the root layout adds `fontVariables` to
 * <html> and the `--font-serif` / `--font-sans` theme tokens read them.
 */

import localFont from "next/font/local";

export const sourceSerif = localFont({
  src: [
    { path: "./fonts/SourceSerif4-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/SourceSerif4-Italic.woff2", weight: "400", style: "italic" },
    { path: "./fonts/SourceSerif4-SemiBold.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-source-serif",
  display: "swap",
  fallback: ["ui-serif", "Georgia", "Times New Roman", "serif"],
});

export const plexSans = localFont({
  src: [
    { path: "./fonts/IBMPlexSans-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/IBMPlexSans-SemiBold.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-plex-sans",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "Roboto", "sans-serif"],
});

/** Class names that define both font variables; put them on <html>. */
export const fontVariables = `${sourceSerif.variable} ${plexSans.variable}`;
