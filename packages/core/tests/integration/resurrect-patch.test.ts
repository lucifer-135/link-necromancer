/**
 * Offline end-to-end flows over recorded scenarios: resurrection (live
 * redirect and snapshot pin), patching an applied fix without touching any
 * other byte, and the `shouldFail` threshold.
 */

import path from "node:path";
import { describe, expect, it } from "vitest";
import { resurrect } from "../../src/resurrect/index.js";
import { applyFixes, type PatchIo } from "../../src/patch/index.js";
import { shouldFail } from "../../src/report/should-fail.js";
import { scan } from "../../src/scan.js";
import type { Finding } from "../../src/types.js";
import { fixtureNet, loadScenarios, type Scenario } from "./support/fixture-net.js";
import { runScenario, VIRTUAL_ROOT } from "./support/run-scenario.js";

const byName = new Map(loadScenarios().map((s) => [s.name, s]));

function scenario(name: string): Scenario {
  const s = byName.get(name);
  if (!s) throw new Error(`missing scenario ${name}`);
  return s;
}

async function findingOf(name: string): Promise<Finding> {
  const run = await runScenario(scenario(name));
  try {
    return run.finding;
  } finally {
    await run.net.close();
  }
}

describe("resurrection", () => {
  for (const name of ["resurrection-live-redirect", "resurrection-snapshot-pin"]) {
    it(`${name}: first candidate is the recorded fix`, { timeout: 20_000 }, async () => {
      const s = scenario(name);
      const expected = s.expect.firstFix;
      expect(expected, `${name} records firstFix`).toBeDefined();
      const run = await runScenario(s);
      try {
        const fixes = await resurrect(run.finding, run.net.ports, s.config ?? {});
        expect(run.net.misses).toEqual([]);
        expect(fixes[0]).toMatchObject(expected!);
      } finally {
        await run.net.close();
      }
    });
  }
});

describe("patching a resurrected link", () => {
  it(
    "replaces only the URL bytes and keeps BOM, CRLF and non-ASCII text",
    { timeout: 20_000 },
    async () => {
      const s = scenario("resurrection-snapshot-pin");
      const before = "\uFEFF# Café notes\r\n\r\nRead [the guide](";
      const after = ") — it is ünchanged.\r\nNext line stays.\r\n";
      const original = Buffer.from(`${before}${s.url}${after}`, "utf8");
      const net = fixtureNet(s, { linkedAt: s.linkedAt ? new Date(s.linkedAt) : null });
      try {
        const files = new Map<string, Buffer>([["notes.md", original]]);
        const io: PatchIo = {
          readFile: async (f) => {
            const b = files.get(f);
            if (!b) throw new Error(`no file ${f}`);
            return b;
          },
          writeFile: async (f, data) => {
            files.set(f, data);
          },
        };
        const result = await scan(["notes.md"], s.config ?? {}, net.ports, {
          rootDir: VIRTUAL_ROOT,
          readFile: async (p) =>
            io.readFile(path.relative(VIRTUAL_ROOT, p).split(path.sep).join("/")),
        });
        const finding = result.findings[0]!;
        finding.fixes = await resurrect(finding, net.ports, s.config ?? {});
        const fix = finding.fixes[0]!;
        expect(fix.autoApply).toBe(true);

        const summary = await applyFixes(result.findings, s.config?.fix ?? {}, false, io);
        expect(summary.patchedFiles).toEqual(["notes.md"]);
        const patched = files.get("notes.md")!;
        const head = Buffer.from(before, "utf8");
        const tail = Buffer.from(after, "utf8");
        expect(patched.subarray(0, head.length).equals(head)).toBe(true);
        expect(patched.subarray(patched.length - tail.length).equals(tail)).toBe(true);
        expect(patched.subarray(head.length, patched.length - tail.length).toString("utf8")).toBe(
          fix.url,
        );

        // A second run finds the bytes already patched and changes nothing.
        const again = await applyFixes(result.findings, s.config?.fix ?? {}, false, io);
        expect(again.patchedFiles).toEqual([]);
        expect(files.get("notes.md")!.equals(patched)).toBe(true);
        expect(net.misses).toEqual([]);
      } finally {
        await net.close();
      }
    },
  );
});

describe("shouldFail threshold", () => {
  it(
    "fails on a confident vampire and not below failOnMinConfidence",
    { timeout: 20_000 },
    async () => {
      const parked = await findingOf("vampire-parked");
      const unverified = await findingOf("vampire-reregistered-unverified");
      const ghost = await findingOf("ghost-404");
      const unknown = await findingOf("unknown-http-403");

      expect(parked.confidence).toBeCloseTo(0.9, 5);
      expect(unverified.confidence).toBeCloseTo(0.6, 5);

      expect(shouldFail([parked], {})).toBe(true);
      expect(shouldFail([parked], { failOnMinConfidence: 0.95 })).toBe(false);
      expect(shouldFail([unverified], {})).toBe(false);
      expect(shouldFail([unverified], { failOnMinConfidence: 0.6 })).toBe(true);
      expect(shouldFail([ghost], {})).toBe(false);
      expect(shouldFail([ghost], { failOn: "ghost" })).toBe(true);
      expect(shouldFail([unknown], { failOn: "wanderer", failOnMinConfidence: 0 })).toBe(false);
      expect(shouldFail([parked, ghost], { failOn: "none" })).toBe(false);
    },
  );
});
