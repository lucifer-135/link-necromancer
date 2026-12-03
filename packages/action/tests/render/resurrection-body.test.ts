import type { AppliedFix } from "@link-necromancer/core/pure";
import { beforeAll, describe, expect, it } from "vitest";
import {
  RESURRECTION_MARKER,
  renderResurrectionBody,
  renderReviewList,
  resurrectionTitle,
} from "../../src/render/resurrection-body.js";
import { MAX_BODY } from "../../src/render/sanitize.js";
import { finding, occ } from "../support/findings.js";
import { gfmParser, walk, type MdNode } from "./markdown-ast.js";

let parse: (text: string) => MdNode;

beforeAll(async () => {
  parse = await gfmParser();
});

const RUN_URL = "https://github.com/octo/repo/actions/runs/7";
const OPTS = { runUrl: RUN_URL, minConfidence: 0.9 };

function text(n: MdNode): string {
  let out = "";
  walk(n, (c) => {
    if (c.value !== undefined) out += c.value;
  });
  return out;
}

function tables(body: string): MdNode[][][] {
  const out: MdNode[][][] = [];
  walk(parse(body), (n) => {
    if (n.type === "table") out.push((n.children ?? []).map((r) => r.children ?? []));
  });
  return out;
}

const applied: AppliedFix[] = [
  {
    file: "docs/b.md",
    line: 4,
    oldUrl: "http://acme.dev/old",
    newUrl: "https://acme.dev/new",
    source: "live-redirect",
    confidence: 0.98,
    verdict: "wanderer",
    reasonCode: "permanent-redirect",
  },
  {
    file: "README.md",
    line: 9,
    oldUrl: "https://gone.dev/x",
    newUrl: "https://web.archive.org/web/2020/https://gone.dev/x",
    source: "snapshot-pin",
    confidence: 0.9,
    verdict: "ghost",
    reasonCode: "http-404",
  },
];

describe("resurrectionTitle", () => {
  it("has the form `Resurrection: N links restored`", () => {
    expect(resurrectionTitle(2)).toBe("Resurrection: 2 links restored");
    expect(resurrectionTitle(0)).toBe("Resurrection: 0 links restored");
  });
});

describe("renderResurrectionBody", () => {
  it("starts with the hidden marker", () => {
    expect(renderResurrectionBody(applied, [], OPTS).split("\n")[0]).toBe(RESURRECTION_MARKER);
  });

  it("has an evidence table with the R13.6 columns, one row per applied fix, sorted by location", () => {
    const [table] = tables(renderResurrectionBody(applied, [], OPTS));
    expect(table![0]!.map(text)).toEqual(["Verdict", "file:line", "Old URL", "New URL", "Source", "Confidence"]);
    expect(table!.slice(1).map((r) => r.map(text))).toEqual([
      ["ghost", "README.md:9", "https://gone.dev/x", "https://web.archive.org/web/2020/https://gone.dev/x", "snapshot-pin", "0.90"],
      ["wanderer", "docs/b.md:4", "http://acme.dev/old", "https://acme.dev/new", "live-redirect", "0.98"],
    ]);
  });

  it("shows an unlink as a removed link", () => {
    const unlink: AppliedFix = { ...applied[0]!, newUrl: "", source: "unlink", verdict: "vampire", reasonCode: "parked" };
    const [table] = tables(renderResurrectionBody([unlink], [], OPTS));
    expect(text(table![1]![3]!)).toMatch(/link removed/);
  });

  it("puts the review list after the table: code-running first, then vampires, then suggestions not applied", () => {
    const suggestion = finding("ghost", "http-404", "https://low.dev/a", {
      occurrences: [occ("docs/low.md", 2, "https://low.dev/a")],
      fixes: [{ url: "https://low.dev/b", confidence: 0.6, source: "sitemap", autoApply: true }],
    });
    const vampire = finding("vampire", "domain-available", "https://bought.dev/", {
      occurrences: [occ("docs/v.md", 1, "https://bought.dev/")],
    });
    const runs = finding("ghost", "http-404", "https://get.dev/install.sh", {
      occurrences: [occ("docs/i.md", 5, "https://get.dev/install.sh", { kind: "code-command", execution: "pipe-to-shell" })],
      runsCode: ["pipe-to-shell"],
      fixes: [{ url: "https://get.dev/v2/install.sh", confidence: 0.98, source: "live-redirect", autoApply: false }],
    });
    const done = finding("wanderer", "permanent-redirect", "http://acme.dev/old", {
      occurrences: [occ("docs/b.md", 4, "http://acme.dev/old")],
      fixes: [{ url: "https://acme.dev/new", confidence: 0.98, source: "live-redirect", autoApply: true }],
    });
    const alive = finding("alive", "ok", "https://fine.dev/");
    const body = renderResurrectionBody(applied, [suggestion, done, vampire, alive, runs], OPTS);
    const table = body.indexOf("| Verdict |");
    const review = body.indexOf("Needs review");
    expect(review).toBeGreaterThan(table);
    const after = body.slice(review);
    const order = ["get.dev/install.sh", "bought.dev", "low.dev/a"].map((s) => after.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(after).toContain("Runs code: pipe-to-shell");
    expect(after).toContain("below 0.90");
    // Applied fixes and alive links are not in the review list.
    expect(after).not.toContain("acme.dev/old");
    expect(after).not.toContain("fine.dev");
  });

  it("explains bare-URL-only findings", () => {
    const bare = finding("ghost", "http-404", "https://bare.dev/x", {
      occurrences: [occ("docs/x.txt", 1, "https://bare.dev/x", { kind: "bare-url" })],
      fixes: [{ url: "https://bare.dev/y", confidence: 0.98, source: "live-redirect", autoApply: true }],
    });
    expect(renderReviewList([bare], [], 0.9).join("\n")).toMatch(/bare URL/);
  });

  it("keeps untrusted text inert", () => {
    const S = "SENTINEL";
    const evil: AppliedFix = {
      ...applied[0]!,
      file: `${S}|<img src=x>.md`,
      oldUrl: `https://${S}.dev/@octocat ${RESURRECTION_MARKER}`,
      newUrl: `https://${S}.dev/[x](y)|`,
    };
    const v = finding("vampire", "parked", `https://${S}.dev/#1`, { occurrences: [occ(`${S}.md`, 1, `https://${S}.dev/#1`)] });
    const body = renderResurrectionBody([evil], [v], OPTS);
    const tree = parse(body);
    walk(tree, (n) => {
      if (n.type !== "inlineCode" && n.value !== undefined) expect(n.value).not.toContain(S);
      expect(n.type).not.toBe("image");
    });
    expect(tables(body)[0]!.every((r) => r.length === 6)).toBe(true);
    expect(body.split("\n").filter((l) => l === RESURRECTION_MARKER)).toHaveLength(1);
  });

  it("says so, without a table, when this run applied nothing", () => {
    const v = finding("vampire", "parked", "https://parked.dev/");
    const body = renderResurrectionBody([], [v], OPTS);
    expect(body.split("\n")[0]).toBe(RESURRECTION_MARKER);
    expect(body).toMatch(/no new fix/);
    expect(tables(body)).toHaveLength(0);
    expect(body).toContain("parked.dev");
  });

  it("is capped by fitBody", () => {
    const many: AppliedFix[] = Array.from({ length: 2000 }, (_, i) => ({
      ...applied[0]!,
      file: `docs/${"d".repeat(120)}/${i}.md`,
      oldUrl: `http://acme.dev/${"p".repeat(150)}/${i}`,
      newUrl: `https://acme.dev/${"p".repeat(150)}/${i}`,
    }));
    const body = renderResurrectionBody(many, [], OPTS);
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(body).toMatch(/…and \d+ more — see https:\/\/github\.com\/octo\/repo\/actions\/runs\/7/);
  });
});
