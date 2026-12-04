/**
 * The scan page for one public GitHub repository. The server checks the
 * name and the configuration; the scan itself runs in the browser
 * (components/ScanScreen.tsx). Dynamic on every request so the CSP nonce
 * reaches Next's scripts.
 */

import type { Metadata } from "next";
import { LanternScene } from "../../../../components/lantern/LanternScene";
import { Wall } from "../../../../components/lantern/Wall";
import { ScanScreen } from "../../../../components/ScanScreen";
import savedScan from "../../../../demo/saved-scan.json";
import { formatRepoUrl, parseRepoUrl, type RepoRef } from "../../../../lib/repo-url";
import { isDemoRepo } from "../../../../lib/scan/demo";
import { loadServerConfig } from "../../../../lib/server-config";

export const dynamic = "force-dynamic";

type Params = { owner: string; repo: string };
type SearchParams = Record<string, string | string[] | undefined>;

/** The saved result's repository; its scan page falls back on the saved data. */
const SAVED_REPO = savedScan.plan.repo;
const DEMO_PATH = `/scan/${encodeURIComponent(SAVED_REPO.owner)}/${encodeURIComponent(SAVED_REPO.repo)}`;

function repoFrom(params: Params): RepoRef | undefined {
  try {
    const ref = parseRepoUrl(formatRepoUrl(params));
    return ref.owner === params.owner && ref.repo === params.repo ? ref : undefined;
  } catch {
    return undefined;
  }
}

function searchString(params: SearchParams): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === "string") out.set(k, v);
    else if (Array.isArray(v) && v[0] !== undefined) out.set(k, v[0]);
  }
  return out.toString();
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const ref = repoFrom(await params);
  return { title: ref ? `${ref.owner}/${ref.repo} · Link Necromancer` : "Link Necromancer" };
}

export default async function ScanPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<SearchParams> }) {
  const raw = await params;
  const ref = repoFrom(raw);
  if (!ref) {
    const edit = `/?edit=${encodeURIComponent(`https://github.com/${raw.owner}/${raw.repo}`)}`;
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-quote flex-col gap-4 px-4 py-12">
        <a href="/" className="text-sm font-semibold text-ink underline decoration-rule underline-offset-2 hover:decoration-ink">
          Link Necromancer
        </a>
        <h1 className="text-xl text-ink">This address does not name a GitHub repository.</h1>
        <p className="text-base text-muted">
          A scan page looks like /scan/owner/repo, with the owner and the repository name as GitHub writes them.{" "}
          <a href={edit} className="text-ink underline decoration-rule underline-offset-2 hover:decoration-ink">
            Edit the URL
          </a>
          .
        </p>
      </main>
    );
  }

  const config = loadServerConfig(process.env);
  const demo =
    isDemoRepo(ref.owner, ref.repo, process.env.NEXT_PUBLIC_DEMO_REPO) || isDemoRepo(ref.owner, ref.repo, `${SAVED_REPO.owner}/${SAVED_REPO.repo}`);

  return (
    <>
      <Wall mode="reading" />
      <LanternScene mode="reading" />
      <ScanScreen
      owner={ref.owner}
      repo={ref.repo}
      scansEnabled={config.ok}
      {...(config.ok ? {} : { message: config.message })}
      demo={demo}
      demoPath={DEMO_PATH}
      initialSearch={searchString(await searchParams)}
      />
    </>
  );
}
