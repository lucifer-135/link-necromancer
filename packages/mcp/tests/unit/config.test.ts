import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_NECRO_CONFIG } from "@link-necromancer/core";
import { ToolError } from "../../src/errors.js";
import { MAX_CONFIG_BYTES, MCP_MAX_SEANCE_LINKS, loadWorkspaceConfig } from "../../src/config.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "necro-mcp-config-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  fs.writeFileSync(path.join(root, "necromancer.config.json"), text);
}

async function invalid(): Promise<ToolError> {
  try {
    await loadWorkspaceConfig(root);
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe("CONFIG_INVALID");
    return err as ToolError;
  }
  throw new Error("expected CONFIG_INVALID");
}

describe("loadWorkspaceConfig", () => {
  it("uses the defaults, with seance.maxLinks capped at 25, when there is no file", async () => {
    const config = await loadWorkspaceConfig(root);
    expect(config.seance).toEqual({ ...DEFAULT_NECRO_CONFIG.seance, maxLinks: 25 });
    expect(config.ignoreUrls).toEqual([]);
    expect(MCP_MAX_SEANCE_LINKS).toBe(25);
  });

  it("applies a valid file", async () => {
    write({
      ignoreUrls: ["https://internal.acme.dev/*"],
      seance: { driftThreshold: 0.7, maxLinks: 10, enabled: true },
      fix: { minConfidence: 0.95, pinDrift: true, style: "annotate" },
      failOnMinConfidence: 0.5,
      failOn: "ghost",
      timeoutMs: 5000,
    });
    const config = await loadWorkspaceConfig(root);
    expect(config.ignoreUrls).toEqual(["https://internal.acme.dev/*"]);
    expect(config.seance).toEqual({ enabled: true, driftThreshold: 0.7, maxLinks: 10 });
    expect(config.fix).toEqual({ minConfidence: 0.95, pinDrift: true, style: "annotate" });
    expect(config.failOnMinConfidence).toBe(0.5);
    expect(config.failOn).toBe("ghost");
    expect(config.timeoutMs).toBe(5000);
  });

  it("caps seance.maxLinks at 25", async () => {
    write({ seance: { maxLinks: 500 } });
    expect((await loadWorkspaceConfig(root)).seance.maxLinks).toBe(25);
  });

  it("ignores concurrency and unknown keys", async () => {
    write({ concurrency: { global: 64, perHost: 16 }, somethingElse: 1, include: ["x/**"] });
    const config = await loadWorkspaceConfig(root);
    expect(config.concurrency).toEqual(DEFAULT_NECRO_CONFIG.concurrency);
    expect(config.include).toBeUndefined();
    expect(config).not.toHaveProperty("somethingElse");
  });

  it("ignores a __proto__ key without polluting objects", async () => {
    write('{"__proto__": {"polluted": true}, "seance": {"__proto__": {"x": 1}, "maxLinks": 3}}');
    const config = await loadWorkspaceConfig(root);
    expect(config.seance.maxLinks).toBe(3);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("accepts a file of exactly 64 KiB and rejects a larger one", async () => {
    expect(MAX_CONFIG_BYTES).toBe(64 * 1024);
    const base = '{"timeoutMs": 2000}';
    write(base + " ".repeat(MAX_CONFIG_BYTES - base.length));
    expect((await loadWorkspaceConfig(root)).timeoutMs).toBe(2000);
    write(base + " ".repeat(MAX_CONFIG_BYTES - base.length + 1));
    const err = await invalid();
    expect(err.message).toMatch(/64 KiB/);
  });

  it("rejects an ignoreUrls pattern with a control character", async () => {
    write({ ignoreUrls: ["https://a.dev/\u0007*"] });
    await invalid();
  });

  it.each([
    [{ seance: { driftThreshold: 1.5 } }],
    [{ fix: { minConfidence: -0.1 } }],
    [{ seance: { maxLinks: 0 } }],
    [{ seance: { maxLinks: 2.5 } }],
    [{ timeoutMs: 999 }],
    [{ timeoutMs: 30_001 }],
    [{ failOnMinConfidence: 2 }],
    [{ failOn: "everything" }],
    [{ fix: { style: "rewrite" } }],
    [{ seance: { enabled: "yes" } }],
    [{ ignoreUrls: "https://a.dev/*" }],
    [{ ignoreUrls: Array.from({ length: 201 }, (_, i) => `https://a${i}.dev/*`) }],
    [{ ignoreUrls: ["x".repeat(501)] }],
  ])("rejects out-of-range or mistyped values: %j", async (value) => {
    write(value);
    await invalid();
  });

  it("rejects a file that is not JSON or not an object", async () => {
    write("{ not json");
    await invalid();
    write("[1, 2]");
    await invalid();
  });

  it("rejects a binary file", async () => {
    fs.writeFileSync(path.join(root, "necromancer.config.json"), Buffer.from([0x7b, 0, 0x7d]));
    await invalid();
  });
});
