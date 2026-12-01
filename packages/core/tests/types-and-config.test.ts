import { describe, it, expect } from "vitest";
import { NecroError, type NecroConfig } from "../src/config.js";
import {
  DEFAULT_NECRO_CONFIG,
  resolveConfig,
} from "../src/config.js";

// ── NecroError ────────────────────────────────────────────────────────────────

describe("NecroError", () => {
  it("extends Error", () => {
    const err = new NecroError("bad config", "INVALID_CONFIG");
    expect(err).toBeInstanceOf(Error);
  });

  it("has name 'NecroError'", () => {
    const err = new NecroError("bad config", "INVALID_CONFIG");
    expect(err.name).toBe("NecroError");
  });

  it("carries the message", () => {
    const err = new NecroError("test message", "PATCH_CONFLICT");
    expect(err.message).toBe("test message");
  });

  it("carries the code", () => {
    const cases = [
      "INVALID_CONFIG",
      "UNSUPPORTED_FORMAT",
      "PATCH_CONFLICT",
    ] as const;
    for (const code of cases) {
      const err = new NecroError("msg", code);
      expect(err.code).toBe(code);
    }
  });
});

// ── Default config values ─────────────────────────────────────────────────────

describe("DEFAULT_NECRO_CONFIG", () => {
  it("failOnMinConfidence defaults to 0.8", () => {
    expect(DEFAULT_NECRO_CONFIG.failOnMinConfidence).toBe(0.8);
  });

  it("seance.driftThreshold defaults to 0.6", () => {
    expect(DEFAULT_NECRO_CONFIG.seance?.driftThreshold).toBe(0.6);
  });

  it("seance.maxLinks defaults to 100", () => {
    expect(DEFAULT_NECRO_CONFIG.seance?.maxLinks).toBe(100);
  });

  it("seance.enabled defaults to true", () => {
    expect(DEFAULT_NECRO_CONFIG.seance?.enabled).toBe(true);
  });

  it("fix.minConfidence defaults to 0.9", () => {
    expect(DEFAULT_NECRO_CONFIG.fix?.minConfidence).toBe(0.9);
  });

  it("fix.style defaults to 'replace'", () => {
    expect(DEFAULT_NECRO_CONFIG.fix?.style).toBe("replace");
  });

  it("fix.pinDrift defaults to false", () => {
    expect(DEFAULT_NECRO_CONFIG.fix?.pinDrift).toBe(false);
  });

  it("concurrency.global defaults to 16", () => {
    expect(DEFAULT_NECRO_CONFIG.concurrency?.global).toBe(16);
  });

  it("concurrency.perHost defaults to 2", () => {
    expect(DEFAULT_NECRO_CONFIG.concurrency?.perHost).toBe(2);
  });

  it("timeoutMs defaults to 10000", () => {
    expect(DEFAULT_NECRO_CONFIG.timeoutMs).toBe(10000);
  });

  it("failOn defaults to 'vampire'", () => {
    expect(DEFAULT_NECRO_CONFIG.failOn).toBe("vampire");
  });

  it("format defaults to 'json'", () => {
    expect(DEFAULT_NECRO_CONFIG.format).toBe("json");
  });
});

// ── resolveConfig merges user overrides onto defaults ─────────────────────────

describe("resolveConfig", () => {
  it("returns defaults when called with empty config", () => {
    const cfg = resolveConfig({});
    expect(cfg.failOnMinConfidence).toBe(0.8);
    expect(cfg.seance?.driftThreshold).toBe(0.6);
    expect(cfg.fix?.minConfidence).toBe(0.9);
    expect(cfg.concurrency?.global).toBe(16);
    expect(cfg.timeoutMs).toBe(10000);
  });

  it("merges top-level scalar overrides", () => {
    const cfg = resolveConfig({ timeoutMs: 5000, failOnMinConfidence: 0.7 });
    expect(cfg.timeoutMs).toBe(5000);
    expect(cfg.failOnMinConfidence).toBe(0.7);
    // other defaults preserved
    expect(cfg.failOn).toBe("vampire");
  });

  it("merges nested seance overrides without clobbering other seance fields", () => {
    const cfg = resolveConfig({ seance: { driftThreshold: 0.75 } });
    expect(cfg.seance?.driftThreshold).toBe(0.75);
    // maxLinks and enabled survive the merge
    expect(cfg.seance?.maxLinks).toBe(100);
    expect(cfg.seance?.enabled).toBe(true);
  });

  it("merges nested fix overrides", () => {
    const cfg = resolveConfig({ fix: { minConfidence: 0.95, pinDrift: true } });
    expect(cfg.fix?.minConfidence).toBe(0.95);
    expect(cfg.fix?.pinDrift).toBe(true);
    expect(cfg.fix?.style).toBe("replace");
  });

  it("accepts failOn: 'none'", () => {
    const cfg = resolveConfig({ failOn: "none" });
    expect(cfg.failOn).toBe("none");
  });
});

// ── Type-level checks via compile-time assignability ────────────────────────
// (These are run, but their purpose is to prove TS types are compatible.)

describe("NecroConfig type shape", () => {
  it("accepts a valid full config object", () => {
    const cfg: NecroConfig = {
      ignoreUrls: ["^https://example\\.com"],
      seance: { enabled: true, driftThreshold: 0.6, maxLinks: 50 },
      fix: { minConfidence: 0.9, pinDrift: false, style: "replace" },
      failOnMinConfidence: 0.8,
      format: "sarif",
      concurrency: { global: 16, perHost: 2 },
      timeoutMs: 10000,
      failOn: "ghost",
    };
    expect(cfg).toBeDefined();
  });

  it("accepts an empty config (all optional)", () => {
    const cfg: NecroConfig = {};
    expect(cfg).toBeDefined();
  });
});
