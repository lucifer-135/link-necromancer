/**
 * The date line: proven moments in a link's life. A moment appears only when
 * its source value is present and valid; no date is estimated or defaulted.
 */

import type { Finding } from "@link-necromancer/core/pure";
import { formatLongDate } from "./now-statement";

/**
 * Where the data on screen came from. Defined here because the date line needs
 * it; `lib/compare/comparison.ts` should re-export it.
 */
export type Provenance = { source: "live" } | { source: "saved"; savedAt: string };

export type MomentKind = "linked" | "last-archived" | "domain-changed" | "checked";

export interface Moment {
  kind: MomentKind;
  /** YYYY-MM-DD, UTC */
  date: string;
  label: string;
  source: string;
}

export interface MomentGroup {
  date: string;
  moments: Moment[];
  offsetPct: number;
}

export interface TimelineInput {
  linkedAt?: Date;
  linkedCommit?: string;
  lockWrittenAt?: string;
  newestCapture?: { timestamp: string; status: number };
  finding: Finding;
  checkedAt?: string;
  provenance: Provenance;
}

export const MIN_GAP_PCT = 12;
const KIND_ORDER: readonly MomentKind[] = ["linked", "last-archived", "domain-changed", "checked"];
const CDX_TIMESTAMP = /^(\d{4})(\d{2})(\d{2})\d{0,6}$/;

function validDate(d: Date | undefined): Date | undefined {
  return d !== undefined && !Number.isNaN(d.getTime()) ? d : undefined;
}

function fromIso(s: string | undefined): Date | undefined {
  return s === undefined ? undefined : validDate(new Date(s));
}

/** A CDX timestamp (YYYYMMDDhhmmss, at least the 8 date digits) as a UTC date, or undefined when it is not a real day. */
function fromCdx(ts: string): Date | undefined {
  const m = CDX_TIMESTAMP.exec(ts);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d)
    return undefined;
  return date;
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function collectMoments(i: TimelineInput): Moment[] {
  const moments: Moment[] = [];

  const blamed = validDate(i.linkedAt);
  const locked = fromIso(i.lockWrittenAt);
  if (blamed) {
    const source = i.linkedCommit ? `git blame, commit ${i.linkedCommit.slice(0, 7)}` : "git blame";
    moments.push({ kind: "linked", date: day(blamed), label: "Linked", source });
  } else if (locked) {
    moments.push({ kind: "linked", date: day(locked), label: "Linked", source: "links.lock" });
  }

  if (i.newestCapture) {
    const d = fromCdx(i.newestCapture.timestamp);
    if (d) {
      const suffix = i.newestCapture.status === 200 ? "" : ` (status ${i.newestCapture.status})`;
      moments.push({
        kind: "last-archived",
        date: day(d),
        label: `Last archived${suffix}`,
        source: "Wayback Machine",
      });
    }
  }

  const rdap = validDate(i.finding.evidence.rdapRegistrationDate);
  if (i.finding.reRegistrationSignal && rdap) {
    moments.push({
      kind: "domain-changed",
      date: day(rdap),
      label: "Domain changed hands",
      source: "RDAP registration date",
    });
  }

  const checked = fromIso(i.checkedAt);
  if (checked) {
    const label = i.provenance.source === "live" ? "Today" : `Checked ${formatLongDate(checked)}`;
    moments.push({ kind: "checked", date: day(checked), label, source: "Link Necromancer check" });
  }
  return moments;
}

/** Offsets proportional to time, then spread so neighbours are at least 12% apart, within 0–100. */
function offsets(dates: string[]): number[] {
  const n = dates.length;
  if (n === 0) return [];
  if (n === 1) return [0];
  if ((n - 1) * MIN_GAP_PCT > 100) return dates.map((_, k) => (k * 100) / (n - 1));
  const t0 = dayMs(dates[0]);
  const span = dayMs(dates[n - 1]) - t0;
  const out = dates.map((d) => ((dayMs(d) - t0) / span) * 100);
  for (let k = 1; k < n; k++) out[k] = Math.max(out[k], out[k - 1] + MIN_GAP_PCT);
  out[n - 1] = Math.min(out[n - 1], 100);
  for (let k = n - 2; k >= 0; k--) out[k] = Math.min(out[k], out[k + 1] - MIN_GAP_PCT);
  out[0] = Math.max(out[0], 0);
  return out;
}

export function buildTimeline(i: TimelineInput): MomentGroup[] {
  const moments = collectMoments(i).sort(
    (a, b) =>
      a.date.localeCompare(b.date) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
  const groups: { date: string; moments: Moment[] }[] = [];
  for (const m of moments) {
    const last = groups[groups.length - 1];
    if (last && last.date === m.date) last.moments.push(m);
    else groups.push({ date: m.date, moments: [m] });
  }
  const offs = offsets(groups.map((g) => g.date));
  return groups.map((g, k) => ({ ...g, offsetPct: offs[k] }));
}
