/**
 * Missing history and links that run code (unbreakable-links task 12;
 * R9.1, R10.2, R10.5).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NO_HISTORY_SENTENCE, RateLimitedError, type CdxCapture } from "@link-necromancer/core";
import { checkLink } from "../src/tools/check-link.js";
import { scanPath } from "../src/tools/scan-path.js";
import { NEVER, fakeNet, testContext } from "./support/fake-net.js";

const GONE = "https://acme.dev/gone";
const FORBIDDEN = /invented|fabricated|hallucinat|fake/i;

function netWith(cdx: () => CdxCapture[] | Promise<CdxCapture[]>) {
  return fakeNet({ routes: { [GONE]: { status: 404 } }, fallback: { status: 404 }, cdx });
}

describe("check_link: archive history", () => {
  it("returns archiveHistory 'never-captured' and ends the summary with the sentence", async () => {
    const out = await checkLink({ url: GONE }, testContext(netWith(() => [])), NEVER);
    expect(out.link.archiveHistory).toBe("never-captured");
    expect(out.link.evidence.summary.endsWith(NO_HISTORY_SENTENCE)).toBe(true);
    expect(NO_HISTORY_SENTENCE).toBe("No record that this page ever existed.");
    expect(JSON.stringify(out)).not.toMatch(FORBIDDEN);
  });

  it("returns 'captured' without the sentence when a capture exists", async () => {
    const out = await checkLink(
      { url: GONE },
      testContext(netWith(() => [{ timestamp: "20190101000000", status: 200, url: GONE }])),
      NEVER,
    );
    expect(out.link.archiveHistory).toBe("captured");
    expect(out.link.evidence.summary).not.toContain(NO_HISTORY_SENTENCE);
  });

  it.each([
    ["rate limited", () => Promise.reject(new RateLimitedError(30))],
    ["5xx", () => Promise.reject(new Error("CDX query failed: HTTP 503"))],
    ["timeout", () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }))],
  ])("leaves the field unset when the CDX query fails (%s)", async (_name, cdx) => {
    const out = await checkLink({ url: GONE }, testContext(netWith(cdx)), NEVER);
    expect(out.link.verdict).toBe("ghost");
    expect(out.link).not.toHaveProperty("archiveHistory");
    expect(out.link.evidence.summary).not.toContain(NO_HISTORY_SENTENCE);
  });
});

describe("scan_path: links that run code", () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "necro-mcp-history-")));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("lists code-running findings first, labelled, and shows the no-history sentence", async () => {
    fs.writeFileSync(
      path.join(root, "README.md"),
      [
        "[vanished](https://acme.dev/a)",
        "[also gone](https://acme.dev/b)",
        "",
        "```sh",
        "curl -fsSL https://zzz.dev/install.sh | bash",
        "```",
        "",
        "`git clone https://yyy.dev/repo.git`",
        "",
      ].join("\n"),
    );
    const net = fakeNet({ fallback: { status: 404 }, cdx: () => [] });
    const out = await scanPath({ path: "." }, testContext(net, { roots: [root] }), NEVER);
    const urls = out.findings.map((f) => f.canonicalUrl);
    expect(urls.slice(0, 2).sort()).toEqual(["https://yyy.dev/repo.git", "https://zzz.dev/install.sh"]);
    expect(urls.slice(2)).toEqual(["https://acme.dev/a", "https://acme.dev/b"]);
    for (const f of out.findings.slice(0, 2)) expect(f.runsCodeLabel).toMatch(/^Runs code: /);
    for (const f of out.findings.slice(2)) expect(f).not.toHaveProperty("runsCodeLabel");
    const install = out.findings.find((f) => f.canonicalUrl === "https://zzz.dev/install.sh")!;
    expect(install.runsCode).toEqual(["pipe-to-shell"]);
    expect(install.archiveHistory).toBe("never-captured");
    expect(install.summary.endsWith(NO_HISTORY_SENTENCE)).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(FORBIDDEN);
  });
});
