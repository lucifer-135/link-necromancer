/**
 * Measured link health in popular repositories, from the published census
 * (lib/landing/census.ts). The page renders it only when a real census file
 * is present; it never shows a number of its own.
 */

import { formatLongDate } from "../../lib/compare/now-statement";
import type { CensusView } from "../../lib/landing/census";

const count = (n: number) => n.toLocaleString("en-US");

export function CensusTotals({ census }: { census: CensusView }) {
  const totals = [
    { label: "Links checked", value: census.checked },
    { label: "Dead: vampire, ghost or zombie", value: census.dead },
    { label: "Vampire", value: census.vampire },
    { label: "Repositories with a dead link", value: census.reposWithDead },
  ];
  const day = formatLongDate(new Date(`${census.date}T00:00:00Z`));
  return (
    <section aria-labelledby="census-heading" className="plate -mx-4 flex flex-col gap-6 px-4 py-6">
      <h2 id="census-heading" className="font-display text-px48 text-ink">
        Links in popular repositories
      </h2>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
        {totals.map((t) => (
          <div key={t.label} className="flex flex-col-reverse gap-1">
            <dt className="text-sm text-muted">{t.label}</dt>
            <dd className="font-display text-px48 text-ink tabular-nums">{count(t.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="max-w-quote text-sm text-muted">
        Checked on <time dateTime={census.date}>{day}</time> in {census.scanned} of {census.repos} popular GitHub repositories. Unknown means the
        site blocked or did not answer, and is not counted as dead.
      </p>
    </section>
  );
}
