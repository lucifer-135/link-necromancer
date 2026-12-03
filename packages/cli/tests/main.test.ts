import { readFile } from "node:fs/promises";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REASON_CODE_VERDICT,
  resolveConfig,
  shouldFail,
  type Finding,
  type ReasonCode,
} from "@link-necromancer/core";
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE } from "@link-necromancer/core/node";
import * as prepareModule from "../src/commands/prepare.js";
import { run } from "../src/main.js";
import { harness, noNetworkPorts, removeDir, tempDir, writeFiles } from "./helpers.js";

const mocked: { findings?: Finding[]; throw?: Error } = {};

vi.mock("../src/commands/prepare.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/commands/prepare.js")>();
  return {
    ...original,
    prepare: vi.fn(async (...args: Parameters<typeof original.prepare>) => {
      if (mocked.throw) throw mocked.throw;
      if (mocked.findings) {
        const [opts, ctx] = args;
        const config = { ...ctx.config, ...(opts.failOn ? { failOn: opts.failOn } : {}) };
        return {
          config,
          files: [],
          result: { findings: mocked.findings, skippedSeanceCount: 0, durationMs: 0 },
          visible: mocked.findings,
          hiddenOccurrences: 0,
        };
      }
      return original.prepare(...args);
    }),
  };
});

let root: string;
beforeEach(async () => {
  root = await tempDir();
});
afterEach(async () => {
  mocked.findings = undefined;
  mocked.throw = undefined;
  vi.mocked(prepareModule.prepare).mockClear();
  await removeDir(root);
});

const REASONS = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];
const FAIL_ON = ["vampire", "ghost", "zombie", "none"] as const;

const findingArb: fc.Arbitrary<Finding> = fc
  .record({
    reasonCode: fc.constantFrom(...REASONS),
    confidence: fc.double({ min: 0, max: 1, noNaN: true }),
    n: fc.nat(1000),
  })
  .map(({ reasonCode, confidence, n }) => {
    const url = `https://h${n}.acme-tools.dev/p`;
    return {
      canonicalUrl: url,
      fragment: undefined,
      occurrences: [
        {
          url,
          rawUrl: url,
          canonicalUrl: url,
          fragment: undefined,
          file: "a.md",
          line: 1,
          col: 1,
          byteRange: { start: 0, end: url.length },
          nodeRange: { start: 0, end: url.length },
          kind: "inline-link",
          linkText: "x",
          linkedAt: undefined,
        },
      ],
      verdict: REASON_CODE_VERDICT[reasonCode],
      reasonCode,
      confidence,
      unverified: false,
      evidence: {},
      fixes: [],
      candidates: [],
      reRegistrationSignal: false,
    };
  });

describe("run", () => {
  it("property 1: scan exits 1 iff shouldFail(visible, config), else 0", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(findingArb, { maxLength: 6 }),
        fc.constantFrom(...FAIL_ON),
        fc.constantFrom("pretty", "json"),
        async (findings, failOn, format) => {
          mocked.findings = findings;
          const h = harness(root, noNetworkPorts());
          const code = await run(["scan", "--format", format, "--fail-on", failOn, "--no-seance"], h.deps);
          const config = { ...resolveConfig({}), include: [...DEFAULT_INCLUDE], exclude: [...DEFAULT_EXCLUDE], failOn };
          expect(code).toBe(shouldFail(findings, config) ? 1 : 0);
        },
      ),
      { numRuns: 60, seed: 1234 },
    );
  });

  it("help exits 0 and prints usage", async () => {
    for (const argv of [[], ["help"], ["--help"], ["scan", "--help"]]) {
      const h = harness(root, noNetworkPorts());
      expect(await run(argv, h.deps)).toBe(0);
      expect(h.stdout.text()).toContain("Usage:");
    }
  });

  it("a UsageError exits 2 with the message and usage on stderr", async () => {
    const h = harness(root, noNetworkPorts());
    expect(await run(["scan", "--fail-on", "wanderer"], h.deps)).toBe(2);
    expect(h.stderr.text()).toContain("--fail-on must be one of");
    expect(h.stderr.text()).toContain("Usage:");
    expect(h.stdout.text()).toBe("");
  });

  it("an invalid config (NecroError) exits 2 naming the key", async () => {
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ seance: { driftThreshold: 3 } }) });
    const h = harness(root, noNetworkPorts());
    expect(await run(["scan"], h.deps)).toBe(2);
    expect(h.stderr.text()).toContain("seance.driftThreshold");
  });

  it("a RepoError exits 2 with a sanitised message naming the path", async () => {
    const h = harness(root, noNetworkPorts());
    expect(await run(["scan", "--", "\u001b[31mred\u202e.md"], h.deps)).toBe(2);
    const err = h.stderr.text();
    expect(err).toContain("red.md");
    expect(err).not.toMatch(/[\u001b\u202e]/u);
  });

  it("a bad --changed-since ref exits 2", async () => {
    const h = harness(root, noNetworkPorts());
    expect(await run(["scan", "--changed-since", "HEAD"], h.deps)).toBe(2);
    expect(h.stderr.text()).toContain("git");
  });

  it("an unexpected error exits 2; the stack is shown only with NECRO_DEBUG=1", async () => {
    mocked.throw = new Error("boom \u001b]0;title\u0007");
    const quiet = harness(root, noNetworkPorts());
    expect(await run(["scan"], quiet.deps)).toBe(2);
    expect(quiet.stderr.text()).toContain("boom");
    expect(quiet.stderr.text()).not.toMatch(/\n\s+at /);
    expect(quiet.stderr.text()).not.toContain("\u001b");

    const debug = harness(root, noNetworkPorts(), { env: { NECRO_DEBUG: "1" } });
    expect(await run(["scan"], debug.deps)).toBe(2);
    expect(debug.stderr.text()).toMatch(/\n\s+at /);
  });

  it("bin.ts sets process.exitCode and never calls process.exit", async () => {
    const source = await readFile(new URL("../src/bin.ts", import.meta.url), "utf8");
    expect(source).toContain("process.exitCode =");
    expect(source).not.toMatch(/process\.exit\(/);
  });
});
