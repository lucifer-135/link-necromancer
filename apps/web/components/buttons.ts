/**
 * Button styles. Each screen has one clearly strongest button, a filled
 * white one: Scan on the landing page, Export on the scan page. Every other
 * button is quiet: an outline and no fill. All are at least 44 px high.
 */

/** The one filled button of a screen, in the lamp colour. Ground text on lamp passes 4.5:1. */
export const PRIMARY_BUTTON = "min-h-11 rounded-control bg-lamp px-4 text-sm font-semibold text-ground hover:bg-then";

/** Every other button. */
export const QUIET_BUTTON = "min-h-11 rounded-control border border-rule px-4 text-sm text-ink hover:bg-raised";

/** A link that stands alone, not inside a sentence: at least 44 px high. */
export const STANDALONE_LINK = "inline-flex min-h-11 items-center";
