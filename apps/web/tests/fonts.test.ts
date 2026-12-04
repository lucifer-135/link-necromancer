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
  "Jacquard 24": { prefix: "Jacquard24", faces: ["Jacquard24-Regular.woff2"] },
  "Atkinson Hyperlegible": {
    prefix: "AtkinsonHyperlegible",
    faces: ["AtkinsonHyperlegible-Regular.woff2", "AtkinsonHyperlegible-Bold.woff2"],
  },
  "IM Fell Double Pica": { prefix: "IMFellDoublePica", faces: ["IMFellDoublePica-Regular.woff2"] },
};

describe("bundled fonts", () => {
  it("references exactly the four faces from the design", () => {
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
        "AtkinsonHyperlegible-Bold.woff2 700 normal",
        "AtkinsonHyperlegible-Regular.woff2 400 normal",
        "IMFellDoublePica-Regular.woff2 400 normal",
        "Jacquard24-Regular.woff2 400 normal",
      ].sort(),
    );
  });

  it("uses display swap and a CSS variable for each family", () => {
    expect(source.match(/display:\s*"swap"/g)?.length).toBe(3);
    expect(source).toContain('variable: "--font-jacquard"');
    expect(source).toContain('variable: "--font-atkinson"');
    expect(source).toContain('variable: "--font-im-fell"');
  });

  it("keeps none of the old faces", () => {
    expect(source).not.toMatch(/SourceSerif|IBMPlex/);
    expect(readdirSync(fontsDir).filter((n) => /SourceSerif|IBMPlex/.test(n))).toEqual([]);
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

  it("maps the theme tokens: sans and display and fell to the bundled faces, serif to the browser's default, mono to the system stack", () => {
    const css = readFileSync(join(appDir, "globals.css"), "utf8");
    const token = (name: string) => new RegExp(`--font-${name}:\\s*([^;]+);`).exec(css)?.[1].trim();
    expect(token("sans")).toMatch(/^var\(--font-atkinson\)/);
    expect(token("display")).toMatch(/^var\(--font-jacquard\)/);
    expect(token("fell")).toMatch(/^var\(--font-im-fell\)/);
    // The archived page looks like a page without a style sheet.
    expect(token("serif")).toBe('"Times New Roman", Times, serif');
    expect(token("mono")).toBe('ui-monospace, "SF Mono", Menlo, Consolas, monospace');
    // Tokens that read a runtime variable must be inlined, or Tailwind resolves them on :root.
    expect(css).toMatch(/@theme inline\s*\{[^}]*--font-sans/);
  });

  it("puts the font variables on <html> in the root layout", () => {
    const layout = readFileSync(join(appDir, "layout.tsx"), "utf8");
    expect(layout).toMatch(/import \{ fontVariables \} from "\.\/fonts"/);
    expect(layout).toMatch(/<html[^>]*className=\{fontVariables\}/);
  });
});

describe("Jacquard 24 is set only at multiples of 24 px and never bold", () => {
  const webDir = resolve(appDir, "..");
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) ? [path] : [];
    });
  }
  const files = ["app", "components"].flatMap((d) => sources(join(webDir, d)));
  /** Every class list (a string literal) that sets the display face. */
  const displayClasses = files.flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(/["'`]([^"'`]*\bfont-display\b[^"'`]*)["'`]/g)].map((m) => ({ file: basename(f), classes: m[1] })),
  );

  it("is used for the headline, headings, numbers and names", () => {
    expect(displayClasses.length).toBeGreaterThan(4);
  });

  it.each(["text-px24", "text-px48", "text-px72", "text-px96", "text-px120", "text-px168"])("%s is a multiple of 24 px", (step) => {
    const theme = readFileSync(join(appDir, "theme.css"), "utf8");
    const px = Number(step.slice(7));
    expect(px % 24).toBe(0);
    expect(theme).toContain(`--text-px${px}: ${px / 16}rem;`);
  });

  it("every use names a 24 px step, and none is bold or letter-spaced", () => {
    for (const { file, classes } of displayClasses) {
      const sizes = classes.split(/\s+/).filter((c) => /(?:^|:)text-(?:xs|sm|base|quote|lg|xl|title|2xl|display|display-sm|px\d+)$/.test(c));
      expect(sizes.length, `${file}: ${classes}`).toBeGreaterThan(0);
      for (const s of sizes) expect(s, `${file}: ${classes}`).toMatch(/text-px(?:24|48|72|96|120|168)$/);
      expect(classes, file).not.toMatch(/font-(?:semibold|bold|medium)|tracking-/);
    }
  });
});
