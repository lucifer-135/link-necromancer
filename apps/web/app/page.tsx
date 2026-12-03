/**
 * Landing page (Requirement 1). The pitch as the headline and the line after
 * it, the repository form, then the one object: the featured link's page
 * then beside the same address now, dragged through time (TimeWipe). After
 * it, the four verdicts, the repair, where to use it, and the census totals
 * when a published census is present. Rendered on the server, so every text
 * is in the first HTML; only the rendered markup reaches the browser, never
 * the saved files.
 *
 * Dynamic on every request: the CSP nonce from proxy.ts must reach Next's
 * scripts, and the scans-off state and the census file are read at run time.
 */

import { join } from "node:path";
import { redirect } from "next/navigation";
import { STANDALONE_LINK } from "../components/buttons";
import { VerdictIcon } from "../components/icons/VerdictIcon";
import { CensusTotals } from "../components/landing/CensusTotals";
import { RepairDiff } from "../components/landing/RepairDiff";
import { Surfaces } from "../components/landing/Surfaces";
import { TimeWipe } from "../components/landing/TimeWipe";
import { VerdictGuide } from "../components/landing/VerdictGuide";
import { RepoForm } from "../components/RepoForm";
import featuredLink from "../demo/featured.json";
import savedScan from "../demo/saved-scan.json";
import { forLanding } from "../lib/compare/comparison";
import { loadCensus } from "../lib/landing/census";
import { featuredRepair, wipeStory } from "../lib/landing/story";
import { parseRepoName, parseRepoUrl } from "../lib/repo-url";
import { loadFeaturedLink, validateFeatured } from "../lib/scan/demo";
import { loadServerConfig } from "../lib/server-config";

export const dynamic = "force-dynamic";

/** The pitch, word for word: the headline, then the rest of it. */
const HEADLINE = "Links die quietly.";
const PITCH_REST = "Link Necromancer shows what the page said when you linked it, and brings it back.";

const FEATURED_LINK = validateFeatured(featuredLink);
const STORY = wipeStory(FEATURED_LINK, forLanding(loadFeaturedLink(FEATURED_LINK)));
const REPAIR = featuredRepair(FEATURED_LINK);
const DEMO_HREF = `/scan/${encodeURIComponent(savedScan.plan.repo.owner)}/${encodeURIComponent(savedScan.plan.repo.repo)}`;

/** The repository offered under the field as "Try it on". */
const TRY_REPO = "kirodotdev/Kiro";

const NAV_LINK = `${STANDALONE_LINK} text-sm text-link-night underline decoration-link-night underline-offset-4 hover:decoration-2`;
const FOOT_LINK = `${STANDALONE_LINK} text-link-night underline decoration-link-night underline-offset-2 hover:decoration-2`;

/** The scan page for a submitted value, or undefined when it is not a repository URL. */
function scanPathFor(value: string): string | undefined {
  try {
    const { owner, repo } = parseRepoUrl(value);
    return `/scan/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  } catch {
    return undefined;
  }
}

type SearchParams = Record<string, string | string[] | undefined>;

export default async function Home({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  // Without JavaScript the form submits here as ?repoUrl=; a valid value goes straight to its scan.
  const submitted = typeof params.repoUrl === "string" ? params.repoUrl.slice(0, 2048) : undefined;
  const path = submitted === undefined ? undefined : scanPathFor(submitted);
  if (path !== undefined) redirect(path);
  // ?edit= comes back from a scan page ("Edit the URL") and only fills the field.
  const edit = typeof params.edit === "string" ? params.edit.slice(0, 2048) : undefined;
  const prefill = submitted ?? edit;

  const config = loadServerConfig(process.env);
  const sourceRepo = parseRepoName(process.env.NEXT_PUBLIC_ACTION_REPO);
  const census = loadCensus(join(process.cwd(), "demo", "census.json"));

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-4 md:px-8">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-5">
        <p className="flex items-center gap-2 font-semibold text-ink">
          <VerdictIcon verdict="vampire" size={22} className="text-vampire" />
          Link Necromancer
        </p>
        <nav aria-label="Site" className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <a href={DEMO_HREF} className={NAV_LINK}>
            Open the demo scan
          </a>
          {sourceRepo !== undefined ? (
            <a href={`https://github.com/${sourceRepo}`} rel="noopener noreferrer" className={NAV_LINK}>
              Source on GitHub
            </a>
          ) : null}
        </nav>
      </header>

      <main className="flex flex-1 flex-col gap-24 pt-4 pb-24 md:pt-6">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-4">
            <h1 className="text-display font-semibold text-ink underline decoration-link-night decoration-[6px] underline-offset-[12px] max-md:text-display-sm max-md:decoration-4 max-md:underline-offset-8">
              {HEADLINE}
            </h1>
            <p className="max-w-quote text-lg font-normal text-ink">{PITCH_REST}</p>
          </div>
          <div className="max-w-2xl">
            <RepoForm
              scansEnabled={config.ok}
              tryRepo={TRY_REPO}
              demoHref={DEMO_HREF}
              {...(config.ok ? {} : { message: config.message })}
              {...(prefill !== undefined ? { defaultValue: prefill } : {})}
            />
          </div>
          <TimeWipe story={STORY} />
        </div>

        <VerdictGuide />
        {REPAIR !== undefined ? <RepairDiff repair={REPAIR} /> : null}
        <Surfaces sourceRepo={sourceRepo} />
        {census !== undefined ? <CensusTotals census={census} /> : null}
      </main>

      <footer className="border-t border-rule py-4 text-sm text-muted">
        Link Necromancer is open source under the Apache-2.0 licence.
        {sourceRepo !== undefined ? (
          <>
            {" "}
            <a href={`https://github.com/${sourceRepo}`} rel="noopener noreferrer" className={FOOT_LINK}>
              Read the source on GitHub
            </a>
            .
          </>
        ) : null}
      </footer>
    </div>
  );
}
