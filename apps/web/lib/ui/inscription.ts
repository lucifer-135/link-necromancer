/**
 * The inscription of a dead link: the year it was linked and the year it was
 * last seen in the archive, or else the year it was checked. Only from the
 * date line's moments, so it shows nothing the app does not have.
 */

import type { Verdict } from "@link-necromancer/core/pure";
import type { MomentGroup, MomentKind } from "../compare/timeline";

export interface Inscription {
  linked?: string;
  end?: { word: "Last seen" | "Checked"; year: string };
}

const DEAD: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie"]);

function lastDate(groups: MomentGroup[], kind: MomentKind): string | undefined {
  return groups
    .filter((g) => g.moments.some((m) => m.kind === kind))
    .map((g) => g.date)
    .sort()
    .at(-1);
}

export function inscriptionFor(verdict: Verdict, groups: MomentGroup[]): Inscription | undefined {
  if (!DEAD.has(verdict)) return undefined;
  const linkedDate = groups.filter((g) => g.moments.some((m) => m.kind === "linked")).map((g) => g.date).sort()[0];
  const linked = linkedDate?.slice(0, 4);
  // A capture from before the link was added says nothing about the page that was linked.
  const seenDate = lastDate(groups, "last-archived");
  const seen = seenDate !== undefined && (linkedDate === undefined || seenDate >= linkedDate) ? seenDate.slice(0, 4) : undefined;
  const checked = lastDate(groups, "checked")?.slice(0, 4);
  const end = seen !== undefined ? { word: "Last seen" as const, year: seen } : checked !== undefined ? { word: "Checked" as const, year: checked } : undefined;
  if (linked === undefined && end === undefined) return undefined;
  return { ...(linked !== undefined ? { linked } : {}), ...(end !== undefined ? { end } : {}) };
}
