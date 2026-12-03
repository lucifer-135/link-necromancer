import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Property 24. Plain alternation of literals with the `g` flag: one left-to-right
 * pass, linear in the text length. `grave` as a substring also covers every
 * rendered string, so `graveyard`, `gravestone` and `graves` are flagged too.
 */
const BANNED = /tombstone|gravestone|headstone|graveyard|cemetery|epitaph|coffin|r\.i\.p|grave/gi;

function bannedWords(text: string): string[] {
  return [...text.matchAll(BANNED)].map((m) => m[0].toLowerCase());
}

const BINARY = /\.(?:woff2?|png|jpe?g|gif|webp|ico)$/i;

function filesUnder(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return filesUnder(path);
    return BINARY.test(name) ? [] : [path];
  });
}

describe("property 24: no cemetery vocabulary", () => {
  it("flags every banned term in the fixture", () => {
    const found = new Set(bannedWords(readFileSync(join(webDir, "tests/fixtures/vocabulary/bad.tsx"), "utf8")));
    for (const term of ["tombstone", "graveyard", "gravestone", "headstone", "coffin", "cemetery", "epitaph", "r.i.p", "grave"]) {
      expect(found, term).toContain(term);
    }
  });

  it("is case-insensitive and ignores unrelated words", () => {
    expect(bannedWords("GRAVEYARD Cemetery")).toEqual(["graveyard", "cemetery"]);
    expect(bannedWords("strip the ripple; gravity and grip")).toEqual([]);
  });

  it("finds none in app/, components/ or lib/", () => {
    const hits: string[] = [];
    for (const dir of ["app", "components", "lib"]) {
      for (const file of filesUnder(join(webDir, dir))) {
        const words = bannedWords(readFileSync(file, "utf8"));
        if (words.length > 0) hits.push(`${relative(webDir, file)}: ${words.join(", ")}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("scans the source folders that exist", () => {
    expect(filesUnder(join(webDir, "app")).length).toBeGreaterThan(0);
    expect(filesUnder(join(webDir, "lib")).length).toBeGreaterThan(0);
  });
});
