import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const POWER = fileURLToPath(new URL("../../../../powers/link-necromancer/", import.meta.url));

interface ServerEntry {
  type?: unknown;
  command?: unknown;
  args?: unknown;
  env?: Record<string, unknown>;
}

interface McpJson {
  $schema?: unknown;
  mcpServers?: Record<string, ServerEntry>;
}

function mcpJson(): McpJson {
  return JSON.parse(fs.readFileSync(path.join(POWER, "mcp.json"), "utf8")) as McpJson;
}

function powerFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? powerFiles(p) : [p];
  });
}

describe("mcp.json", () => {
  it("parses and declares the Agent Plugins MCP schema", () => {
    expect(mcpJson().$schema).toBe("https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  });

  it("defines exactly one stdio server named link-necromancer", () => {
    const servers = mcpJson().mcpServers ?? {};
    expect(Object.keys(servers)).toEqual(["link-necromancer"]);
    expect(servers["link-necromancer"].type).toBe("stdio");
  });

  it("runs node on the built server entry in the clone", () => {
    const s = (mcpJson().mcpServers ?? {})["link-necromancer"];
    expect(s.command).toBe("node");
    expect(Array.isArray(s.args)).toBe(true);
    const args = s.args as unknown[];
    expect(args).toHaveLength(1);
    expect(typeof args[0]).toBe("string");
    expect((args[0] as string).endsWith("packages/mcp/dist/server.js")).toBe(true);
    expect(args[0]).toBe("${LINK_NECROMANCER_HOME}/packages/mcp/dist/server.js");
  });

  it("passes GITHUB_TOKEN through a reference, and every env value is a ${...} reference", () => {
    const env = (mcpJson().mcpServers ?? {})["link-necromancer"].env ?? {};
    expect(env.GITHUB_TOKEN).toBe("${GITHUB_TOKEN}");
    for (const value of Object.values(env)) {
      expect(value).toMatch(/^\$\{[A-Z_][A-Z0-9_]*\}$/);
    }
  });
});

describe("no secrets in the power (R12.5)", () => {
  const SECRET_PATTERNS = [
    /gh[pousr]_[A-Za-z0-9]{20,}/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /-----BEGIN/,
    /AKIA[0-9A-Z]{16}/,
    /xox[abprs]-[A-Za-z0-9-]{10,}/,
    /sk-[A-Za-z0-9]{20,}/,
  ];

  it("finds the power files", () => {
    expect(powerFiles(POWER).length).toBeGreaterThanOrEqual(4);
  });

  it.each([
    "plugin.json",
    "mcp.json",
    "dev.kiro/INSTRUCTIONS.md",
    "skills/verify-sources/SKILL.md",
  ])("%s contains no literal secret", (rel) => {
    const text = fs.readFileSync(path.join(POWER, rel), "utf8");
    for (const re of SECRET_PATTERNS) expect(text).not.toMatch(re);
  });

  it("no file anywhere in the power contains a literal secret", () => {
    for (const file of powerFiles(POWER)) {
      const text = fs.readFileSync(file, "utf8");
      for (const re of SECRET_PATTERNS)
        expect(re.test(text), `${path.relative(POWER, file)} matches ${re}`).toBe(false);
    }
  });
});
