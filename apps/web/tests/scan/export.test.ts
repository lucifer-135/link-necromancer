import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { formatReport, type Finding } from "@link-necromancer/core";
import { WEB_CONFIG } from "../../lib/config";
import { EXPORT_FORMATS, buildExport, exportFilename, rawFileUrl } from "../../lib/scan/export";
import type { Entry } from "../../lib/scan/state";
import { finding, occurrence } from "../helpers/scan-data";

const live = { source: "live" } as const;
const repo = { owner: "octocat", repo: "haunted-docs", ref: "main", commitSha: "abc1234def5678" };

const README = "# Docs\n\nSee [the guide](https://old-docs.example.com/guide) first.\n";
const start = README.indexOf("https://");
const URL_A = "https://old-docs.example.com/guide";

function entry(f: Finding): Entry {
  return { key: `${f.canonicalUrl}#`, finding: f, checkedAt: "2026-01-10T00:00:00.000Z", provenance: live, recall: { status: "none" }, fixes: "done" };
}

const ghost = finding({
  canonicalUrl: URL_A,
  occurrences: [occurrence({ file: "README.md", line: 3, col: start - README.lastIndexOf("\n", start), byteRange: { start, end: start + URL_A.length }, nodeRange: { start: start - 16, end: start + URL_A.length + 1 } })],
  fixes: [{ url: "https://web.archive.org/web/2019/https://old-docs.example.com/guide", confidence: 0.95, source: "snapshot-pin", autoApply: true }],
});
const alive = finding({
  canonicalUrl: "https://ok.example/",
  verdict: "alive",
  reasonCode: "ok",
  confidence: 1,
  evidence: { httpStatus: 200 },
  occurrences: [occurrence({ url: "https://ok.example/", canonicalUrl: "https://ok.example/", file: "docs/a b.md", line: 1 })],
});
const vampire = finding({
  canonicalUrl: "https://v.example/",
  verdict: "vampire",
  reasonCode: "domain-available",
  occurrences: [occurrence({ url: "https://v.example/", canonicalUrl: "https://v.example/", file: "docs/a b.md", line: 4 })],
});

const entries = new Map([alive, ghost, vampire].map((f) => [`${f.canonicalUrl}#`, entry(f)]));

describe("buildExport", () => {
  it.each(["json", "sarif", "markdown"] as const)("produces %s with core formatReport over the decided findings in ledger order", async (format) => {
    const fetchRaw = vi.fn();
    const out = await buildExport(entries, format, repo, fetchRaw, { partial: false });
    expect(await out.blob.text()).toBe(formatReport([vampire, ghost, alive], format, WEB_CONFIG));
    expect(fetchRaw).not.toHaveBeenCalled();
  });

  it("fetches only the files of findings with fixes, at the plan's commit, for the patch", async () => {
    const fetchRaw = vi.fn(async (_url: string) => new TextEncoder().encode(README));
    const out = await buildExport(entries, "patch", repo, fetchRaw, { partial: false });
    expect(fetchRaw.mock.calls.map((c) => c[0])).toEqual(["https://raw.githubusercontent.com/octocat/haunted-docs/abc1234def5678/README.md"]);
    const text = await out.blob.text();
    expect(text).toContain("--- a/README.md");
    expect(text).toContain("+See [the guide](https://web.archive.org/web/2019/https://old-docs.example.com/guide) first.");
  });

  it("lists the four formats", () => {
    expect(EXPORT_FORMATS.map((f) => f.format)).toEqual(["json", "sarif", "markdown", "patch"]);
  });

  it("runs in the browser: core only through the browser-safe entry, and no Buffer", () => {
    const source = readFileSync(fileURLToPath(new URL("../../lib/scan/export.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/from "@link-necromancer\/core"/);
    expect(source).toMatch(/from "@link-necromancer\/core\/pure"/);
    expect(source).not.toMatch(/\bBuffer\b/);
  });
});

describe("export names and raw URLs", () => {
  it("names files after the repository and commit, with partial and saved suffixes", () => {
    expect(exportFilename(repo, "json", { partial: false })).toBe("necro-octocat-haunted-docs-abc1234.json");
    expect(exportFilename(repo, "sarif", { partial: true })).toBe("necro-octocat-haunted-docs-abc1234-partial.sarif");
    expect(exportFilename(repo, "markdown", { partial: false, savedAt: "2026-01-10T08:00:00.000Z" })).toBe(
      "necro-octocat-haunted-docs-abc1234-saved-20260110.md",
    );
    expect(exportFilename(repo, "patch", { partial: true, savedAt: "2026-01-10T08:00:00.000Z" })).toBe(
      "necro-octocat-haunted-docs-abc1234-partial-saved-20260110.patch",
    );
  });

  it("encodes each path segment of a raw file URL", () => {
    expect(rawFileUrl(repo, "docs/a b#1.md")).toBe("https://raw.githubusercontent.com/octocat/haunted-docs/abc1234def5678/docs/a%20b%231.md");
  });
});
