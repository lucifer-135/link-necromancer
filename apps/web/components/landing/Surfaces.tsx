/**
 * "Use it where your links are": the command line, the GitHub Action, and the
 * MCP server with the Kiro Power, each in one sentence taken from
 * .kiro/steering/product.md and the package READMEs. Each names its folder,
 * linked into the source repository only when NEXT_PUBLIC_ACTION_REPO is set.
 */

import type { ReactNode } from "react";

const LINK = "inline-flex min-h-11 items-center font-mono text-sm text-link-night underline decoration-link-night underline-offset-2 hover:decoration-2";

interface Surface {
  name: string;
  folders: string[];
  sentence: ReactNode;
}

const SURFACES: readonly Surface[] = [
  {
    name: "Command line",
    folders: ["packages/cli"],
    sentence: (
      <>
        <code className="font-mono text-sm text-ink">necro scan</code> finds every http(s) link in the files you point it at and gives each one a
        verdict with evidence.
      </>
    ),
  },
  {
    name: "GitHub Action",
    folders: ["packages/action"],
    sentence: (
      <>
        In <code className="font-mono text-sm">pr</code> mode it checks the lines a pull request adds or changes; in{" "}
        <code className="font-mono text-sm">patrol</code> mode it runs on a schedule, applies the fixes that are safe and opens one pull request.
      </>
    ),
  },
  {
    name: "MCP server and Kiro Power",
    folders: ["packages/mcp", "powers/link-necromancer"],
    sentence: (
      <>
        For AI agents that cite sources: the tools <code className="font-mono text-sm">check_link</code>,{" "}
        <code className="font-mono text-sm">resurrect_link</code>, <code className="font-mono text-sm">seance</code> and{" "}
        <code className="font-mono text-sm">scan_path</code>, and a Kiro Power with a verify-sources skill.
      </>
    ),
  },
];

function Folder({ folder, sourceRepo }: { folder: string; sourceRepo: string | undefined }) {
  if (sourceRepo === undefined) return <span className="inline-flex min-h-11 items-center font-mono text-sm text-muted">{folder}</span>;
  return (
    <a href={`https://github.com/${sourceRepo}/tree/HEAD/${folder}`} rel="noopener noreferrer" className={LINK}>
      {folder}
    </a>
  );
}

export function Surfaces({ sourceRepo }: { sourceRepo: string | undefined }) {
  return (
    <section aria-labelledby="surfaces-heading" className="plate -mx-4 flex flex-col gap-6 px-4 py-6">
      <h2 id="surfaces-heading" className="font-display text-px48 text-ink">
        Use it where your links are
      </h2>
      <ul className="flex max-w-quote flex-col gap-6 border-l border-rule pl-6">
        {SURFACES.map((s) => (
          <li key={s.name} className="flex flex-col gap-1">
            <h3 className="text-lg font-semibold text-ink">{s.name}</h3>
            <p className="text-base text-ink">{s.sentence}</p>
            <p className="flex flex-wrap gap-x-4">
              {s.folders.map((f) => (
                <Folder key={f} folder={f} sourceRepo={sourceRepo} />
              ))}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
