/**
 * Landing page (Requirement 1). The first screen is the approved picture:
 * the pitch as the headline and the line after it, the repository form and
 * one row of the six verdict icons, in front of the wall with the figure at
 * its right. Then the one object: the featured link's page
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
import { LanternMark } from "../components/icons/LanternMark";
import { VERDICT_WORDS, VerdictIcon } from "../components/icons/VerdictIcon";
import { Figure } from "../components/lantern/Figure";
import { LanternScene } from "../components/lantern/LanternScene";
import { Wall } from "../components/lantern/Wall";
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

/** The pitch, word for word: the headline "Links die quietly." (set on two lines in the markup), then the rest of it. */
const PITCH_REST =
  "Link Necromancer shows what the page said when you linked it, and brings it back.";

const FEATURED_LINK = validateFeatured(featuredLink);
const STORY = wipeStory(FEATURED_LINK, forLanding(loadFeaturedLink(FEATURED_LINK)));
const REPAIR = featuredRepair(FEATURED_LINK);
const DEMO_HREF = `/scan/${encodeURIComponent(savedScan.plan.repo.owner)}/${encodeURIComponent(savedScan.plan.repo.repo)}`;

/** The repository offered under the field as "Try it on". */
const TRY_REPO = "kirodotdev/Kiro";

const NAV_LINK = `${STANDALONE_LINK} ground-text text-lg font-normal text-ink underline decoration-rule underline-offset-4 hover:decoration-ink`;
const FOOT_LINK = `${STANDALONE_LINK} text-link-night underline decoration-link-night underline-offset-2 hover:decoration-2`;

/** The verdicts in the row that ends the first screen, in the prototype's order. */
const VERDICT_ROW = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"] as const;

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
    <>
      <Wall mode="landing" />
      <LanternScene mode="landing" />
      {/* The page box spans the screen, so the figure's places are shares of the screen's width, measured from the page's top. */}
      <div className="relative flex min-h-dvh w-full flex-col px-[clamp(20px,7vw,110px)]">
        <Figure />
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pt-10 short:pt-6">
          <p className="flex items-center gap-3 font-display text-px24 text-ink">
            <LanternMark size={48} />
            Link Necromancer
          </p>
          <nav aria-label="Site" className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <a href={DEMO_HREF} className={NAV_LINK}>
              Open the demo scan
            </a>
            {sourceRepo !== undefined ? (
              <a
                href={`https://github.com/${sourceRepo}`}
                rel="noopener noreferrer"
                className={NAV_LINK}
              >
                Source on GitHub
              </a>
            ) : null}
          </nav>
        </header>

        <main className="flex flex-1 flex-col pb-24">
          {/*
           * The first screen, as in the picture: no plates, the wall's mask makes it faint under the text.
           * With the 88 px header it is at least 100svh minus 72 px high, so the next section shows its first line.
           */}
          <div className="flex min-h-[calc(100svh-160px)] flex-col pb-10 short:pb-6" data-first-screen="">
            <h1 className="mt-[60px] font-display text-px72 leading-[0.95] text-ink underline decoration-lamp decoration-[3px] underline-offset-[6px] [text-decoration-skip-ink:auto] short:mt-6 md:text-px120 md:decoration-[5px] md:underline-offset-[10px] hero:text-px168 hero:decoration-[7px] hero:underline-offset-[14px]">
              Links die<br />quietly.
            </h1>
            <p className="mt-11 max-w-[32em] text-xl leading-[1.4] font-normal text-ink ground-text short:mt-6">{PITCH_REST}</p>
            <div className="mt-[30px] short:mt-5">
              <RepoForm
                scansEnabled={config.ok}
                tryRepo={TRY_REPO}
                demoHref={DEMO_HREF}
                {...(config.ok ? {} : { message: config.message })}
                {...(prefill !== undefined ? { defaultValue: prefill } : {})}
              />
            </div>
            <ul
              aria-label="Verdicts"
              className="mt-20 flex flex-wrap gap-x-[clamp(16px,2vw,44px)] gap-y-4 short:mt-8"
            >
              {VERDICT_ROW.map((v) => (
                <li key={v} className="ground-text flex items-center gap-3 text-lg font-bold text-ink">
                  <VerdictIcon verdict={v} size={72} />
                  {VERDICT_WORDS[v]}
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-24">
            <TimeWipe story={STORY} />
            <VerdictGuide />
            {REPAIR !== undefined ? <RepairDiff repair={REPAIR} /> : null}
            <Surfaces sourceRepo={sourceRepo} />
            {census !== undefined ? <CensusTotals census={census} /> : null}
          </div>
        </main>

        <footer className="plate border-t border-rule py-4 text-sm text-muted">
          Link Necromancer is open source under the Apache-2.0 licence.
          {sourceRepo !== undefined ? (
            <>
              {" "}
              <a
                href={`https://github.com/${sourceRepo}`}
                rel="noopener noreferrer"
                className={FOOT_LINK}
              >
                Read the source on GitHub
              </a>
              .
            </>
          ) : null}
        </footer>
      </div>
    </>
  );
}
