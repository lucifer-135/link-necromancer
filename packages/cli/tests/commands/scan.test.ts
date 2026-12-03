import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatReport, resolveConfig } from "@link-necromancer/core";
import { BASELINE_PATH, fingerprint, serializeBaseline } from "@link-necromancer/core/node";
import { createContext } from "../../src/commands/prepare.js";
import { scanCommand } from "../../src/commands/scan.js";
import { LOREM, fakePorts, harness, html, removeDir, sink, tempDir, writeFiles, type Harness } from "../helpers.js";

const ALIVE = "https://docs.acme-tools.dev/guide";
const GONE = "https://docs.acme-tools.dev/old";
const pages = { [ALIVE]: html("Guide", LOREM) };

let root: string;
beforeEach(async () => {
  root = await tempDir();
  await writeFiles(root, { "docs/a.md": `# Docs\n\n[guide](${ALIVE})\n\n[old](${GONE})\n` });
});
afterEach(async () => {
  await removeDir(root);
});

type ScanCmd = Parameters<typeof scanCommand>[0];
function cmd(extra: Partial<ScanCmd> = {}): ScanCmd {
  return { name: "scan", paths: [], format: "pretty", seance: false, baseline: true, ...extra };
}

async function runScan(extra: Partial<ScanCmd>, h: Harness = harness(root, fakePorts({ pages }))) {
  const ctx = await createContext(h.deps);
  const code = await scanCommand(cmd(extra), ctx);
  return { code, out: h.stdout.text(), err: h.stderr.text() };
}

describe("scan", () => {
  it("prints the pretty report by default", async () => {
    const { code, out } = await runScan({});
    expect(code).toBe(0);
    expect(out).toContain("Link Necromancer:");
    expect(out).toContain("GHOST");
    expect(out).toContain("docs/a.md:5:");
    expect(out).not.toContain("\u001b[");
  });

  it("colours pretty output only on a TTY without NO_COLOR", async () => {
    const tty = sink(true);
    const h = harness(root, fakePorts({ pages }), { stdout: tty });
    h.stdout = tty;
    expect((await runScan({}, h)).out).toContain("\u001b[");

    const noColor = sink(true);
    const h2 = harness(root, fakePorts({ pages }), { stdout: noColor, env: { NO_COLOR: "1" } });
    h2.stdout = noColor;
    expect((await runScan({}, h2)).out).not.toContain("\u001b[");
  });

  it.each(["json", "sarif", "markdown"] as const)("formats %s with core formatReport", async (format) => {
    const { code, out } = await runScan({ format });
    expect(code).toBe(0);
    if (format !== "markdown") expect(() => JSON.parse(out) as unknown).not.toThrow();
    // Same bytes as core produces for the same findings.
    const h = harness(root, fakePorts({ pages }));
    const ctx = await createContext(h.deps);
    const { prepare } = await import("../../src/commands/prepare.js");
    const p = await prepare({ paths: [], seance: false, baseline: true }, ctx);
    const expected = formatReport(p.visible, format, p.config);
    const normalize = (s: string): string => s.replace(/"durationMs":\s*\d+/g, "").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "");
    expect(normalize(out)).toBe(normalize(expected));
  });

  it("json output carries file:line for each occurrence", async () => {
    const { out } = await runScan({ format: "json" });
    expect(out).toContain("docs/a.md");
    expect(out).toContain(GONE);
  });

  it("--output writes the report to a file without colour", async () => {
    const tty = sink(true);
    const h = harness(root, fakePorts({ pages }), { stdout: tty });
    h.stdout = tty;
    const { out } = await runScan({ output: "report.txt" }, h);
    expect(out).toBe("");
    const written = await readFile(join(root, "report.txt"), "utf8");
    expect(written).toContain("Link Necromancer:");
    expect(written).not.toContain("\u001b[");
  });

  it("reports the hidden count on stderr; machine formats hold only visible findings", async () => {
    await writeFiles(root, { [BASELINE_PATH]: serializeBaseline([fingerprint("docs/a.md", GONE, "http-404")]) });
    const { out, err } = await runScan({ format: "json" });
    expect(err).toContain("1 occurrence hidden by the baseline");
    expect(out).not.toContain(GONE);
  });

  it("exit code follows shouldFail on the visible findings", async () => {
    expect((await runScan({})).code).toBe(0);
    expect((await runScan({ failOn: "ghost" })).code).toBe(1);
    expect((await runScan({ failOn: "none" })).code).toBe(0);
    await writeFiles(root, { [BASELINE_PATH]: serializeBaseline([fingerprint("docs/a.md", GONE, "http-404")]) });
    expect((await runScan({ failOn: "ghost" })).code).toBe(0);
    expect((await runScan({ failOn: "ghost", baseline: false })).code).toBe(1);
    expect(resolveConfig({}).failOn).toBe("vampire");
  });

  it("uses failOn from the config when no flag is given", async () => {
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ failOn: "ghost" }) });
    expect((await runScan({})).code).toBe(1);
  });
});
