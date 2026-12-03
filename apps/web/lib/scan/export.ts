/**
 * Exports (Requirement 9): JSON, SARIF, Markdown and unified diff patch, all
 * produced by core `formatReport` over the decided findings in ledger order.
 * The patch needs the files' bytes, fetched from raw.githubusercontent.com at
 * the plan's commit, only for files with a finding that has fixes.
 */

import { formatReport, type ReportFormat } from "@link-necromancer/core/pure";
import type { PlanResponse } from "../api-types";
import { WEB_CONFIG } from "../config";
import { ledgerOrder } from "./selectors";
import type { Entry } from "./state";

export type RepoRef = PlanResponse["repo"];

export interface ExportOptions {
  /** The scan did not decide every target. */
  partial: boolean;
  /** Set when the data is the saved result. */
  savedAt?: string;
}

export const EXPORT_FORMATS: readonly { format: ReportFormat; label: string; extension: string; type: string }[] = [
  { format: "json", label: "JSON", extension: "json", type: "application/json" },
  { format: "sarif", label: "SARIF", extension: "sarif", type: "application/sarif+json" },
  { format: "markdown", label: "Markdown", extension: "md", type: "text/markdown" },
  { format: "patch", label: "Patch (unified diff)", extension: "patch", type: "text/x-diff" },
];

const RAW_FETCH_CONCURRENCY = 4;

function formatInfo(format: ReportFormat) {
  const info = EXPORT_FORMATS.find((f) => f.format === format);
  if (!info) throw new Error(`Unsupported export format: ${format}`);
  return info;
}

/** `necro-<owner>-<repo>-<sha7>[-partial][-saved-YYYYMMDD].<ext>` */
export function exportFilename(repo: Pick<RepoRef, "owner" | "repo" | "commitSha">, format: ReportFormat, opts: ExportOptions): string {
  const parts = [`necro-${repo.owner}-${repo.repo}-${repo.commitSha.slice(0, 7)}`];
  if (opts.partial) parts.push("partial");
  if (opts.savedAt) parts.push(`saved-${opts.savedAt.slice(0, 10).replaceAll("-", "")}`);
  return `${parts.join("-")}.${formatInfo(format).extension}`;
}

/** The raw file URL at the pinned commit, each path segment encoded. */
export function rawFileUrl(repo: Pick<RepoRef, "owner" | "repo" | "commitSha">, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `https://raw.githubusercontent.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/${repo.commitSha}/${encoded}`;
}

async function fetchFiles(
  paths: string[],
  repo: RepoRef,
  fetchRaw: (url: string) => Promise<Uint8Array>,
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  let next = 0;
  async function worker(): Promise<void> {
    while (next < paths.length) {
      const path = paths[next++];
      out.set(path, await fetchRaw(rawFileUrl(repo, path)));
    }
  }
  await Promise.all(Array.from({ length: Math.min(RAW_FETCH_CONCURRENCY, paths.length) }, worker));
  return out;
}

export async function buildExport(
  entries: Map<string, Entry> | Iterable<Entry>,
  format: ReportFormat,
  repo: RepoRef,
  fetchRaw: (url: string) => Promise<Uint8Array>,
  opts: ExportOptions,
): Promise<{ filename: string; blob: Blob }> {
  const list = entries instanceof Map ? entries.values() : entries;
  const findings = ledgerOrder(list).map((e) => e.finding);
  let fileContents: Map<string, Uint8Array> | undefined;
  if (format === "patch") {
    const paths = [...new Set(findings.filter((f) => f.fixes.length > 0).flatMap((f) => f.occurrences.map((o) => o.file)))];
    fileContents = await fetchFiles(paths, repo, fetchRaw);
  }
  const text = formatReport(findings, format, WEB_CONFIG, fileContents);
  return { filename: exportFilename(repo, format, opts), blob: new Blob([text], { type: formatInfo(format).type }) };
}
