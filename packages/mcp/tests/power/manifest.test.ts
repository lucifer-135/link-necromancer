import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const POWER = fileURLToPath(new URL("../../../../powers/link-necromancer/", import.meta.url));

interface Manifest {
  $schema?: unknown;
  name?: unknown;
  version?: unknown;
  description?: unknown;
  author?: { name?: unknown };
  keywords?: unknown;
  repository?: unknown;
  license?: unknown;
}

function manifest(): Manifest {
  return JSON.parse(fs.readFileSync(path.join(POWER, "plugin.json"), "utf8")) as Manifest;
}

describe("plugin.json", () => {
  it("parses as JSON", () => {
    expect(() => manifest()).not.toThrow();
  });

  it("has the Agent Plugins fields", () => {
    const m = manifest();
    expect(m.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    expect(m.name).toBe("link-necromancer");
    expect(m.version).toMatch(
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    );
    expect(typeof m.description).toBe("string");
    expect((m.description as string).length).toBeGreaterThan(20);
    expect(typeof m.author?.name).toBe("string");
    expect((m.author?.name as string).length).toBeGreaterThan(0);
    expect(m.license).toBe("Apache-2.0");
    expect(typeof m.repository).toBe("string");
    expect((m.repository as string).length).toBeGreaterThan(0);
  });

  it("has every required keyword", () => {
    const keywords = manifest().keywords;
    expect(Array.isArray(keywords)).toBe(true);
    for (const k of ["link", "citation", "source", "dead link", "404", "archive", "README"]) {
      expect(keywords).toContain(k);
    }
  });

  it("is valid UTF-8 without a byte-order mark", () => {
    const bytes = fs.readFileSync(path.join(POWER, "plugin.json"));
    expect(bytes[0]).not.toBe(0xef);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).toBeTypeOf("string");
  });
});

describe("dev.kiro/INSTRUCTIONS.md", () => {
  const file = path.join(POWER, "dev.kiro", "INSTRUCTIONS.md");

  it("exists", () => {
    expect(fs.existsSync(file)).toBe(true);
  });

  it("names the setup steps and the approved-variables setting", () => {
    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain("LINK_NECROMANCER_HOME");
    expect(text).toContain("pnpm build");
    expect(text).toContain("pnpm install");
    expect(text).toContain("corepack enable");
    expect(text).toContain("Mcp Approved Env Vars");
    expect(text).toContain("GITHUB_TOKEN");
    expect(text).toContain("NECRO_WORKSPACE_ROOT");
    for (const tool of ["check_link", "resurrect_link", "seance", "scan_path"])
      expect(text).toContain(tool);
  });

  it("stays under 40 lines", () => {
    expect(fs.readFileSync(file, "utf8").trimEnd().split("\n").length).toBeLessThan(40);
  });
});

describe("power layout (R12.1)", () => {
  it("contains the four required files", () => {
    for (const f of [
      "plugin.json",
      "mcp.json",
      "skills/verify-sources/SKILL.md",
      "dev.kiro/INSTRUCTIONS.md",
    ]) {
      expect(fs.existsSync(path.join(POWER, f))).toBe(true);
    }
  });
});
