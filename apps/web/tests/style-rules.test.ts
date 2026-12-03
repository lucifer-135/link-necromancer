import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(?:tsx|css)$/.test(name) ? [path] : [];
  });
}

/** Source with block and line comments removed, so a comment can describe what the code avoids. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}

const FILES = ["app", "components"].flatMap((d) => sources(join(webDir, d)));

function offenders(pattern: RegExp): string[] {
  return FILES.flatMap((f) => {
    const hits = [...code(f).matchAll(pattern)].map((m) => m[0]);
    return hits.length > 0 ? [`${relative(webDir, f)}: ${hits.join(", ")}`] : [];
  });
}

describe("the page stays flat and plain", () => {
  it("has files to check", () => {
    expect(FILES.length).toBeGreaterThan(20);
  });

  it("uses no gradients, glows or shadows", () => {
    expect(offenders(/gradient|glow|shadow|backdrop-blur|\bblur(?:-|\b)/gi)).toEqual([]);
  });

  it("sets no label in capitals, no italic and no letter spacing", () => {
    expect(offenders(/\b(?:uppercase|lowercase|capitalize|small-caps|italic|not-italic)\b|\btracking-[\w[\].-]+|font-variant-caps|text-transform/g)).toEqual([]);
  });

  it("puts no arrow in the text of a button or link", () => {
    expect(offenders(/[→←↑↓↗↘↖↙▸▾▴▶◀➜➔]/g)).toEqual([]);
  });
});
