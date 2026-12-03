import { describe, expect, it, vi } from "vitest";
import { checkedLine, featuredHeading, loadFeaturedLink, SavedScanError, validateFeatured, type FeaturedLink } from "../../lib/scan/demo";
import { initialScanState, scanReducer, type ScanState } from "../../lib/scan/state";
import { encodeFinding, findingKey } from "../../lib/wire";
import {
  cutText,
  FEATURED_DEFAULTS,
  FEATURED_TEXT_CHARS,
  introducingCommit,
  main as saveFeatured,
  oneLineBlame,
  parseArgs,
  toFeatured,
} from "../../scripts/save-featured";
import { finding, occurrence, plan, seanceEvidence } from "../helpers/scan-data";

const URL_ = "http://blog.gainlo.co/index.php/2015/10/22/8-things/";
const KEY = findingKey(URL_, undefined);
const OCC = occurrence({ url: URL_, canonicalUrl: URL_, file: "apps/website/experimental/topics.md", line: 89, linkedAt: new Date("2017-04-02T10:00:00Z") });

function scanned(): ScanState {
  const p = plan({ commits: { "apps/website/experimental/topics.md:89": "c".repeat(40) } }, [OCC, occurrence({ url: "https://other.example.com/", canonicalUrl: "https://other.example.com/", line: 3 })]);
  let s = scanReducer(initialScanState(), { type: "plan-ready", plan: p });
  s = scanReducer(s, {
    type: "finding",
    key: KEY,
    finding: finding({ canonicalUrl: URL_, verdict: "alive", reasonCode: "ok", confidence: 0.9, evidence: { httpStatus: 200 } }),
    checkedAt: "2026-12-03T18:00:00.000Z",
    provenance: { source: "live" },
  });
  return scanReducer(s, {
    type: "recall-done",
    key: KEY,
    response: {
      key: KEY,
      want: "both",
      seance: { ran: true, evidence: seanceEvidence({ drift: 0.95, archiveText: "Eight things to know before a system design interview.", liveText: "Bet on sports today." }) },
      archive: { status: "ok", newest: { timestamp: "20200101000000", status: 200 } },
    },
    provenance: { source: "live" },
  });
}

function featured(): FeaturedLink {
  const f = toFeatured(scanned(), KEY, FEATURED_DEFAULTS.label, "2026-12-03T18:05:00.000Z", (e) => encodeFinding({ ...e.finding, occurrences: [] }));
  if (!f) throw new Error("toFeatured gave nothing");
  return f;
}

describe("scripts/save-featured.ts", () => {
  it("refuses to run without NECRO_LIVE=1, and never logs the token", async () => {
    const write = vi.fn();
    const log = vi.fn();
    expect(await saveFeatured({ GITHUB_TOKEN: "ghp_secretValue" }, [], { writeFile: write, log })).toBe(1);
    expect(write).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("NECRO_LIVE=1");
    expect(JSON.stringify(log.mock.calls)).not.toContain("ghp_secretValue");
  });

  it("refuses malformed options before any request", async () => {
    const write = vi.fn();
    const log = vi.fn();
    expect(await saveFeatured({ NECRO_LIVE: "1" }, ["--repo", "-bad/x"], { writeFile: write, log })).toBe(1);
    expect(write).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("Usage");
  });

  it("defaults to the featured link and reads options", () => {
    expect(parseArgs([])).toEqual({ ...FEATURED_DEFAULTS });
    expect(parseArgs(["--repo", "octocat/docs", "--file", "README.md", "--line", "3", "--url", "https://a.example.com/", "--label", "A guide"])).toEqual({
      owner: "octocat",
      repo: "docs",
      file: "README.md",
      line: 3,
      url: "https://a.example.com/",
      label: "A guide",
    });
    expect(parseArgs(["--line", "0"])).toBeUndefined();
    expect(parseArgs(["--url", "ftp://x"])).toBeUndefined();
    expect(parseArgs(["--what", "x"])).toBeUndefined();
  });

  it("finds the commit that gave the line its current text, as git blame would", async () => {
    const line = "- [8 things](http://blog.gainlo.co/x)";
    const history = ["d", "c", "b", "a"].map((x, i) => ({ oid: x.repeat(40), authoredDate: new Date(Date.UTC(2020 - i, 0, 1)) }));
    const files: Record<string, string> = { d: `# T\r\n${line}\r\n`, c: `# T\n${line}\n`, b: `# T\n${line} old\n`, a: `# T\n${line}\n` };
    const at = vi.fn(async (oid: string) => files[oid[0]]);
    expect(await introducingCommit(history, line, at)).toEqual(history[1]);
    expect(at).toHaveBeenCalledTimes(3);
    expect(await introducingCommit(history, "missing", at)).toBeUndefined();
  });

  it("gives blame for that one line only", async () => {
    const c = { oid: "e".repeat(40), authoredDate: new Date("2017-04-02T10:00:00Z") };
    const b = oneLineBlame("a.md", 89, c);
    expect(await b.getLinkedAt("a.md", 89)).toEqual(c.authoredDate);
    expect(b.commitFor("a.md", 89)).toBe(c.oid);
    expect(await b.getLinkedAt("a.md", 90)).toBeNull();
    expect(b.failedFiles.size).toBe(0);
    expect([...oneLineBlame("a.md", 89, undefined).failedFiles]).toEqual(["a.md"]);
  });

  it("keeps the saved file small: page texts cut at a word, no word diff", () => {
    expect(cutText("one two three", 9)).toBe("one two");
    expect(cutText("short", 9)).toBe("short");
    const long = Array.from({ length: 1000 }, (_, i) => `w${i}`).join(" ");
    let s = scanned();
    s = scanReducer(s, {
      type: "recall-done",
      key: KEY,
      response: { key: KEY, want: "both", seance: { ran: true, evidence: seanceEvidence({ drift: 0.95, archiveText: long, liveText: long, wordDiff: "x".repeat(5000) }) }, archive: { status: "ok" } },
      provenance: { source: "live" },
    });
    const f = toFeatured(s, KEY, "A guide", "2026-12-03T18:05:00.000Z", (e) => encodeFinding({ ...e.finding, occurrences: [] }));
    const ev = f?.recall?.seance?.ran ? f.recall.seance.evidence : undefined;
    expect(ev?.archiveText.length).toBeLessThanOrEqual(FEATURED_TEXT_CHARS);
    expect(ev?.liveText).toMatch(/w\d+$/);
    expect(ev?.wordDiff).toBe("");
    expect(f?.finding.evidence.seance?.archiveText.length).toBeLessThanOrEqual(FEATURED_TEXT_CHARS);
    expect(JSON.stringify(f).length).toBeLessThan(12_000);
  });

  it("saves only this link: its target without the tag, its occurrences, its commit, the finding and the recall", () => {
    const f = featured();
    expect(f.plan.targets).toEqual([expect.objectContaining({ key: KEY, tag: "" })]);
    expect(f.plan.occurrences.map((o) => o.line)).toEqual([89]);
    expect(f.plan.commits).toEqual({ "apps/website/experimental/topics.md:89": "c".repeat(40) });
    expect(f.previousVerdict).toBe("alive");
    expect(f.recall?.want).toBe("both");
    expect(validateFeatured(JSON.parse(JSON.stringify(f)))).toEqual(f);
  });
});

describe("featured link", () => {
  it("validates the file and names the first mismatch", () => {
    const f = featured();
    expect(() => validateFeatured({ ...f, kind: "x" })).toThrow(SavedScanError);
    expect(() => validateFeatured({ ...f, key: "https://else.example.com/#" })).toThrow("plan.targets");
    expect(() => validateFeatured({ ...f, label: " " })).toThrow("label");
  });

  it("says who linked the page and when, without naming the repository", () => {
    const f = featured();
    expect(featuredHeading(f)).toBe("A popular interview guide on GitHub linked this page on 2 April 2017.");
    expect(featuredHeading({ ...f, plan: { ...f.plan, targets: f.plan.targets.map((t) => ({ ...t, linkedAt: undefined })) } })).toBe(
      "A popular interview guide on GitHub links this page; the date it was added is unknown.",
    );
    expect(checkedLine(f)).toBe("Checked 3 December 2026");
  });

  it("builds the comparison from the saved finding and recall, labelled saved", () => {
    const c = loadFeaturedLink(featured());
    expect(c.header.verdict).toBe("zombie");
    expect(c.header.changedFrom).toBe("alive");
    expect(c.header.provenance).toEqual({ source: "saved", savedAt: "2026-12-03T18:05:00.000Z" });
    expect(c.then.kind).toBe("text");
  });
});
