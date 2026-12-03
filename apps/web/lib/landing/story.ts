/**
 * What the landing page's time wipe and repair show for the featured link
 * (demo/featured.json): the archived page as a page (title, about 60 words,
 * archive date), what is at the address now, the dates on the scale, and the
 * two-line repair. Pure; built on the server from the saved data.
 */

import type { FixCandidate } from "@link-necromancer/core/pure";
import type { Comparison } from "../compare/comparison";
import { excerptRuns } from "../compare/excerpt";
import { formatLongDate } from "../compare/now-statement";
import type { FeaturedLink } from "../scan/demo";
import { featuredHeading } from "../scan/demo";
import { decodeFinding } from "../wire";

export interface WipeDate {
  kind: "linked" | "archived" | "checked";
  /** YYYY-MM-DD, UTC */
  date: string;
  label: string;
}

export interface WipeStory {
  /** "A popular interview guide on GitHub linked this page on 20 September 2017." */
  heading: string;
  /** The address as written in the file; shown as plain text. */
  url: string;
  then: { title?: string; text: string; archivedOn: string };
  now: { headline: string; quote?: string; checkedOn: string };
  dates: WipeDate[];
}

/** Words of archived text the white page shows. */
export const WIPE_WORDS = 60;

function validDate(iso: string | undefined): Date | undefined {
  if (iso === undefined) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function dateOf(kind: WipeDate["kind"], word: string, d: Date): WipeDate {
  return { kind, date: d.toISOString().slice(0, 10), label: `${word} ${formatLongDate(d)}` };
}

function linkedAt(link: FeaturedLink): Date | undefined {
  const target = link.plan.targets.find((t) => t.key === link.key);
  const times = [target?.linkedAt, ...link.plan.occurrences.map((o) => o.linkedAt)]
    .map((s) => validDate(s ?? undefined))
    .filter((d): d is Date => d !== undefined);
  return times.sort((a, b) => a.getTime() - b.getTime())[0];
}

function archiveTitle(link: FeaturedLink): string | undefined {
  const fromRecall = link.recall?.seance?.ran ? link.recall.seance.evidence?.archiveTitle : undefined;
  const title = (fromRecall ?? link.finding.evidence.seance?.archiveTitle)?.trim();
  return title === undefined || title === "" ? undefined : title;
}

/** Throws when the featured link has no archived text: the wipe would have nothing to show then. */
export function wipeStory(link: FeaturedLink, c: Comparison, words = WIPE_WORDS): WipeStory {
  if (c.then.kind !== "text") throw new Error("The featured link has no archived text for the landing wipe");
  const excerpt = excerptRuns([{ text: c.then.text.trim(), change: "same" }], words);
  const text = excerpt.runs.map((r) => r.text).join("") + (excerpt.cut ? "…" : "");
  const archived = validDate(c.then.capturedAt);
  const checked = validDate(link.checkedAt);
  if (archived === undefined || checked === undefined) throw new Error("The featured link has no archive or check date");

  const linked = linkedAt(link);
  const dates = [
    ...(linked !== undefined ? [dateOf("linked", "Linked", linked)] : []),
    dateOf("archived", "Archived", archived),
    dateOf("checked", "Checked", checked),
  ];
  const title = archiveTitle(link);
  const quote = c.now.statement.quote;
  return {
    heading: featuredHeading(link),
    url: c.header.url,
    then: { ...(title !== undefined ? { title } : {}), text, archivedOn: formatLongDate(archived) },
    now: { headline: c.now.statement.headline, ...(quote !== undefined ? { quote } : {}), checkedOn: formatLongDate(checked) },
    dates,
  };
}

/** The range input's aria-valuetext: which date each part of the frame shows. */
export function wipeValueText(value: number, story: Pick<WipeStory, "then" | "now">): string {
  const v = Math.min(100, Math.max(0, Math.round(value)));
  if (v === 100) return `The page as archived on ${story.then.archivedOn}`;
  if (v === 0) return `The address as checked on ${story.now.checkedOn}`;
  return `Left ${v}%: the page on ${story.then.archivedOn}. Right ${100 - v}%: the address on ${story.now.checkedOn}`;
}

export interface Repair {
  /** The address as written in the file. */
  removed: string;
  /** The fix whose URL takes its place; the patcher changes only that byte range. */
  fix: FixCandidate;
}

const CDX_TIMESTAMP = /^\d{14}$/;
/** Core's snapshot-pin confidence (packages/core/src/resurrect/snapshot-pin.ts). */
const SNAPSHOT_PIN_CONFIDENCE = 0.9;

/**
 * The repair for the featured link: the finding's own first replacing fix,
 * or for a hijacked page the snapshot pin core's resurrection gives it (the
 * séance's capture, which was checked not to be spam), at most the finding's
 * confidence. Undefined when neither exists.
 */
export function featuredRepair(link: FeaturedLink): Repair | undefined {
  const finding = decodeFinding(link.finding);
  const removed = link.plan.occurrences[0]?.url ?? finding.canonicalUrl;
  const own = finding.fixes.find((f) => f.source !== "unlink" && f.url !== "");
  if (own !== undefined) return { removed, fix: own };
  const ts = finding.evidence.seance?.snapshotTimestamp;
  if (finding.reasonCode !== "page-hijacked" || ts === undefined || !CDX_TIMESTAMP.test(ts)) return undefined;
  const base = `https://web.archive.org/web/${ts}/${finding.canonicalUrl}`;
  const url = finding.fragment && !base.includes("#") ? `${base}#${finding.fragment}` : base;
  return { removed, fix: { url, confidence: Math.min(SNAPSHOT_PIN_CONFIDENCE, finding.confidence), source: "snapshot-pin", autoApply: true } };
}
