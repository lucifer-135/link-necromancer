import { hkdfSync } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SCANS_OFF_MESSAGE, deriveKeys, loadServerConfig } from "../lib/server-config";

const SECRET = "s".repeat(32);
const TOKEN = "ghp_exampletokenvalue";

describe("deriveKeys", () => {
  it("uses HKDF-SHA256 with the scan-token/v1 and target-tag/v1 labels", () => {
    const keys = deriveKeys(SECRET);
    const expectedToken = Buffer.from(
      hkdfSync("sha256", SECRET, "link-necromancer/web", "scan-token/v1", 32),
    );
    const expectedTag = Buffer.from(
      hkdfSync("sha256", SECRET, "link-necromancer/web", "target-tag/v1", 32),
    );
    expect(keys.token.equals(expectedToken)).toBe(true);
    expect(keys.tag.equals(expectedTag)).toBe(true);
    expect(keys.token.length).toBe(32);
    expect(keys.tag.length).toBe(32);
  });

  it("property 14: token and tag keys differ for every secret", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 32, maxLength: 80 }), (secret) => {
        const k = deriveKeys(secret);
        expect(k.token.equals(k.tag)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

describe("loadServerConfig", () => {
  it("tells visitors that scans are off and the demo scan still opens, without a variable name", () => {
    expect(SCANS_OFF_MESSAGE).toBe("Scans are off on this server. You can still open the demo scan.");
  });

  it("returns keys, token and demo repo when configured", () => {
    const cfg = loadServerConfig({
      NECRO_SERVER_SECRET: SECRET,
      GITHUB_TOKEN: TOKEN,
      NEXT_PUBLIC_DEMO_REPO: "octocat/demo",
    });
    expect(cfg.ok).toBe(true);
    if (!cfg.ok) return;
    expect(cfg.githubToken).toBe(TOKEN);
    expect(cfg.demoRepo).toBe("octocat/demo");
    expect(cfg.keys.token.equals(deriveKeys(SECRET).token)).toBe(true);
  });

  it("counts a 31-character secret as missing", () => {
    const cfg = loadServerConfig({ NECRO_SERVER_SECRET: "x".repeat(31), GITHUB_TOKEN: TOKEN });
    expect(cfg).toEqual({
      ok: false,
      missing: ["NECRO_SERVER_SECRET"],
      message: SCANS_OFF_MESSAGE,
      logMessage: "Scans are off: this server has no NECRO_SERVER_SECRET set. See apps/web/README.md.",
    });
  });

  it("names only GITHUB_TOKEN when only the token is missing", () => {
    const cfg = loadServerConfig({ NECRO_SERVER_SECRET: SECRET, GITHUB_TOKEN: "" });
    expect(cfg).toEqual({
      ok: false,
      missing: ["GITHUB_TOKEN"],
      message: SCANS_OFF_MESSAGE,
      logMessage: "Scans are off: this server has no GITHUB_TOKEN set. See apps/web/README.md.",
    });
  });

  it("names both variables joined by 'or' when both are missing", () => {
    const cfg = loadServerConfig({});
    expect(cfg).toEqual({
      ok: false,
      missing: ["NECRO_SERVER_SECRET", "GITHUB_TOKEN"],
      message: SCANS_OFF_MESSAGE,
      logMessage:
        "Scans are off: this server has no NECRO_SERVER_SECRET or GITHUB_TOKEN set. See apps/web/README.md.",
    });
  });

  it("memoises the result for the same environment values", () => {
    const env = { NECRO_SERVER_SECRET: SECRET, GITHUB_TOKEN: TOKEN };
    expect(loadServerConfig(env)).toBe(loadServerConfig({ ...env }));
  });

  it("property 15: scans off names exactly the missing variables and no value", () => {
    const secret = fc.option(fc.string({ maxLength: 60 }), { nil: undefined });
    const token = fc.option(fc.string({ maxLength: 40 }), { nil: undefined });
    fc.assert(
      fc.property(secret, token, (s, t) => {
        const cfg = loadServerConfig({ NECRO_SERVER_SECRET: s, GITHUB_TOKEN: t });
        const secretMissing = s === undefined || s.length < 32;
        const tokenMissing = t === undefined || t.trim() === "";
        if (!secretMissing && !tokenMissing) {
          expect(cfg.ok).toBe(true);
          return;
        }
        expect(cfg.ok).toBe(false);
        if (cfg.ok) return;
        const expected = [
          ...(secretMissing ? ["NECRO_SERVER_SECRET"] : []),
          ...(tokenMissing ? ["GITHUB_TOKEN"] : []),
        ];
        expect(cfg.missing).toEqual(expected);
        const template = `Scans are off: this server has no ${expected.join(" or ")} set. See apps/web/README.md.`;
        // Visitors read fixed words with no variable name; only the log line names the missing ones.
        expect(cfg.message).toBe(SCANS_OFF_MESSAGE);
        expect(cfg.message).not.toMatch(/NECRO_SERVER_SECRET|GITHUB_TOKEN/);
        expect(cfg.logMessage).toBe(template);
        // The messages are fixed text: no variable value can be part of them.
        expect(JSON.stringify(cfg)).toBe(
          JSON.stringify({ ok: false, missing: expected, message: SCANS_OFF_MESSAGE, logMessage: template }),
        );
      }),
      { numRuns: 300 },
    );
  });
});
