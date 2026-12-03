import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionInstall, actionRepoFrom, workflowSnippet } from "../../components/ActionInstall";
import { ExportMenuView } from "../../components/ExportMenu";

describe("ExportMenuView", () => {
  it("offers the four formats", () => {
    const html = renderToStaticMarkup(<ExportMenuView open unchecked={0} pending={0} />);
    for (const label of ["JSON", "SARIF", "Markdown", "Patch (unified diff)"]) expect(html).toContain(label);
    expect(html.match(/<li/g)?.length).toBe(4);
    expect(html).toMatch(/<button[^>]*aria-expanded="true"[^>]*>/);
  });

  it("states how many links are missing from the export", () => {
    const html = renderToStaticMarkup(<ExportMenuView open unchecked={3} pending={2} />);
    expect(html).toContain("5 links are not in the export: they were not checked.");
    expect(renderToStaticMarkup(<ExportMenuView open unchecked={1} pending={0} />)).toContain("1 link is not in the export");
    expect(renderToStaticMarkup(<ExportMenuView open unchecked={0} pending={0} />)).not.toContain("not in the export");
  });

  it("labels saved exports and shows an error", () => {
    expect(renderToStaticMarkup(<ExportMenuView open unchecked={0} pending={0} savedLabel="Saved 10 January 2026" />)).toContain("Saved 10 January 2026");
    expect(renderToStaticMarkup(<ExportMenuView open unchecked={0} pending={0} error="Could not read README.md" />)).toContain("Could not read README.md");
  });

  it("hides the formats while closed", () => {
    const html = renderToStaticMarkup(<ExportMenuView open={false} unchecked={0} pending={0} />);
    expect(html).not.toContain("SARIF");
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("actionRepoFrom", () => {
  it.each(["octocat/link-necromancer", "octocat/a.b_c-d", "Octo-Cat/x", "a/b", `${"a".repeat(39)}/${"r".repeat(100)}`])("accepts %s", (v) => {
    expect(actionRepoFrom(v)).toBe(v);
  });

  it("trims surrounding space", () => {
    expect(actionRepoFrom("  octocat/link-necromancer \n")).toBe("octocat/link-necromancer");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["owner only", "octocat"],
    ["three parts", "octocat/link-necromancer/packages"],
    ["owner starting with a hyphen", "-octocat/x"],
    ["owner ending with a hyphen", "octocat-/x"],
    ["owner with two hyphens in a row", "octo--cat/x"],
    ["owner over 39 characters", `${"a".repeat(40)}/x`],
    ["owner with an underscore", "octo_cat/x"],
    ["a GitHub route as owner", "settings/x"],
    ["repo .", "octocat/."],
    ["repo ..", "octocat/.."],
    ["repo ending in .git", "octocat/x.git"],
    ["repo over 100 characters", `octocat/${"r".repeat(101)}`],
    ["repo with a space", "octocat/x y"],
    ["a URL", "https://github.com/octocat/x"],
    ["a ref", "octocat/x@v1"],
  ])("rejects %s", (_name, v) => {
    expect(actionRepoFrom(v)).toBeUndefined();
  });
});

describe("ActionInstall", () => {
  it("shows the workflow snippet with a copy button and no pull request control", () => {
    const html = renderToStaticMarkup(<ActionInstall actionRepo="octocat/link-necromancer" />);
    expect(html).toContain("uses: octocat/link-necromancer/packages/action@v1");
    expect(html).toContain("mode:");
    expect(html).toContain("Copy");
    expect(html).not.toContain("Replace");
    expect(html).not.toMatch(/open (a )?pull request|create pull request/i);
    expect(html.match(/<button/g)?.length).toBe(1);
  });

  it.each([
    ["no repository", undefined],
    ["an invalid repository", "-bad/x"],
  ])("with %s, shows a placeholder, says to replace it and offers no Copy", (_name, repo) => {
    const html = renderToStaticMarkup(<ActionInstall actionRepo={repo} />);
    expect(html).toContain("uses: &lt;owner&gt;/&lt;repo&gt;/packages/action@v1");
    expect(html).toContain("Replace <code");
    expect(html).toMatch(/Replace <code[^>]*>&lt;owner&gt;\/&lt;repo&gt;<\/code> with the GitHub repository that publishes the Link Necromancer Action\./);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Copy");
    expect(html).not.toContain("-bad/x");
  });

  it("reads NEXT_PUBLIC_ACTION_REPO when no repository is passed", () => {
    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "octocat/link-necromancer");
    try {
      expect(renderToStaticMarkup(<ActionInstall />)).toContain("uses: octocat/link-necromancer/packages/action@v1");
      vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "");
      expect(renderToStaticMarkup(<ActionInstall />)).toContain("&lt;owner&gt;/&lt;repo&gt;");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("has no built-in repository name", () => {
    const source = readFileSync(fileURLToPath(new URL("../../components/ActionInstall.tsx", import.meta.url)), "utf8");
    expect(source).not.toMatch(/["'`][A-Za-z0-9-]+\/link-necromancer["'`]/);
  });

  it("writes a workflow with pr and patrol modes", () => {
    const s = workflowSnippet("o/r");
    expect(s).toContain("pull_request:");
    expect(s).toContain("schedule:");
    expect(s).toContain("'pr'");
    expect(s).toContain("'patrol'");
  });
});
