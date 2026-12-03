"use client";

/**
 * How to keep checking a repository: the GitHub Action workflow as a
 * copyable snippet (Requirement 9.4). The web app itself never opens pull
 * requests. `CopyButton` is shared by every "Copy" control on the screen.
 */

import { useId, useState } from "react";
import { parseRepoName } from "../lib/repo-url";

export interface CopyButtonProps {
  text: string;
  /** What is copied, for screen readers ("the link", "the workflow"). */
  label?: string;
  className?: string;
}

export function CopyButton({ text, label = "the text", className = "" }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      onBlur={() => setCopied(false)}
      className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control border border-rule px-3 text-sm text-ink hover:bg-raised ${className}`}
    >
      {copied ? "Copied" : "Copy"}
      <span className="sr-only"> {label}</span>
    </button>
  );
}

/** The workflow file. `pr` on pull requests, `patrol` on the weekly schedule. */
export function workflowSnippet(actionRepo: string): string {
  return [
    "name: Links",
    "on:",
    "  pull_request:",
    "  schedule:",
    '    - cron: "0 6 * * 1"',
    "permissions:",
    "  contents: write",
    "  pull-requests: write",
    "  security-events: write",
    "jobs:",
    "  links:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          fetch-depth: 0",
    `      - uses: ${actionRepo}/packages/action@v1`,
    "        with:",
    "          mode: ${{ github.event_name == 'pull_request' && 'pr' || 'patrol' }}",
    "",
  ].join("\n");
}

export interface ActionInstallProps {
  /**
   * owner/repo of the repository that publishes the Action. Defaults to
   * NEXT_PUBLIC_ACTION_REPO. Without a valid value the snippet shows a
   * placeholder: a built-in name could be registered by anyone, and every
   * reader who copied the line would run that account's code.
   */
  actionRepo?: string;
}

export const ACTION_REPO_PLACEHOLDER = "<owner>/<repo>";

/** `owner/repo` when the value follows GitHub's owner and repository name rules; otherwise undefined. */
export const actionRepoFrom = parseRepoName;

export function ActionInstall({ actionRepo = process.env.NEXT_PUBLIC_ACTION_REPO }: ActionInstallProps) {
  const headingId = useId();
  const repo = actionRepoFrom(actionRepo);
  const snippet = workflowSnippet(repo ?? ACTION_REPO_PLACEHOLDER);
  return (
    <section aria-labelledby={headingId} className="border-t border-rule px-4 py-6">
      <h2 id={headingId} className="text-base font-semibold text-ink">
        Keep checking with the GitHub Action
      </h2>
      <p className="mt-2 max-w-quote text-sm text-muted">
        Save this as <code className="font-mono text-ink">.github/workflows/links.yml</code>. It checks the lines each change
        touches, and once a week it scans every link and proposes fixes.
      </p>
      {repo === undefined ? (
        <p className="mt-2 max-w-quote text-sm text-ink">
          Replace <code className="font-mono">{ACTION_REPO_PLACEHOLDER}</code> with the GitHub repository that publishes the Link
          Necromancer Action.
        </p>
      ) : null}
      <div className="mt-4 flex items-start gap-2">
        <pre className="min-w-0 flex-1 overflow-x-auto border border-rule bg-panel p-4 font-mono text-sm text-ink">
          <code>{snippet}</code>
        </pre>
        {repo === undefined ? null : <CopyButton text={snippet} label="the workflow" />}
      </div>
    </section>
  );
}
