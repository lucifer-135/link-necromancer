import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

/** The `version` field of a package.json or plugin.json. */
const jsonVersion = (rel) => JSON.parse(read(rel)).version;

/** The string value of `export const <name> = "...";` in a TypeScript source file. */
function constantVersion(rel, name) {
  const m = new RegExp(`export const ${name}\\s*=\\s*"([^"]*)";`).exec(read(rel));
  if (!m) throw new Error(`${rel} has no export const ${name} = "...";`);
  return m[1];
}

const CLI = "packages/cli/package.json";

/** Every place that must carry the release version, read from its source text. */
const places = [
  ["packages/core/package.json", () => jsonVersion("packages/core/package.json")],
  ["packages/action/package.json", () => jsonVersion("packages/action/package.json")],
  ["packages/mcp/package.json", () => jsonVersion("packages/mcp/package.json")],
  ["apps/web/package.json", () => jsonVersion("apps/web/package.json")],
  ["powers/link-necromancer/plugin.json", () => jsonVersion("powers/link-necromancer/plugin.json")],
  [
    "packages/core/src/check/http-check.ts CORE_VERSION",
    () => constantVersion("packages/core/src/check/http-check.ts", "CORE_VERSION"),
  ],
  [
    "packages/mcp/src/create-server.ts SERVER_VERSION",
    () => constantVersion("packages/mcp/src/create-server.ts", "SERVER_VERSION"),
  ],
];

/** Compares two dotted x.y.z versions. Negative when a is lower, positive when higher. */
function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

describe("release version", () => {
  const cliVersion = jsonVersion(CLI);

  it("packages/cli/package.json holds a plain x.y.z version", () => {
    expect(cliVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("the release version is 1.0.0 or later", () => {
    expect(compareSemver(cliVersion, "1.0.0")).toBeGreaterThanOrEqual(0);
  });

  it.each(places)("%s matches packages/cli/package.json", (_label, readVersion) => {
    expect(readVersion()).toBe(cliVersion);
  });
});
