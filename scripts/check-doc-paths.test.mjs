import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./check-doc-paths.mjs", import.meta.url));

let repo;
let headSha;

function git(...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function write(rel, text) {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function run(...args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "doc-paths-"));
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  write("packages/core/src/index.ts", "export {};\n");
  write("docs/guide.md", "# Guide\n");
  write("links.lock", "{}\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  headSha = git("rev-parse", "HEAD");
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe("check-doc-paths", () => {
  it("fails on a missing path and prints file:line: path", () => {
    write("README.md", "# Title\n\nSee `packages/core/src/missing.ts` for details.\n");
    const { code, out } = run();
    expect(code).toBe(1);
    expect(out).toContain("README.md:3: packages/core/src/missing.ts");
  });

  it("fails on a missing link target, resolved from the file's folder", () => {
    write("docs/AI_USAGE.md", "# Use\n\n[spec](../packages/nope/README.md)\n");
    write("README.md", "# Title\n");
    const { code, out } = run();
    expect(code).toBe(1);
    expect(out).toContain("docs/AI_USAGE.md:3: ../packages/nope/README.md");
  });

  it("passes a tracked file, a tracked folder, a :12 suffix and a #anchor", () => {
    write(
      "README.md",
      [
        "# Title",
        "File `packages/core/src/index.ts` and folder `packages/core/` and `packages/core`.",
        "Line `packages/core/src/index.ts:12` and range `packages/core/src/index.ts:12-20`.",
        "Anchor [guide](docs/guide.md#setup) and [here](#title) and `links.lock`.",
        "Image ![pic](docs/guide.md) and link [lock](./links.lock).",
        "",
      ].join("\n"),
    );
    const { code, out } = run();
    expect(out).not.toMatch(/README\.md:\d+:/);
    expect(code).toBe(0);
  });

  it("ignores URLs, commands with spaces and <placeholders>", () => {
    write(
      "README.md",
      [
        "# Title",
        "[site](https://example.com/a/b.md) and `https://example.com/x/y.ts` and <https://example.com/>.",
        "Run `pnpm --filter @link-necromancer/core build` and `npx --yes <tarball-url> check <url>`.",
        "Route `/scan/<owner>/<repo>` and glob `fixtures/**` and `$HOME/x.md` and `{a,b}/c.ts`.",
        "[mail](mailto:someone@example.com)",
        "",
      ].join("\n"),
    );
    const { code, out } = run();
    expect(out).not.toMatch(/README\.md:\d+:/);
    expect(code).toBe(0);
  });

  it("ignores paths inside fenced code blocks", () => {
    write("README.md", "# Title\n\n```sh\ncat `packages/none/x.ts`\n```\n");
    expect(run().code).toBe(0);
  });

  it("fails on a missing Evidence commit and passes an existing one", () => {
    write("README.md", "# Title\n");
    const bad = "0123abc";
    write(
      "docs/AI_USAGE.md",
      [
        "| Feature | How it was used | Why it mattered | Evidence |",
        "|---|---|---|---|",
        `| Specs | specs | order | \`docs/guide.md\`, ${headSha.slice(0, 7)} |`,
        `| Hooks | hooks | checks | ${bad} |`,
        "",
      ].join("\n"),
    );
    const { code, out } = run();
    expect(code).toBe(1);
    expect(out).toContain(`docs/AI_USAGE.md:4: ${bad}`);
    expect(out).not.toContain("docs/AI_USAGE.md:3:");
  });

  it("does not treat hex in columns other than Evidence as a commit", () => {
    write("README.md", "| Figure | Value |\n|---|---|\n| hash | 0123abc |\n");
    expect(run().code).toBe(0);
  });

  it("skips a document that does not exist yet", () => {
    write("README.md", "# Title\n");
    expect(fs.existsSync(path.join(repo, "docs/AI_USAGE.md"))).toBe(false);
    expect(run().code).toBe(0);
  });

  it("does not count an untracked file as present", () => {
    write("packages/core/src/untracked.ts", "export {};\n");
    write("README.md", "# Title\n`packages/core/src/untracked.ts`\n");
    const { code, out } = run();
    expect(code).toBe(1);
    expect(out).toContain("README.md:2: packages/core/src/untracked.ts");
  });
});
