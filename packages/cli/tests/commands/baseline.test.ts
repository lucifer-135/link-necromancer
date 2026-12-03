import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BASELINE_PATH, fingerprint, parseBaseline, serializeBaseline } from "@link-necromancer/core/node";
import { baselineCommand } from "../../src/commands/baseline.js";
import { createContext } from "../../src/commands/prepare.js";
import { scanCommand } from "../../src/commands/scan.js";
import { LOREM, fakePorts, harness, html, removeDir, tempDir, writeFiles } from "../helpers.js";

const ALIVE = "https://docs.acme-tools.dev/guide";
const GONE = "https://docs.acme-tools.dev/old";
const GONE2 = "https://gone.acme-tools.dev/x";
const pages = { [ALIVE]: html("Guide", LOREM) };

let root: string;
beforeEach(async () => {
  root = await tempDir();
});
afterEach(async () => {
  await removeDir(root);
});

async function baseline(paths: string[] = []) {
  const h = harness(root, fakePorts({ pages }));
  const code = await baselineCommand({ name: "baseline", paths, seance: false }, await createContext(h.deps));
  return { code, out: h.stdout.text(), err: h.stderr.text() };
}

async function readBaseline(): Promise<string> {
  return readFile(join(root, BASELINE_PATH), "utf8");
}

describe("baseline", () => {
  it("writes .necromancer/baseline.json, creating the directory", async () => {
    await writeFiles(root, { "a.md": `[old](${GONE})\n[guide](${ALIVE})\n`, "b.md": `[x](${GONE2})\n` });
    const { code, err } = await baseline();
    expect(code).toBe(0);
    const text = await readBaseline();
    expect([...parseBaseline(text)].sort()).toEqual(
      [fingerprint("a.md", GONE, "http-404"), fingerprint("b.md", GONE2, "dns-nxdomain")].sort(),
    );
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain("\r");
    expect(err).toContain("2 fingerprints");
  });

  it("gives byte-identical output for the same findings in any order", async () => {
    await writeFiles(root, { "a.md": `[old](${GONE})\n[x](${GONE2})\n` });
    await baseline();
    const first = await readBaseline();
    await writeFiles(root, { "a.md": `[x](${GONE2})\n[old](${GONE})\n` });
    await baseline();
    expect(await readBaseline()).toBe(first);
  });

  it("ignores the existing baseline while scanning", async () => {
    await writeFiles(root, {
      "a.md": `[old](${GONE})\n`,
      [BASELINE_PATH]: serializeBaseline([fingerprint("a.md", GONE, "http-404")]),
    });
    await baseline();
    expect([...parseBaseline(await readBaseline())]).toEqual([fingerprint("a.md", GONE, "http-404")]);
  });

  it("a following scan hides exactly the baselined occurrences", async () => {
    await writeFiles(root, { "a.md": `[old](${GONE})\n` });
    await baseline();
    await writeFiles(root, { "a.md": `[old](${GONE})\n`, "b.md": `[old](${GONE})\n` });

    const h = harness(root, fakePorts({ pages }));
    const code = await scanCommand(
      { name: "scan", paths: [], format: "json", seance: false, baseline: true, failOn: "ghost" },
      await createContext(h.deps),
    );
    expect(code).toBe(1);
    expect(h.stderr.text()).toContain("1 occurrence hidden by the baseline");
    const out = h.stdout.text();
    expect(out).toContain("b.md");
    expect(out).not.toContain('"a.md"');
  });
});
