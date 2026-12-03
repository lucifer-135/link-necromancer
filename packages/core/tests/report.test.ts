/**
 * Tests for src/report/: JSON, SARIF 2.1.0 and Markdown formatters,
 * formatReport dispatch and shouldFail.
 */

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import {
  formatJson,
  formatMarkdown,
  formatReport,
  formatSarif,
  ruleIdFor,
  shouldFail,
} from "../src/report/index.js";
import { baselineFrom, fingerprint } from "../src/node/baseline.js";
import { NecroError } from "../src/config.js";
import type { NecroConfig } from "../src/config.js";
import type { Finding, Occurrence } from "../src/types.js";
import type { ReasonCode, Verdict } from "../src/verdicts.js";
import { REASON_CODE_VERDICT } from "../src/verdicts.js";

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

// ── Factories ───────────────────────────────────────────────────────────────

function occurrence(overrides: Partial<Occurrence> = {}): Occurrence {
  return {
    url: "https://old.acme.dev/page",
    rawUrl: "https://old.acme.dev/page",
    canonicalUrl: "https://old.acme.dev/page",
    fragment: undefined,
    file: "docs/guide.md",
    line: 3,
    col: 10,
    byteRange: { start: 40, end: 65 },
    nodeRange: { start: 30, end: 66 },
    kind: "inline-link",
    linkText: "guide",
    linkedAt: new Date("2020-01-02T03:04:05.000Z"),
    ...overrides,
  };
}

function finding(
  verdict: Verdict,
  reasonCode: ReasonCode,
  overrides: Partial<Finding> = {},
): Finding {
  const confidence = overrides.confidence ?? 0.9;
  return {
    canonicalUrl: "https://old.acme.dev/page",
    fragment: undefined,
    occurrences: [occurrence()],
    verdict,
    reasonCode,
    confidence,
    unverified: false,
    evidence: { httpStatus: 200 },
    fixes: [],
    candidates: [{ verdict, reasonCode, confidence }],
    reRegistrationSignal: false,
    ...overrides,
  };
}

const CONFIG: NecroConfig = {};

// ── JSON ────────────────────────────────────────────────────────────────────

describe("formatJson", () => {
  const f = finding("vampire", "domain-reregistered", {
    confidence: 0.6,
    unverified: true,
    fragment: "install",
    reRegistrationSignal: true,
    evidence: { rdapRegistrationDate: new Date("2023-05-06T00:00:00.000Z"), httpStatus: 200 },
    fixes: [
      { url: "https://web.archive.org/web/2020id_/https://old.acme.dev/page", confidence: 0.9, source: "snapshot-pin", autoApply: true },
    ],
    occurrences: [
      occurrence({ file: "docs\\guide.md", fragment: "install" }),
      occurrence({ file: "./README.md", line: 7, col: 1, linkedAt: undefined }),
    ],
  });

  it("round-trips through JSON.parse", () => {
    const out = formatJson([f], CONFIG);
    const parsed: unknown = JSON.parse(out);
    expect(Array.isArray(parsed)).toBe(true);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(parsed);
  });

  it("includes location, URLs, verdict, evidence, fixes, occurrences and candidates", () => {
    const [entry] = JSON.parse(formatJson([f], CONFIG)) as Array<Record<string, unknown>>;
    expect(entry).toMatchObject({
      file: "docs/guide.md",
      line: 3,
      col: 10,
      url: "https://old.acme.dev/page",
      canonicalUrl: "https://old.acme.dev/page",
      fragment: "install",
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.6,
      unverified: true,
      reRegistrationSignal: true,
      evidence: { rdapRegistrationDate: "2023-05-06T00:00:00.000Z", httpStatus: 200 },
      fixes: [{ source: "snapshot-pin", confidence: 0.9, autoApply: true }],
      candidates: [{ verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.6 }],
    });
  });

  it("writes POSIX paths in every occurrence and keeps absent values as null", () => {
    const [entry] = JSON.parse(formatJson([f], CONFIG)) as Array<{
      occurrences: Array<{ file: string; linkedAt: string | null; fragment: string | null }>;
    }>;
    expect(entry!.occurrences.map((o) => o.file)).toEqual(["docs/guide.md", "README.md"]);
    expect(entry!.occurrences[0]!.linkedAt).toBe("2020-01-02T03:04:05.000Z");
    expect(entry!.occurrences[1]!.linkedAt).toBeNull();
    expect(entry!.occurrences[1]!.fragment).toBeNull();
  });

  it("writes fragment: null and location nulls when absent", () => {
    const [entry] = JSON.parse(
      formatJson([finding("alive", "ok", { occurrences: [] })], CONFIG),
    ) as Array<Record<string, unknown>>;
    expect(entry).toHaveProperty("fragment", null);
    expect(entry).toHaveProperty("file", null);
    expect(entry).toHaveProperty("line", null);
    expect(entry).toHaveProperty("url", "https://old.acme.dev/page");
  });

  it("does not mutate the input findings", () => {
    const copy = structuredClone(f);
    formatJson([f], CONFIG);
    expect(f).toEqual(copy);
  });
});

// ── SARIF ───────────────────────────────────────────────────────────────────

interface SarifLog {
  $schema: string;
  version: string;
  runs: Array<{
    tool: { driver: { name: string; rules: Array<{ id: string; defaultConfiguration: { level: string } }> } };
    results: Array<{
      ruleId: string;
      ruleIndex: number;
      level: string;
      message: { text: string };
      locations: Array<{
        physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number; startColumn: number } };
      }>;
      relatedLocations: Array<{ id: number; physicalLocation: { artifactLocation: { uri: string } } }>;
      partialFingerprints: Record<string, string>;
      properties: Record<string, unknown>;
    }>;
  }>;
}

describe("ruleIdFor", () => {
  it("builds NECRO-<VERDICT>-<REASON-CODE> in upper case", () => {
    expect(ruleIdFor("vampire", "parked")).toBe("NECRO-VAMPIRE-PARKED");
    expect(ruleIdFor("ghost", "http-404")).toBe("NECRO-GHOST-HTTP-404");
    expect(ruleIdFor("zombie", "fragment-missing")).toBe("NECRO-ZOMBIE-FRAGMENT-MISSING");
  });
});

describe("formatSarif", () => {
  const multi = finding("ghost", "http-404", {
    confidence: 1,
    occurrences: [
      occurrence({ file: "docs\\a.md", line: 2, col: 5 }),
      occurrence({ file: "./docs/b.md", line: 9, col: 1 }),
      occurrence({ file: "README.md", line: 1, col: 0 }),
    ],
  });
  const unverified = finding("vampire", "domain-reregistered", { confidence: 0.6, unverified: true });
  const parked = finding("vampire", "parked");
  const alive = finding("alive", "ok", { confidence: 1 });
  const unknown = finding("unknown", "http-429", { confidence: 0 });

  const log = JSON.parse(
    formatSarif([multi, unverified, parked, alive, unknown], CONFIG),
  ) as SarifLog;
  const run = log.runs[0]!;

  it("is a SARIF 2.1.0 log with one run", () => {
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toMatch(/sarif-2\.1\.0/);
    expect(log.runs).toHaveLength(1);
    expect(run.tool.driver.name).toBe("Link Necromancer");
  });

  it("uses rule IDs matching the NECRO pattern, one rule per reason code", () => {
    const ids = run.tool.driver.rules.map((r) => r.id);
    for (const id of ids) expect(id).toMatch(/^NECRO-[A-Z]+-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["NECRO-GHOST-HTTP-404", "NECRO-VAMPIRE-PARKED", "NECRO-VAMPIRE-DOMAIN-REREGISTERED"]),
    );
  });

  it("maps levels through VERDICT_SARIF_LEVEL", () => {
    const rule = (id: string) => run.tool.driver.rules.find((r) => r.id === id)!;
    expect(rule("NECRO-GHOST-HTTP-404").defaultConfiguration.level).toBe("warning");
    expect(rule("NECRO-VAMPIRE-PARKED").defaultConfiguration.level).toBe("error");
    const ghostResults = run.results.filter((r) => r.ruleId === "NECRO-GHOST-HTTP-404");
    expect(ghostResults.every((r) => r.level === "warning")).toBe(true);
  });

  it("emits one result per occurrence sharing the finding's ruleId", () => {
    const ghostResults = run.results.filter((r) => r.ruleId === "NECRO-GHOST-HTTP-404");
    expect(ghostResults).toHaveLength(3);
    for (const r of ghostResults) {
      expect(run.tool.driver.rules[r.ruleIndex]!.id).toBe(r.ruleId);
    }
  });

  it("uses POSIX paths and 1-based positions in physicalLocation", () => {
    const ghostResults = run.results.filter((r) => r.ruleId === "NECRO-GHOST-HTTP-404");
    const locs = ghostResults.map((r) => r.locations[0]!.physicalLocation);
    expect(locs.map((l) => l.artifactLocation.uri)).toEqual(["docs/a.md", "docs/b.md", "README.md"]);
    expect(locs.map((l) => l.region.startLine)).toEqual([2, 9, 1]);
    expect(locs[2]!.region.startColumn).toBeGreaterThanOrEqual(1);
  });

  it("groups all occurrences of a finding in relatedLocations", () => {
    const ghostResults = run.results.filter((r) => r.ruleId === "NECRO-GHOST-HTTP-404");
    for (const r of ghostResults) {
      expect(r.relatedLocations.map((l) => l.physicalLocation.artifactLocation.uri)).toEqual([
        "docs/a.md",
        "docs/b.md",
        "README.md",
      ]);
    }
  });

  it("marks unverified results in the property bag", () => {
    const r = run.results.find((x) => x.ruleId === "NECRO-VAMPIRE-DOMAIN-REREGISTERED")!;
    expect(r.properties["necro/unverified"]).toBe(true);
    const p = run.results.find((x) => x.ruleId === "NECRO-VAMPIRE-PARKED")!;
    expect(p.properties["necro/unverified"]).toBe(false);
  });

  it("does not report alive links", () => {
    expect(run.results.some((r) => r.ruleId.startsWith("NECRO-ALIVE"))).toBe(false);
  });

  it("reports unknown links at level none", () => {
    const r = run.results.find((x) => x.ruleId === "NECRO-UNKNOWN-HTTP-429")!;
    expect(r.level).toBe("none");
  });

  it("computes fingerprints on the POSIX path, identical across path styles", () => {
    const a = JSON.parse(
      formatSarif([finding("ghost", "http-404", { occurrences: [occurrence({ file: "docs\\x.md" })] })], CONFIG),
    ) as SarifLog;
    const b = JSON.parse(
      formatSarif([finding("ghost", "http-404", { occurrences: [occurrence({ file: "docs/x.md" })] })], CONFIG),
    ) as SarifLog;
    expect(a.runs[0]!.results[0]!.partialFingerprints).toEqual(b.runs[0]!.results[0]!.partialFingerprints);
    expect(Object.keys(a.runs[0]!.results[0]!.partialFingerprints).length).toBeGreaterThan(0);
  });

  it("emits a valid empty run for no findings", () => {
    const empty = JSON.parse(formatSarif([], CONFIG)) as SarifLog;
    expect(empty.runs[0]!.results).toEqual([]);
    expect(empty.runs[0]!.tool.driver.rules).toEqual([]);
  });

  it("percent-encodes each path segment of artifactLocation.uri", () => {
    const odd = finding("ghost", "http-404", {
      occurrences: [
        occurrence({ file: "docs\\my file #1?.md" }),
        occurrence({ file: "docs/café/naïve.md" }),
        occurrence({ file: "a:b/100%.md" }),
      ],
    });
    const r = (JSON.parse(formatSarif([odd], CONFIG)) as SarifLog).runs[0]!.results;
    const uris = r.map((x) => x.locations[0]!.physicalLocation.artifactLocation.uri);
    expect(uris).toEqual(["docs/my%20file%20%231%3F.md", "docs/caf%C3%A9/na%C3%AFve.md", "a%3Ab/100%25.md"]);
    for (const uri of uris) {
      const resolved = new URL(uri, "file:///repo/");
      expect(resolved.search).toBe("");
      expect(resolved.hash).toBe("");
      expect(resolved.href.startsWith("file:///repo/")).toBe(true);
    }
    expect(r[0]!.relatedLocations.map((l) => l.physicalLocation.artifactLocation.uri)).toEqual(uris);
  });

  it("gives every rule help text and markdown", () => {
    const all = (Object.entries(REASON_CODE_VERDICT) as Array<[ReasonCode, Verdict]>)
      .filter(([, v]) => v !== "alive")
      .map(([c, v]): [Verdict, ReasonCode] => [v, c]);
    expect(all.length).toBeGreaterThanOrEqual(20);
    const out = JSON.parse(formatSarif(all.map(([v, c]) => finding(v, c)), CONFIG)) as {
      runs: Array<{ tool: { driver: { rules: Array<{ id: string; help?: { text?: string; markdown?: string } }> } } }>;
    };
    const rules = out.runs[0]!.tool.driver.rules;
    expect(rules).toHaveLength(all.length);
    const texts = new Set<string>();
    for (const rule of rules) {
      expect(rule.help?.text, rule.id).toMatch(/\S/);
      expect(rule.help?.markdown, rule.id).toMatch(/\S/);
      const sentences = (rule.help!.text!.match(/[.!?](?:\s|$)/g) ?? []).length;
      expect(sentences, rule.id).toBeGreaterThanOrEqual(1);
      expect(sentences, rule.id).toBeLessThanOrEqual(2);
      texts.add(rule.help!.text!);
    }
    expect(texts.size).toBe(rules.length);
  });

  it("leaves out findings without occurrences, so every result has a location", () => {
    const orphan = finding("ghost", "http-410", { occurrences: [] });
    const out = JSON.parse(formatSarif([orphan, multi], CONFIG)) as SarifLog;
    const results = out.runs[0]!.results;
    expect(results.some((r) => r.ruleId === "NECRO-GHOST-HTTP-410")).toBe(false);
    for (const r of results) expect(r.locations.length).toBeGreaterThanOrEqual(1);
    for (const r of run.results) expect(r.locations.length).toBeGreaterThanOrEqual(1);
  });

  it("uses the baseline fingerprint as partialFingerprints necro/v1", () => {
    const f = finding("ghost", "http-404", {
      canonicalUrl: "https://old.acme.dev/page",
      fragment: "install",
      occurrences: [occurrence({ file: "docs\\a.md" }), occurrence({ file: "./README.md" })],
    });
    const results = (JSON.parse(formatSarif([f], CONFIG)) as SarifLog).runs[0]!.results;
    const known = createHash("sha256").update("docs/a.md\0https://old.acme.dev/page\0http-404").digest("hex");
    expect(results[0]!.partialFingerprints).toEqual({ "necro/v1": known });
    expect(results[1]!.partialFingerprints["necro/v1"]).toBe(
      fingerprint("README.md", "https://old.acme.dev/page", "http-404"),
    );
  });

  it("gives each result the fingerprint the baseline stores for that occurrence", () => {
    const f = finding("zombie", "soft-404", {
      occurrences: [occurrence({ file: "docs/a.md" }), occurrence({ file: "docs/b c.md" })],
    });
    const fps = baselineFrom([f]);
    const results = (JSON.parse(formatSarif([f], CONFIG)) as SarifLog).runs[0]!.results;
    expect(new Set(results.map((r) => r.partialFingerprints["necro/v1"]))).toEqual(fps);
  });
});

// ── Markdown ────────────────────────────────────────────────────────────────

describe("formatMarkdown", () => {
  const ghost = finding("ghost", "http-404", {
    canonicalUrl: "https://gone.acme.dev/x",
    confidence: 1,
    occurrences: [occurrence({ file: "docs\\ghost.md", line: 4, url: "https://gone.acme.dev/x" })],
  });
  const zombie = finding("zombie", "soft-404", {
    canonicalUrl: "https://z.acme.dev/y",
    confidence: 0.85,
    occurrences: [occurrence({ file: "z.md", line: 1, url: "https://z.acme.dev/y" })],
  });
  const vampire = finding("vampire", "domain-reregistered", {
    canonicalUrl: "https://bloodsucker.dev/",
    confidence: 0.6,
    unverified: true,
    occurrences: [occurrence({ file: "./README.md", line: 12, url: "https://bloodsucker.dev/" })],
    fixes: [{ url: "", confidence: 0.9, source: "unlink", autoApply: true }],
  });
  const md = formatMarkdown([ghost, zombie, vampire], CONFIG);

  it("lists vampire findings before every other group", () => {
    const v = md.indexOf("## Vampire");
    expect(v).toBeGreaterThan(-1);
    expect(v).toBeLessThan(md.indexOf("## Ghost"));
    expect(md.indexOf("## Ghost")).toBeLessThan(md.indexOf("## Zombie"));
  });

  it("groups findings under their verdict heading", () => {
    const ghostSection = md.slice(md.indexOf("## Ghost"), md.indexOf("## Zombie"));
    expect(ghostSection).toContain("https://gone.acme.dev/x");
    expect(ghostSection).not.toContain("https://z.acme.dev/y");
  });

  it("shows POSIX path, line, URL, reason code and confidence", () => {
    expect(md).toContain("docs/ghost.md:4");
    expect(md).toContain("README.md:12");
    expect(md).not.toContain("./README.md");
    expect(md).toContain("ghost/http-404");
    expect(md).toContain("1.00");
    expect(md).toContain("0.85");
  });

  it("marks unverified findings", () => {
    const line = md.split("\n").find((l) => l.includes("https://bloodsucker.dev/"))!;
    expect(line).toContain("[unverified]");
    const ghostLine = md.split("\n").find((l) => l.includes("https://gone.acme.dev/x"))!;
    expect(ghostLine).not.toContain("[unverified]");
  });

  it("renders URLs as code so vampire links are not clickable", () => {
    expect(md).toContain("`https://bloodsucker.dev/`");
    expect(md).not.toMatch(/\]\(https:\/\/bloodsucker/);
    expect(md).not.toContain("<https://bloodsucker.dev/>");
  });

  it("escapes backticks inside URLs", () => {
    const odd = finding("ghost", "http-404", {
      occurrences: [occurrence({ url: "https://acme.dev/a`b" })],
    });
    expect(formatMarkdown([odd], CONFIG)).toContain("`` https://acme.dev/a`b ``");
  });

  it("says so when there are no findings", () => {
    expect(formatMarkdown([], CONFIG)).toMatch(/no findings/i);
  });

  describe("hostile file names and URLs", () => {
    const hostile = finding("ghost", "http-404", {
      occurrences: [
        occurrence({
          file: "docs/a.md\n# Pwned\n\n| a | b |\n|---|---|",
          url: "https://acme.dev/x\n- forged entry|b\u0085c",
          line: 2,
        }),
        occurrence({ file: "docs/b\r\nc.md", line: 3 }),
        occurrence({ file: "docs/c\u0007\u202E\u2028d|e.md", line: 4 }),
      ],
      fixes: [{ url: "https://fix.acme.dev/\n## Fixed", confidence: 0.9, source: "snapshot-pin", autoApply: true }],
    });
    const out = formatMarkdown([hostile], CONFIG);
    const tree = unified().use(remarkParse).use(remarkGfm).parse(out) as MdNode;

    function nodesOfType(node: MdNode, type: string, acc: MdNode[] = []): MdNode[] {
      if (node.type === type) acc.push(node);
      for (const child of node.children ?? []) nodesOfType(child, type, acc);
      return acc;
    }

    it("cannot forge a heading, a table or a list entry", () => {
      const headings = nodesOfType(tree, "heading").map((h) => nodesOfType(h, "text").map((t) => t.value).join(""));
      expect(headings).toEqual(["Link Necromancer report", "Ghost (1)"]);
      expect(nodesOfType(tree, "table")).toEqual([]);
      expect(nodesOfType(tree, "listItem")).toHaveLength(2); // the entry and its fix
      expect(out).not.toMatch(/^# Pwned/m);
      expect(out).not.toMatch(/^- forged/m);
    });

    it("keeps every value inside a code span", () => {
      const codes = nodesOfType(tree, "inlineCode").map((c) => c.value ?? "");
      expect(codes.some((c) => c.includes("docs/a.md # Pwned"))).toBe(true);
      expect(codes.some((c) => c.includes("https://acme.dev/x - forged entry"))).toBe(true);
      expect(codes.some((c) => c.includes("https://fix.acme.dev/ ## Fixed"))).toBe(true);
    });

    it("replaces line breaks and control characters", () => {
      expect(out).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/);
      const lines = out.split("\n");
      expect(lines.filter((l) => l.startsWith("- "))).toHaveLength(1);
    });
  });
});

// ── formatReport ────────────────────────────────────────────────────────────

describe("formatReport", () => {
  const f = finding("vampire", "domain-reregistered", { confidence: 0.6, unverified: true });

  it("dispatches to each formatter", () => {
    expect(formatReport([f], "json", CONFIG)).toBe(formatJson([f], CONFIG));
    expect(formatReport([f], "sarif", CONFIG)).toBe(formatSarif([f], CONFIG));
    expect(formatReport([f], "markdown", CONFIG)).toBe(formatMarkdown([f], CONFIG));
  });

  it("throws NecroError UNSUPPORTED_FORMAT for patch without fileContents", () => {
    expect(() => formatReport([f], "patch", CONFIG)).toThrow(NecroError);
    try {
      formatReport([f], "patch", CONFIG);
    } catch (e) {
      expect((e as NecroError).code).toBe("UNSUPPORTED_FORMAT");
    }
  });

  it("throws NecroError UNSUPPORTED_FORMAT for an unknown format", () => {
    const bogus = "xml" as unknown as Parameters<typeof formatReport>[1];
    expect(() => formatReport([f], bogus, CONFIG)).toThrow(NecroError);
  });

  it("shows unverified in JSON, SARIF and Markdown", () => {
    expect(formatReport([f], "json", CONFIG)).toContain('"unverified": true');
    expect(formatReport([f], "sarif", CONFIG)).toContain('"necro/unverified": true');
    expect(formatReport([f], "markdown", CONFIG)).toContain("[unverified]");
  });
});

// ── shouldFail ──────────────────────────────────────────────────────────────

describe("shouldFail", () => {
  const vampire = finding("vampire", "parked", { confidence: 0.9 });
  const ghost = finding("ghost", "http-404", { confidence: 1 });
  const zombie = finding("zombie", "soft-404", { confidence: 0.85 });
  const wanderer = finding("wanderer", "permanent-redirect", { confidence: 0.9 });
  const weakVampire = finding("vampire", "domain-reregistered", { confidence: 0.6, unverified: true });
  const unknown = finding("unknown", "http-429", { confidence: 0 });
  const alive = finding("alive", "ok", { confidence: 1 });

  it("defaults to failOn vampire with failOnMinConfidence 0.8", () => {
    expect(shouldFail([vampire], {})).toBe(true);
    expect(shouldFail([ghost, zombie, wanderer], {})).toBe(false);
    expect(shouldFail([weakVampire], {})).toBe(false);
  });

  it("returns false for failOn none", () => {
    expect(shouldFail([vampire, ghost], { failOn: "none" })).toBe(false);
  });

  it("applies the severity order vampire > ghost > zombie > wanderer", () => {
    expect(shouldFail([ghost], { failOn: "ghost" })).toBe(true);
    expect(shouldFail([vampire], { failOn: "ghost" })).toBe(true);
    expect(shouldFail([zombie], { failOn: "ghost" })).toBe(false);
    expect(shouldFail([zombie], { failOn: "zombie" })).toBe(true);
    expect(shouldFail([wanderer], { failOn: "zombie" })).toBe(false);
    expect(shouldFail([wanderer], { failOn: "wanderer" })).toBe(true);
  });

  it("requires confidence at or above failOnMinConfidence", () => {
    expect(shouldFail([zombie], { failOn: "zombie", failOnMinConfidence: 0.9 })).toBe(false);
    expect(shouldFail([zombie], { failOn: "zombie", failOnMinConfidence: 0.85 })).toBe(true);
    expect(shouldFail([weakVampire], { failOnMinConfidence: 0.6 })).toBe(true);
  });

  it("never fails on alive or unknown findings", () => {
    expect(shouldFail([unknown, alive], { failOn: "unknown", failOnMinConfidence: 0 })).toBe(false);
    expect(shouldFail([alive], { failOn: "alive", failOnMinConfidence: 0 })).toBe(false);
  });

  it("returns false for no findings", () => {
    expect(shouldFail([], { failOn: "wanderer" })).toBe(false);
  });
});
