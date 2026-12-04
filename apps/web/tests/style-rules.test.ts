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

  // One light source per page: only app/lantern.css, which draws the lantern's light, may use a gradient.
  const LIGHT_FILE = join(webDir, "app", "lantern.css");

  it("draws the light in one file that exists", () => {
    expect(FILES).toContain(LIGHT_FILE);
    expect(code(LIGHT_FILE)).toMatch(/radial-gradient/);
  });

  it("uses no gradients or glows outside the file that draws the light", () => {
    const others = FILES.filter((f) => f !== LIGHT_FILE);
    const hits = others.flatMap((f) => {
      const found = [...code(f).matchAll(/gradient|glow/gi)].map((m) => m[0]);
      return found.length > 0 ? [`${relative(webDir, f)}: ${found.join(", ")}`] : [];
    });
    expect(hits).toEqual([]);
  });

  it("uses no shadows or blur anywhere, except the soft edge of the plates and the ground of text, in the file that draws the light", () => {
    expect(offenders(/shadow|backdrop-blur|\bblur(?:-|\b)/gi).filter((o) => !o.startsWith(`${relative(webDir, LIGHT_FILE)}:`))).toEqual([]);
    const light = code(LIGHT_FILE);
    const shadows = [...light.matchAll(/([^{}]+)\{[^{}]*shadow[^{}]*\}/g)].map((m) => m[1].trim());
    expect(shadows).toEqual([".plate::before", ".ground-text"]);
    expect(light).not.toMatch(/backdrop-blur|\bblur\(|drop-shadow/);
  });

  it("sets no label in capitals, no italic and no letter spacing", () => {
    expect(offenders(/\b(?:uppercase|lowercase|capitalize|small-caps|italic|not-italic)\b|\btracking-[\w[\].-]+|font-variant-caps|text-transform/g)).toEqual([]);
  });

  it("puts no arrow in the text of a button or link", () => {
    expect(offenders(/[→←↑↓↗↘↖↙▸▾▴▶◀➜➔]/g)).toEqual([]);
  });
});
