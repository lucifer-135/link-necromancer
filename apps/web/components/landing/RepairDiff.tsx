/**
 * "It writes the repair": the featured link's fix as a two-line diff, the
 * address as written removed and the archived copy added. Both are text,
 * never links: the old address belongs to someone else now.
 */

import type { Repair } from "../../lib/landing/story";

export function RepairDiff({ repair }: { repair: Repair }) {
  return (
    <section aria-labelledby="repair-heading" className="plate -mx-4 flex flex-col gap-4 px-4 py-6">
      <h2 id="repair-heading" className="font-display text-px48 text-ink">
        It writes the repair
      </h2>
      <div className="flex max-w-4xl flex-col border border-rule bg-panel py-3 font-mono text-sm">
        <p className="px-4 py-1">
          <span className="sr-only">Removed: </span>
          <del className="flex gap-3 bg-gone-bg px-2 py-1 text-gone no-underline">
            <span aria-hidden="true">-</span> <span className="min-w-0 [overflow-wrap:anywhere]">{repair.removed}</span>
          </del>
        </p>
        <p className="px-4 py-1">
          <span className="sr-only">Added: </span>
          <ins className="flex gap-3 bg-new-bg px-2 py-1 text-cold no-underline">
            <span aria-hidden="true">+</span> <span className="min-w-0 [overflow-wrap:anywhere]">{repair.fix.url}</span>
          </ins>
        </p>
      </div>
      <p className="text-lg text-ink">Nothing else in the file changes.</p>
    </section>
  );
}
