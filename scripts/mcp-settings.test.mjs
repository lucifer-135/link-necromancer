import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = path.join(root, ".kiro", "settings", "mcp.json");

const text = fs.existsSync(SETTINGS) ? fs.readFileSync(SETTINGS, "utf8") : "";

/** Every string value in a parsed JSON tree. */
function strings(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

const isAbsolute = (s) => path.posix.isAbsolute(s) || path.win32.isAbsolute(s) || /^[A-Za-z]:/.test(s) || s.startsWith("~");

describe(".kiro/settings/mcp.json", () => {
  it("exists and parses as JSON", () => {
    expect(text).not.toBe("");
    expect(() => JSON.parse(text)).not.toThrow();
  });

  it("holds the one link-necromancer server from the release design", () => {
    const json = JSON.parse(text);
    expect(json).toEqual({
      mcpServers: {
        "link-necromancer": {
          command: "node",
          args: ["packages/mcp/dist/server.js"],
          env: {},
          disabled: false,
        },
      },
    });
  });

  it("holds no token string", () => {
    expect(text).not.toMatch(/token/i);
    expect(text).not.toMatch(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/);
  });

  it("holds no absolute path", () => {
    for (const s of strings(JSON.parse(text))) expect(isAbsolute(s), s).toBe(false);
    expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
  });

  it("holds no environment values", () => {
    for (const server of Object.values(JSON.parse(text).mcpServers)) {
      expect(server.env ?? {}).toEqual({});
    }
    expect(text).not.toMatch(/\$\{|%[A-Za-z_]+%|\$env:/i);
  });
});
