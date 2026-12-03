/**
 * Landing page (Requirement 1): the name, the pitch, one saved then-and-now
 * comparison from the demo repository, and the repository form. Rendered on
 * the server, so the comparison is in the first HTML and needs no script;
 * only the rendered markup reaches the browser, never the saved file.
 *
 * Dynamic on every request: the CSP nonce from proxy.ts must reach Next's
 * scripts, and the scans-off state is read from the environment at run time.
 */

import { redirect } from "next/navigation";
import { ComparisonView } from "../components/Comparison";
import { RepoForm } from "../components/RepoForm";
import savedScan from "../demo/saved-scan.json";
import { parseRepoName, parseRepoUrl } from "../lib/repo-url";
import { loadFeatured, savedLine, validateSavedScan } from "../lib/scan/demo";
import { loadServerConfig } from "../lib/server-config";

export const dynamic = "force-dynamic";

const PITCH = "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.";

const SAVED = validateSavedScan(savedScan);
const FEATURED = loadFeatured(SAVED);
const SAVED_LINE = savedLine(SAVED);
const DEMO_HREF = `/scan/${encodeURIComponent(SAVED.plan.repo.owner)}/${encodeURIComponent(SAVED.plan.repo.repo)}`;

const LINK = "text-ink underline decoration-rule underline-offset-2 hover:decoration-ink";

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

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-4 md:px-8">
      <main className="flex flex-1 flex-col gap-8 py-12 md:py-16">
        <header className="flex max-w-quote flex-col gap-3">
          <h1 className="text-xl text-ink">Link Necromancer</h1>
          <p className="font-serif text-quote text-ink">{PITCH}</p>
        </header>

        <div className="flex flex-col gap-3">
          <div className="border border-rule">
            <ComparisonView comparison={FEATURED} />
          </div>
          <p className="max-w-quote text-sm text-muted">
            {SAVED_LINE}.{" "}
            <a href={DEMO_HREF} className={LINK}>
              Open the full demo scan
            </a>
          </p>
        </div>

        <div className="max-w-2xl">
          <RepoForm
            scansEnabled={config.ok}
            {...(config.ok ? {} : { message: config.message })}
            {...(prefill !== undefined ? { defaultValue: prefill } : {})}
          />
        </div>
      </main>

      <footer className="border-t border-rule py-6 text-xs text-muted">
        Link Necromancer is open source under the Apache-2.0 licence.
        {sourceRepo !== undefined ? (
          <>
            {" "}
            <a href={`https://github.com/${sourceRepo}`} rel="noopener noreferrer" className={LINK}>
              Read the source on GitHub
            </a>
            .
          </>
        ) : null}
      </footer>
    </div>
  );
}
