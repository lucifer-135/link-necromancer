import { beforeAll, describe, expect, it } from "vitest";
import type { Occurrence, ReasonCode, Verdict } from "@link-necromancer/core/pure";
import {
  NO_HISTORY_SENTENCE,
  SUMMARY_MARKER,
  renderAllClear,
  renderPrComment,
  type CommentFinding,
} from "../../src/render/pr-comment.js";
import { MAX_BODY } from "../../src/render/sanitize.js";
import { gfmParser, nodeTypes, walk, type MdNode } from "./markdown-ast.js";

let parse: (text: string) => MdNode;

beforeAll(async () => {
  parse = await gfmParser();
});

const RUN_URL = "https://github.com/octo/repo/actions/runs/1";

function occ(file: string, line: number, url: string): Occurrence {
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file,
    line,
    col: 1,
    byteRange: { start: 0, end: 1 },
    nodeRange: { start: 0, end: 1 },
    kind: "inline-link",
    linkText: "",
    linkedAt: undefined,
  };
}

function finding(verdict: Verdict, reasonCode: ReasonCode, url: string, extra: Partial<CommentFinding> = {}): CommentFinding {
  return {
    canonicalUrl: url,
    fragment: undefined,
    occurrences: [occ("docs/a.md", 3, url)],
    verdict,
    reasonCode,
    confidence: 0.95,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...extra,
  };
}

const none = { hiddenOccurrences: 0, omittedAnnotations: { error: 0, warning: 0 }, runUrl: RUN_URL };

function tableRows(body: string): MdNode[][] {
  const tables: MdNode[] = [];
  walk(parse(body), (n) => {
    if (n.type === "table") tables.push(n);
  });
  expect(tables).toHaveLength(1);
  return (tables[0]!.children ?? []).map((r) => r.children ?? []);
}

function cellText(c: MdNode): string {
  let out = "";
  walk(c, (n) => {
    if (n.value !== undefined) out += n.value;
  });
  return out;
}

describe("renderPrComment", () => {
  const vampire = finding("vampire", "parked", "https://parked.example/x", {
    fixes: [{ url: "", confidence: 0.8, source: "unlink", autoApply: false }],
  });
  const ghost = finding("ghost", "http-404", "https://site.example/old", {
    occurrences: [occ("docs/b.md", 9, "https://site.example/old"), occ("README.md", 2, "https://site.example/old")],
    fixes: [{ url: "https://site.example/new", confidence: 0.98, source: "live-redirect", autoApply: true }],
  });
  const zombie = finding("zombie", "soft-404", "https://z.example/", { unverified: true, confidence: 0.6 });
  const unknown = finding("unknown", "http-403", "https://blocked.example/");
  const alive = finding("alive", "ok", "https://alive.example/");

  it("puts the hidden marker on the first line", () => {
    const body = renderPrComment([ghost], none)!;
    expect(body.split("\n")[0]).toBe(SUMMARY_MARKER);
    expect(renderAllClear(RUN_URL).split("\n")[0]).toBe(SUMMARY_MARKER);
  });

  it("returns null when there is nothing but alive findings", () => {
    expect(renderPrComment([], none)).toBeNull();
    expect(renderPrComment([alive], none)).toBeNull();
  });

  it("counts findings by verdict", () => {
    const body = renderPrComment([ghost, vampire, zombie, unknown, alive], none)!;
    expect(body).toContain("3 link problems");
    expect(body).toMatch(/1 vampire, 1 ghost, 1 zombie/);
  });

  it("has a table with the documented columns and one row per occurrence, vampire first", () => {
    const rows = tableRows(renderPrComment([ghost, zombie, vampire], none)!);
    expect(rows[0]!.map(cellText)).toEqual(["Verdict", "Location", "URL", "Reason", "Confidence", "Suggested fix"]);
    expect(rows).toHaveLength(1 + 4);
    expect(rows.slice(1).map((r) => cellText(r[0]!))).toEqual(["vampire", "ghost", "ghost", "zombie"]);
    const ghostRow = rows[2]!.map(cellText);
    expect(ghostRow[1]).toBe("README.md:2");
    expect(ghostRow[2]).toBe("https://site.example/old");
    expect(ghostRow[3]).toBe("http-404");
    expect(ghostRow[4]).toBe("0.95");
    expect(ghostRow[5]).toContain("https://site.example/new");
    expect(ghostRow[5]).toContain("live-redirect");
    expect(rows[1]!.map(cellText)[5]).toContain("remove the link");
    expect(rows[4]!.map(cellText)[4]).toContain("unverified");
  });

  it("puts findings that run code first and labels them", () => {
    const rc = finding("wanderer", "https-upgrade", "http://get.example/install.sh", { runsCode: ["pipe-to-shell"] });
    const rows = tableRows(renderPrComment([vampire, rc], none)!);
    expect(cellText(rows[1]![0]!)).toContain("wanderer");
    expect(cellText(rows[1]![0]!)).toContain("Runs code: pipe-to-shell");
  });

  it("says not searched, never none found, for a finding without fixes that was not searched", () => {
    const body = renderPrComment([zombie], none)!;
    const fix = cellText(tableRows(body)[1]![5]!);
    expect(fix).toBe("not searched");
    expect(body).not.toContain("none found");
    expect(body).toContain("1 link problem was not searched for a fix");
  });

  it("says none found only for a finding whose search finished empty", () => {
    const body = renderPrComment([zombie, ghost], { ...none, searched: new Set([zombie, ghost]) })!;
    const rows = tableRows(body);
    expect(cellText(rows.find((r) => cellText(r[0]!) === "zombie")![5]!)).toBe("none found");
    expect(body).not.toContain("not searched");
  });

  it("lists unknown findings separately and never as dead", () => {
    const body = renderPrComment([ghost, unknown], none)!;
    const rows = tableRows(body);
    expect(rows.slice(1).some((r) => cellText(r[2]!).includes("blocked.example"))).toBe(false);
    const after = body.slice(body.indexOf("Could not decide"));
    expect(after).toContain("blocked.example");
    expect(after).toContain("not counted as dead");
  });

  it("renders a comment when only unknown findings remain, without a table", () => {
    const body = renderPrComment([unknown], none)!;
    expect(body).toContain("No dead links");
    expect(nodeTypes(parse(body)).has("table")).toBe(false);
    expect(body).toContain("blocked.example");
  });

  it("states the annotation overflow and the baseline hidden count", () => {
    const body = renderPrComment([ghost], {
      ...none,
      hiddenOccurrences: 4,
      omittedAnnotations: { error: 3, warning: 12 },
    })!;
    expect(body).toContain("3 error annotations");
    expect(body).toContain("12 warning annotations");
    expect(body).toContain("4 occurrences hidden by the baseline");
    const plain = renderPrComment([ghost], none)!;
    expect(plain).not.toContain("annotations");
    expect(plain).not.toContain("baseline");
  });

  it("adds the history sentence for never-captured findings", () => {
    const f = finding("ghost", "dns-nxdomain", "https://never.example/", { evidence: { archiveHistory: "never-captured" } });
    expect(renderPrComment([f], none)).toContain(NO_HISTORY_SENTENCE);
  });

  it("links the workflow run", () => {
    expect(renderPrComment([ghost], none)).toContain(RUN_URL);
  });

  it("passes every untrusted value through the Sanitizer", () => {
    const S = "SENTINEL";
    const evilUrl = `https://${S}.example/<img src=x>@octocat#1|x\`y\u202E`;
    const evilFile = `docs/${S}|<b>@team ${SUMMARY_MARKER}\n.md`;
    const evilFix = `https://${S}-fix.example/[x](y)`;
    const findings = [
      finding("vampire", "hostile-redirect", evilUrl, {
        occurrences: [{ ...occ(evilFile, 1, evilUrl), linkText: `${S} text` }],
        fixes: [{ url: evilFix, confidence: 0.99, source: "live-redirect", autoApply: true }],
      }),
      finding("unknown", "timeout", `https://${S}-unknown.example/<script>`, {
        occurrences: [occ(`${S}/x|y.md`, 2, `https://${S}-unknown.example/<script>`)],
      }),
    ];
    const body = renderPrComment(findings, none)!;
    const tree = parse(body);
    walk(tree, (n) => {
      if (n.type !== "inlineCode" && n.value !== undefined) expect(n.value).not.toContain(S);
    });
    const types = nodeTypes(tree);
    // The only HTML node is the marker the renderer writes on line 1.
    const html: MdNode[] = [];
    walk(tree, (n) => {
      if (n.type === "html") html.push(n);
    });
    expect(html.map((n) => n.value)).toEqual([SUMMARY_MARKER]);
    expect(types.has("image")).toBe(false);
    // The only link is the workflow run link written by the renderer.
    const links: string[] = [];
    walk(tree, (n) => {
      if (n.type === "link") links.push(cellText(n));
    });
    expect(links.every((l) => !l.includes(S))).toBe(true);
    expect(body.split("\n").filter((l) => l.includes(SUMMARY_MARKER) && !l.includes("`"))).toEqual([SUMMARY_MARKER]);
    const rows = tableRows(body);
    expect(rows.every((r) => r.length === 6)).toBe(true);
  });

  it("caps the body with fitBody", () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      finding("ghost", "http-404", `https://site.example/${"p".repeat(150)}/${i}`, {
        occurrences: [occ(`docs/${"d".repeat(100)}/${i}.md`, i + 1, `https://site.example/${"p".repeat(150)}/${i}`)],
      }),
    );
    const body = renderPrComment(many, none)!;
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    expect(body).toMatch(/…and \d+ more — see https:\/\/github\.com\/octo\/repo\/actions\/runs\/1/);
    expect(body.split("\n")[0]).toBe(SUMMARY_MARKER);
  });

  it("caps the could-not-decide list", () => {
    const many = Array.from({ length: 100 }, (_, i) => finding("unknown", "http-429", `https://u.example/${i}`));
    const body = renderPrComment(many, none)!;
    expect(body).toMatch(/and 70 more/);
  });
});

describe("renderAllClear", () => {
  it("says the links are clear and keeps the marker", () => {
    const body = renderAllClear(RUN_URL);
    expect(body.startsWith(`${SUMMARY_MARKER}\n`)).toBe(true);
    expect(body).toMatch(/no link problems/i);
  });
});
