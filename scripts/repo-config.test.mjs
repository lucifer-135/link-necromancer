import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXCLUDE,
  createGit,
  matchesAny,
  parseConfigText,
  selectFiles,
} from "../packages/core/dist/node/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = path.join(root, "necromancer.config.json");

/** Globs for files whose links are planted or are test data (release design, "Own config"). */
const PLANTED = [
  "fixtures/**",
  "examples/**",
  "apps/web/demo/**",
  "**/tests/**",
  ".kiro/specs/**",
  "tools/accuracy/links.json",
];

describe("necromancer.config.json for this repository", () => {
  const text = fs.readFileSync(CONFIG, "utf8");
  const json = JSON.parse(text);

  it("parses with no warnings", () => {
    const { warnings } = parseConfigText(text, "necromancer.config.json");
    expect(warnings).toEqual([]);
  });

  it("names a $schema only when that file is committed", () => {
    if (json.$schema !== undefined) {
      expect(fs.existsSync(path.resolve(root, json.$schema))).toBe(true);
    }
  });

  it("excludes the planted and test-data globs and keeps the default excludes", () => {
    const { config } = parseConfigText(text, "necromancer.config.json");
    for (const glob of [...PLANTED, ...DEFAULT_EXCLUDE]) expect(config.exclude).toContain(glob);
  });

  it("matches sample paths as intended", () => {
    const { config } = parseConfigText(text, "necromancer.config.json");
    for (const p of [
      "fixtures/core/a.md",
      "examples/haunted-docs/README.md",
      "apps/web/demo/result.json",
      "packages/core/tests/x/README.md",
      "apps/web/tests/a.html",
      ".kiro/specs/release/design.md",
      "tools/accuracy/links.json",
      "packages/cli/node_modules/x/README.md",
    ]) {
      expect(matchesAny(p, config.exclude), p).toBe(true);
    }
    for (const p of ["README.md", "docs/verdicts.md", "packages/cli/README.md", ".kiro/steering/product.md", ".github/workflows/links.yml"]) {
      expect(matchesAny(p, config.exclude), p).toBe(false);
    }
  });

  it("selects no file under an excluded glob when the repository is listed through git", async () => {
    const { config } = parseConfigText(text, "necromancer.config.json");
    const files = await selectFiles(root, ["."], { include: config.include, exclude: config.exclude }, createGit(root));
    expect(files).toContain("README.md");
    expect(files.filter((f) => matchesAny(f, PLANTED))).toEqual([]);
  });
});
