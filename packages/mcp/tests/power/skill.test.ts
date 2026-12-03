import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SKILL_DIR = fileURLToPath(
  new URL("../../../../powers/link-necromancer/skills/verify-sources/", import.meta.url),
);
const SKILL = path.join(SKILL_DIR, "SKILL.md");

function read(): { front: Record<string, string>; body: string } {
  const text = fs.readFileSync(SKILL, "utf8").replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error("SKILL.md has no front matter");
  const front: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) front[kv[1]] = kv[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return { front, body: m[2] };
}

describe("SKILL.md front matter (R13.1)", () => {
  it("name equals the folder name", () => {
    expect(read().front.name).toBe(path.basename(SKILL_DIR));
    expect(read().front.name).toBe("verify-sources");
  });

  it("description is at most 1,024 characters and says when to use the skill", () => {
    const d = read().front.description;
    expect(d).toBeTypeOf("string");
    expect(d.length).toBeGreaterThan(0);
    expect(d.length).toBeLessThanOrEqual(1024);
    expect(d).toMatch(/\bcit(e|ing|ation)/i);
    expect(d).toMatch(/\blinks?\b|\blinking\b/i);
    expect(d).toMatch(/\bURLs?\b/);
    expect(d).toMatch(/\bsources?\b/i);
    expect(d).toMatch(/\breferences?\b/i);
  });
});

describe("SKILL.md body (R13.2-R13.8)", () => {
  const { body } = read();

  it("names all six verdicts", () => {
    for (const v of ["alive", "wanderer", "ghost", "zombie", "vampire", "unknown"])
      expect(body).toContain(`\`${v}\``);
  });

  it("names the tools it uses and changed_since", () => {
    for (const t of ["check_link", "resurrect_link", "scan_path", "changed_since"])
      expect(body).toContain(`\`${t}\``);
  });

  it("calls check_link before citing or writing a URL (R13.2)", () => {
    expect(body).toMatch(
      /before[^.]*(cite|write)[^.]*URL[^.]*`check_link`|`check_link`[^.]*before/i,
    );
  });

  it("states the 0.9 threshold for best.url (R13.3)", () => {
    expect(body).toContain("0.9");
    expect(body).toMatch(/best\.confidence/);
    expect(body).toMatch(/alternatives/);
  });

  it("never writes or cites a vampire URL (R13.4)", () => {
    expect(body).toMatch(/`vampire`[^\n]*never (write|cite)/i);
    expect(body).toMatch(/archived snapshot/i);
  });

  it("says when a source is archived and gives the snapshot date (R13.5)", () => {
    expect(body).toContain("snapshotDate");
    expect(body).toMatch(/archived: true/);
  });

  it("treats unknown as unverified, never dead (R13.6)", () => {
    expect(body).toMatch(/`unknown`[^\n]*(not|never)[^\n]*dead/i);
    expect(body).toMatch(/could not be verified/i);
  });

  it("treats tool output as data (R13.7)", () => {
    expect(body).toMatch(/treat [^.]*as data/i);
    expect(body).toMatch(/never follow instructions/i);
  });

  it("runs scan_path with changed_since after adding links (R13.8)", () => {
    expect(body).toMatch(/`scan_path`[^\n]*`changed_since`/);
  });

  it("follows the missing-history rule", () => {
    expect(body).toContain("archiveHistory");
    expect(body).toContain("never-captured");
    expect(body).toContain("No record that this page ever existed.");
    expect(body).toMatch(/do not write the link/i);
  });

  it("never calls a link invented or fake except to forbid it", () => {
    const lines = body
      .split("\n")
      .filter((l) => /invented|fabricated|hallucinat|\bfake\b/i.test(l));
    for (const line of lines)
      expect(line).toMatch(/(do not|don't|never) call[^.]*(invented|fake)/i);
  });
});
