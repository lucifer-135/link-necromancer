import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/bad.tsx", import.meta.url));

async function lint(file: string, ignore: boolean) {
  const eslint = new ESLint({ cwd: repoRoot, ignore });
  return eslint.lintFiles([file]);
}

describe("ESLint bans HTML injection in apps/web (Requirement 11.3)", () => {
  it("reports dangerouslySetInnerHTML, innerHTML =, outerHTML = and insertAdjacentHTML", async () => {
    const [result] = await lint(fixture, false);
    const banned = result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
    expect(banned.map((m) => m.line)).toEqual([5, 9, 13, 17]);
    expect(banned.every((m) => m.severity === 2)).toBe(true);
    expect(banned[0].message).toContain("dangerouslySetInnerHTML");
    expect(banned[1].message).toContain("innerHTML");
    expect(banned[2].message).toContain("outerHTML");
    expect(banned[3].message).toContain("insertAdjacentHTML");
  }, 60_000);

  it("keeps the fixture out of the normal lint run", async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    expect(await eslint.isPathIgnored(fixture)).toBe(true);
  }, 60_000);
});
