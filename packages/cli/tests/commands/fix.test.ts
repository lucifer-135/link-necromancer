import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as core from "@link-necromancer/core";
import { BASELINE_PATH, fingerprint, serializeBaseline } from "@link-necromancer/core/node";
import { fixCommand } from "../../src/commands/fix.js";
import { createContext } from "../../src/commands/prepare.js";
import { run } from "../../src/main.js";
import {
  LOREM,
  fakePorts,
  harness,
  html,
  removeDir,
  snapshotTree,
  tempDir,
  writeFiles,
  type Harness,
} from "../helpers.js";

const hooks: { afterResurrect?: () => Promise<void> } = {};

vi.mock("@link-necromancer/core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@link-necromancer/core")>();
  return {
    ...original,
    resurrect: vi.fn(async (...args: Parameters<typeof original.resurrect>) => {
      const out = await original.resurrect(...args);
      await hooks.afterResurrect?.();
      return out;
    }),
  };
});

const HTTPS = "https://docs.acme-tools.dev/guide";
const HTTP = "http://docs.acme-tools.dev/guide";
const ALIVE = "https://docs.acme-tools.dev/about";
const pages = {
  [HTTP]: { status: 301, headers: { location: HTTPS } },
  [HTTPS]: html("Guide", LOREM),
  [ALIVE]: html("About", LOREM),
};
const DOC = `# Docs\n\nRead [the guide](${HTTP}) first.\n\n[about](${ALIVE})\n`;

let root: string;
beforeEach(async () => {
  root = await tempDir();
  await writeFiles(root, { "docs/a.md": DOC });
});
afterEach(async () => {
  hooks.afterResurrect = undefined;
  vi.mocked(core.resurrect).mockClear();
  await removeDir(root);
});

type FixCmd = Parameters<typeof fixCommand>[0];
function cmd(extra: Partial<FixCmd> = {}): FixCmd {
  return { name: "fix", paths: [], dryRun: false, seance: false, baseline: true, ...extra };
}

async function runFix(extra: Partial<FixCmd>, h: Harness = harness(root, fakePorts({ pages }))) {
  const ctx = await createContext(h.deps);
  const code = await fixCommand(cmd(extra), ctx);
  return { code, out: h.stdout.text(), err: h.stderr.text() };
}

describe("fix", () => {
  it("calls resurrect only for actionable findings with no fixes", async () => {
    await runFix({ dryRun: true });
    const calls = vi.mocked(core.resurrect).mock.calls;
    expect(calls.length).toBe(1);
    for (const [finding] of calls) {
      expect(["vampire", "ghost", "zombie", "wanderer"]).toContain(finding.verdict);
      expect(finding.fixes).toEqual([]);
    }
  });

  it("--dry-run prints the patch and writes no file", async () => {
    const before = await snapshotTree(root);
    const { code, out } = await runFix({ dryRun: true });
    expect(code).toBe(0);
    expect(out).toContain(`-Read [the guide](${HTTP}) first.`);
    expect(out).toContain(`+Read [the guide](${HTTPS}) first.`);
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("--dry-run prints nothing when no fix applies", async () => {
    await writeFiles(root, { "docs/a.md": `[about](${ALIVE})\n` });
    const before = await snapshotTree(root);
    const { code, out } = await runFix({ dryRun: true });
    expect(code).toBe(0);
    expect(out).toBe("");
    expect(await snapshotTree(root)).toEqual(before);
  });

  it("applies the fix, changing only the URL bytes, and prints the patched files", async () => {
    const { code, out } = await runFix({});
    expect(code).toBe(0);
    expect(await readFile(join(root, "docs/a.md"), "utf8")).toBe(DOC.replace(HTTP, HTTPS));
    expect(out).toContain("docs/a.md");
    expect(out).toMatch(/Patched 1 file/);
    expect(out).toMatch(/0 fixes skipped/);
  });

  it("--min-confidence below 0.9 warns on stderr", async () => {
    const { err } = await runFix({ dryRun: true, minConfidence: 0.5 });
    expect(err).toContain("--min-confidence 0.5 is below 0.9");
  });

  it("a high --min-confidence skips the fix and counts it", async () => {
    const { out } = await runFix({ minConfidence: 1 });
    expect(await readFile(join(root, "docs/a.md"), "utf8")).toBe(DOC);
    expect(out).toMatch(/Patched 0 files/);
    expect(out).toMatch(/1 fix skipped/);
  });

  it("does not fix baselined findings", async () => {
    await writeFiles(root, {
      [BASELINE_PATH]: serializeBaseline([fingerprint("docs/a.md", HTTP, "https-upgrade")]),
    });
    await runFix({});
    expect(vi.mocked(core.resurrect)).not.toHaveBeenCalled();
    expect(await readFile(join(root, "docs/a.md"), "utf8")).toBe(DOC);
  });

  it("PATCH_CONFLICT gives exit 2 and writes nothing", async () => {
    const changed = DOC.replace("Read [the guide](http://docs", "Read [the guide](http://www.docs");
    hooks.afterResurrect = async () => {
      await writeFile(join(root, "docs/a.md"), changed, "utf8");
    };
    const h = harness(root, fakePorts({ pages }));
    const code = await run(["fix"], h.deps);
    expect(code).toBe(2);
    expect(h.stderr.text()).toContain("no longer matches");
    expect(await readFile(join(root, "docs/a.md"), "utf8")).toBe(changed);
  });
});
