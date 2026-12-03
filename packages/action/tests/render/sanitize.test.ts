import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_BODY, MAX_CELL, cell, code, confidence, fitBody } from "../../src/render/sanitize.js";
import { gfmParser, nodeTypes, walk, type MdNode } from "./markdown-ast.js";

let parse: (text: string) => MdNode;

beforeAll(async () => {
  parse = await gfmParser();
});

const REMOVED = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const SUMMARY_MARKER = "<!-- link-necromancer:summary -->";
const RESURRECTION_MARKER = "<!-- link-necromancer:resurrection -->";

/** The value a reader sees: cleaned and truncated, as the Sanitizer documents it. */
function cleaned(s: string, max = MAX_CELL): string {
  const flat = s.replace(/[\r\n\t]/g, " ").replace(REMOVED, "");
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : flat;
}

/** In a table, an odd run of backslashes right before a pipe gains one backslash (see sanitize.ts). */
function cleanedCell(s: string): string {
  const v = cleaned(s).replace(/(\\+)(?=\|)/g, (run) => (run.length % 2 === 1 ? `${run}\\` : run));
  return v === "" ? " " : v;
}

function tableCells(markdown: string): MdNode[][] {
  const tree = parse(markdown);
  const tables: MdNode[] = [];
  walk(tree, (n) => {
    if (n.type === "table") tables.push(n);
  });
  expect(tables).toHaveLength(1);
  return (tables[0]!.children ?? []).map((row) => row.children ?? []);
}

const biased = fc.string({
  unit: fc.constantFrom(
    "`",
    "``",
    "|",
    "\\",
    "<",
    ">",
    "@",
    "#",
    "[",
    "]",
    "(",
    ")",
    "!",
    "\n",
    "\r",
    "\t",
    " ",
    "\u202e",
    "a",
    "1",
    "https://evil.example/",
    "@octocat",
    "#1",
    "<img src=x>",
    SUMMARY_MARKER,
    "😀",
  ),
  maxLength: 60,
});
const anyString = fc.oneof(fc.string({ unit: "binary" }), biased);

describe("cell", () => {
  it("property 6: a table row of cells parses to inert inline code with the cleaned value", () => {
    fc.assert(
      fc.property(fc.array(anyString, { minLength: 1, maxLength: 4 }), (values) => {
        const header = `| ${values.map((_, i) => `h${i}`).join(" | ")} |`;
        const delimiter = `| ${values.map(() => "---").join(" | ")} |`;
        const row = `| ${values.map((v) => cell(v)).join(" | ")} |`;
        const markdown = `${header}\n${delimiter}\n${row}\n`;
        const rows = tableCells(markdown);
        expect(rows).toHaveLength(2);
        const cells = rows[1]!;
        expect(cells).toHaveLength(values.length);
        cells.forEach((c, i) => {
          expect(c.children).toHaveLength(1);
          expect(c.children![0]!.type).toBe("inlineCode");
          expect(c.children![0]!.value).toBe(cleanedCell(values[i]!));
        });
        const types = nodeTypes(parse(markdown));
        for (const t of ["html", "link", "image", "linkReference", "imageReference", "footnoteReference"]) {
          expect(types.has(t)).toBe(false);
        }
      }),
      { numRuns: 400 },
    );
  });

  it.each([
    "@octocat",
    "#1",
    "https://evil.example/",
    "<img src=x>",
    "a | b",
    "``x```",
    "`",
    "a\u202Eb",
    SUMMARY_MARKER,
    RESURRECTION_MARKER,
    "\\|",
    "\\\\|",
    "|",
    "",
    "   ",
    " a ",
    "x\ny",
  ])("renders %j as one inert code cell", (value) => {
    const rows = tableCells(`| h | n |\n| --- | --- |\n| ${cell(value)} | ${cell("next")} |\n`);
    expect(rows[1]).toHaveLength(2);
    expect(rows[1]![0]!.children).toEqual([{ type: "inlineCode", value: cleanedCell(value), position: expect.anything() }]);
    expect(rows[1]![1]!.children![0]!.value).toBe("next");
  });
});

describe("code", () => {
  it("property 6 (prose form): a value is one inlineCode node with the cleaned value", () => {
    fc.assert(
      fc.property(anyString, (value) => {
        const tree = parse(`- before ${code(value)} after\n`);
        const codes: MdNode[] = [];
        walk(tree, (n) => {
          if (n.type === "inlineCode") codes.push(n);
        });
        expect(codes).toHaveLength(1);
        const expected = cleaned(value);
        expect(codes[0]!.value).toBe(expected === "" ? " " : expected);
        const types = nodeTypes(tree);
        expect(types.has("html")).toBe(false);
        expect(types.has("link")).toBe(false);
        expect(types.has("image")).toBe(false);
      }),
      { numRuns: 400 },
    );
  });

  it("cannot start a line with the hidden marker", () => {
    for (const marker of [SUMMARY_MARKER, RESURRECTION_MARKER]) {
      const out = code(marker);
      expect(out.startsWith("<!--")).toBe(false);
      expect(nodeTypes(parse(`${out}\n`)).has("html")).toBe(false);
    }
  });

  it("uses a fence longer than the longest backtick run", () => {
    expect(code("a``b")).toBe("```a``b```");
    expect(code("`x`")).toBe("`` `x` ``");
    expect(code("")).toBe("` `");
  });

  it("removes control and bidi characters and maps line breaks and tabs to spaces", () => {
    expect(code("a\r\nb\tc\u202Ed\u0000e\u009bf")).toBe("`a  b cdef`");
  });

  it("truncates at 200 code points with an ellipsis, without splitting a surrogate pair", () => {
    const value = `${"a".repeat(199)}😀😀`;
    const out = code(value);
    expect(out).toBe(`\`${"a".repeat(199)}😀…\``);
    expect(code("a".repeat(200))).toBe(`\`${"a".repeat(200)}\``);
    expect(code("abcdef", 3)).toBe("`abc…`");
  });

  it("does not escape pipes outside tables", () => {
    expect(code("a|b")).toBe("`a|b`");
    expect(cell("a|b")).toBe("`a\\|b`");
  });
});

describe("confidence", () => {
  it("formats with two decimals", () => {
    expect(confidence(0.95)).toBe("0.95");
    expect(confidence(1)).toBe("1.00");
    expect(confidence(0.987)).toBe("0.99");
  });

  it("clamps out-of-range and non-finite values", () => {
    expect(confidence(2)).toBe("1.00");
    expect(confidence(-1)).toBe("0.00");
    expect(confidence(Number.NaN)).toBe("0.00");
  });
});

describe("fitBody", () => {
  const runUrl = "https://github.com/o/r/actions/runs/1";

  it("joins head, rows and tail when they fit", () => {
    expect(fitBody("head", ["r1", "r2"], "tail", runUrl)).toBe("head\nr1\nr2\ntail");
  });

  it("never exceeds MAX_BODY and reports the omitted count", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `| ${i} | ${"x".repeat(100)} |`);
    const body = fitBody("head", rows, "tail", runUrl);
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    const kept = body.split("\n").filter((l) => l.startsWith("| ")).length;
    expect(kept).toBeGreaterThan(0);
    expect(body).toContain(`…and ${rows.length - kept} more — see ${runUrl}`);
    expect(body.endsWith("tail")).toBe(true);
  });

  it("stays under the cap for any row sizes", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 3000 }), { maxLength: 80 }),
        fc.integer({ min: 0, max: 5000 }),
        (rows, pad) => {
          const body = fitBody("h".repeat(pad), rows, "t", runUrl);
          expect(body.length).toBeLessThanOrEqual(MAX_BODY);
          const full = ["h".repeat(pad), ...rows, "t"].join("\n");
          if (full.length <= MAX_BODY) expect(body).toBe(full);
          else expect(body).toMatch(/…and \d+ more — see /);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("keeps the cap even when the head alone is too long", () => {
    const body = fitBody("h".repeat(MAX_BODY + 10), ["r"], "tail", runUrl);
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
  });
});
