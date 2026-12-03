import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const fontsDir = join(appDir, "fonts");
const source = readFileSync(join(appDir, "fonts.ts"), "utf8");

// `path: "./fonts/<name>.woff2"` entries. The pattern has no nested quantifiers.
function referencedFiles(): string[] {
  return [...source.matchAll(/path:\s*"\.\/fonts\/([A-Za-z0-9._-]+)"/g)].map((m) => m[1]);
}

const FAMILIES: Record<string, { prefix: string; faces: string[] }> = {
  "Source Serif 4": {
    prefix: "SourceSerif4",
    faces: ["SourceSerif4-Regular.woff2", "SourceSerif4-Italic.woff2", "SourceSerif4-SemiBold.woff2"],
  },
  "IBM Plex Sans": {
    prefix: "IBMPlexSans",
    faces: ["IBMPlexSans-Regular.woff2", "IBMPlexSans-SemiBold.woff2"],
  },
};

describe("bundled fonts", () => {
  it("references exactly the five faces from the design", () => {
    const expected = Object.values(FAMILIES).flatMap((f) => f.faces);
    expect([...referencedFiles()].sort()).toEqual([...expected].sort());
  });

  it("every referenced file exists and is woff2", () => {
    for (const name of referencedFiles()) {
      const file = join(fontsDir, name);
      expect(existsSync(file), name).toBe(true);
      expect(readFileSync(file).subarray(0, 4).toString("latin1"), name).toBe("wOF2");
    }
  });

  it("declares the weights and styles the design uses", () => {
    const faces = [...source.matchAll(/path:\s*"\.\/fonts\/([A-Za-z0-9._-]+)",\s*weight:\s*"(\d+)",\s*style:\s*"(normal|italic)"/g)].map(
      (m) => `${m[1]} ${m[2]} ${m[3]}`,
    );
    expect(faces.sort()).toEqual(
      [
        "IBMPlexSans-Regular.woff2 400 normal",
        "IBMPlexSans-SemiBold.woff2 600 normal",
        "SourceSerif4-Italic.woff2 400 italic",
        "SourceSerif4-Regular.woff2 400 normal",
        "SourceSerif4-SemiBold.woff2 600 normal",
      ].sort(),
    );
  });

  it("uses display swap and a CSS variable for each family", () => {
    expect(source.match(/display:\s*"swap"/g)?.length).toBe(2);
    expect(source).toContain('variable: "--font-source-serif"');
    expect(source).toContain('variable: "--font-plex-sans"');
  });

  it.each(Object.entries(FAMILIES))("%s has its SIL Open Font License text", (_name, family) => {
    const licence = join(fontsDir, `${family.prefix}-OFL.txt`);
    expect(existsSync(licence)).toBe(true);
    const text = readFileSync(licence, "utf8");
    expect(text).toContain("SIL OPEN FONT LICENSE");
    expect(text).toContain("Version 1.1");
  });

  it("keeps the total woff2 payload under 200 KB", () => {
    const woff2 = readdirSync(fontsDir).filter((n) => n.endsWith(".woff2"));
    const total = woff2.reduce((sum, n) => sum + statSync(join(fontsDir, n)).size, 0);
    expect(total).toBeLessThan(200 * 1024);
  });

  it("bundles no font file that fonts.ts does not use", () => {
    const woff2 = readdirSync(fontsDir).filter((n) => n.endsWith(".woff2")).map((n) => basename(n));
    expect(woff2.sort()).toEqual(referencedFiles().sort());
  });

  it("points the serif and sans theme tokens at the bundled faces, and mono at the system stack", () => {
    const css = readFileSync(join(appDir, "globals.css"), "utf8");
    const token = (name: string) => new RegExp(`--font-${name}:\\s*([^;]+);`).exec(css)?.[1].trim();
    expect(token("serif")).toMatch(/^var\(--font-source-serif\)/);
    expect(token("sans")).toMatch(/^var\(--font-plex-sans\)/);
    expect(token("mono")).toBe('ui-monospace, "SF Mono", Menlo, Consolas, monospace');
    // Tokens that read a runtime variable must be inlined, or Tailwind resolves them on :root.
    expect(css).toMatch(/@theme inline\s*\{[^}]*--font-serif/);
  });

  it("puts both font variables on <html> in the root layout", () => {
    const layout = readFileSync(join(appDir, "layout.tsx"), "utf8");
    expect(layout).toMatch(/import \{ fontVariables \} from "\.\/fonts"/);
    expect(layout).toMatch(/<html[^>]*className=\{fontVariables\}/);
  });
});
