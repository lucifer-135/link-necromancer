import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "../instrumentation";

const SECRET = "q7Zt0pLm3Vx9Rb2Kc8Nd4Wf6Hj1Ys5Ga0Ue7Io3";
const TOKEN = "ghp_instrumentationToken0000000000000000";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function capture(): string[][] {
  const lines: string[][] = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String));
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String));
  });
  return lines;
}

describe("register", () => {
  it("warns once, naming the missing secret, when scans are off", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", "too-short-secret");
    vi.stubEnv("GITHUB_TOKEN", TOKEN);
    const lines = capture();
    await register();
    expect(lines).toEqual([
      ["Scans are off: this server has no NECRO_SERVER_SECRET set. See apps/web/README.md."],
    ]);
    expect(lines.flat().join("\n")).not.toContain("too-short-secret");
    expect(lines.flat().join("\n")).not.toContain(TOKEN);
  });

  it("names GITHUB_TOKEN when only the token is missing, without the secret value", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", SECRET);
    vi.stubEnv("GITHUB_TOKEN", "");
    const lines = capture();
    await register();
    expect(lines).toEqual([["Scans are off: this server has no GITHUB_TOKEN set. See apps/web/README.md."]]);
    expect(lines.flat().join("\n")).not.toContain(SECRET);
  });

  it("names both when both are missing", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    const lines = capture();
    await register();
    expect(lines).toEqual([
      ["Scans are off: this server has no NECRO_SERVER_SECRET or GITHUB_TOKEN set. See apps/web/README.md."],
    ]);
  });

  it("logs nothing when the server is configured", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", SECRET);
    vi.stubEnv("GITHUB_TOKEN", TOKEN);
    const lines = capture();
    await register();
    expect(lines).toEqual([]);
  });

  it("does nothing in the edge runtime, which has no node:crypto", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    const lines = capture();
    await register();
    expect(lines).toEqual([]);
  });
});
