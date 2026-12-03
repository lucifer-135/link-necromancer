import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRunner, escapeData, escapeProperty } from "../../src/runner/commands.js";

function unescapeData(s: string): string {
  return s.replaceAll("%0D", "\r").replaceAll("%0A", "\n").replaceAll("%25", "%");
}

function unescapeProperty(s: string): string {
  return s
    .replaceAll("%0D", "\r")
    .replaceAll("%0A", "\n")
    .replaceAll("%3A", ":")
    .replaceAll("%2C", ",")
    .replaceAll("%25", "%");
}

/** Reads `name<<DELIM\nvalue\nDELIM\n` blocks the way the runner does. */
function readHeredocs(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line === "") {
      i++;
      continue;
    }
    const m = /^([^<]+)<<(.+)$/.exec(line);
    if (!m) throw new Error(`bad line ${JSON.stringify(line)}`);
    const [, name, delim] = m;
    const value: string[] = [];
    i++;
    while (i < lines.length && lines[i] !== delim) value.push(lines[i++]!);
    if (i >= lines.length) throw new Error("unterminated heredoc");
    i++;
    out.set(name!, value.join("\n"));
  }
  return out;
}

function harness(env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const files = new Map<string, string>();
  const runner = createRunner(
    { GITHUB_OUTPUT: "/out", GITHUB_STEP_SUMMARY: "/summary", ...env },
    {
      write: (line) => lines.push(line),
      appendFile: (path, data) => files.set(path, (files.get(path) ?? "") + data),
    },
  );
  return { runner, lines, files };
}

const text = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.string({ unit: fc.constantFrom("%", "\r", "\n", ":", ",", "::", "%0A", "%25", "a", "ü") }),
);

describe("escapeData / escapeProperty", () => {
  it("property 7: escapeData has no CR or LF and decodes back", () => {
    fc.assert(
      fc.property(text, (s) => {
        const e = escapeData(s);
        expect(/[\r\n]/.test(e)).toBe(false);
        expect(unescapeData(e)).toBe(s);
      }),
      { numRuns: 500 },
    );
  });

  it("property 7: escapeProperty also escapes ':' and ',' and decodes back", () => {
    fc.assert(
      fc.property(text, (s) => {
        const e = escapeProperty(s);
        expect(/[\r\n:,]/.test(e)).toBe(false);
        expect(unescapeProperty(e)).toBe(s);
      }),
      { numRuns: 500 },
    );
  });

  it("matches the runner's escaping on fixed cases", () => {
    expect(escapeData("50%\r\n::error::x")).toBe("50%25%0D%0A::error::x");
    expect(escapeProperty("a:b,c%")).toBe("a%3Ab%2Cc%25");
  });
});

describe("createRunner", () => {
  it("property 8: setOutput writes a block a heredoc reader parses back exactly, or throws", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (value) => {
        const { runner, files } = harness();
        try {
          runner.setOutput("findings", value);
        } catch {
          return;
        }
        const parsed = readHeredocs(files.get("/out") ?? "");
        expect(parsed.get("findings")).toBe(value);
      }),
      { numRuns: 300 },
    );
  });

  it("uses a different random delimiter for each value", () => {
    const { runner, files } = harness();
    runner.setOutput("a", "1");
    runner.setOutput("b", "2");
    const delims = [...(files.get("/out") ?? "").matchAll(/<<(.+)/g)].map((m) => m[1]);
    expect(delims).toHaveLength(2);
    expect(delims[0]).not.toBe(delims[1]);
    expect(delims[0]).toMatch(/^ghadelimiter_[0-9a-f-]{36}$/);
    expect(readHeredocs(files.get("/out") ?? "")).toEqual(new Map([["a", "1"], ["b", "2"]]));
  });

  it("refuses a value that contains its delimiter", () => {
    const lines: string[] = [];
    const files = new Map<string, string>();
    const runner = createRunner(
      { GITHUB_OUTPUT: "/out" },
      {
        write: (line) => lines.push(line),
        appendFile: (path, data) => files.set(path, data),
        randomUUID: () => "00000000-0000-4000-8000-000000000000",
      },
    );
    expect(() => runner.setOutput("x", "a\nghadelimiter_00000000-0000-4000-8000-000000000000\nb")).toThrow(
      /delimiter/,
    );
    expect(() => runner.setOutput("x", "ghadelimiter_00000000-0000-4000-8000-000000000000")).toThrow(/delimiter/);
    expect(files.size).toBe(0);
    runner.setOutput("x", "ghadelimiter_\nsafe");
    expect(readHeredocs(files.get("/out")!).get("x")).toBe("ghadelimiter_\nsafe");
  });

  it.each(["", "a b", "x<<y", "a\nb", "ä", "a=b"])("rejects the output name %j", (name) => {
    const { runner, files } = harness();
    expect(() => runner.setOutput(name, "v")).toThrow();
    expect(files.size).toBe(0);
  });

  it("accepts output names with letters, digits, '-' and '_'", () => {
    const { runner } = harness();
    expect(() => runner.setOutput("resurrection-pr_2", "")).not.toThrow();
  });

  it("throws when GITHUB_OUTPUT is not set", () => {
    const { runner } = harness({ GITHUB_OUTPUT: undefined });
    expect(() => runner.setOutput("a", "b")).toThrow(/GITHUB_OUTPUT/);
  });

  it("untrusted() wraps lines in stop-commands with a new token on each call", () => {
    const { runner, lines } = harness();
    runner.untrusted(["::error::spoofed", "plain"]);
    runner.untrusted(["again"]);
    expect(lines).toHaveLength(7);
    const first = /^::stop-commands::([0-9a-f-]{36})\n$/.exec(lines[0]!);
    const second = /^::stop-commands::([0-9a-f-]{36})\n$/.exec(lines[4]!);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first![1]).not.toBe(second![1]);
    expect(lines[1]).toBe("::error::spoofed\n");
    expect(lines[3]).toBe(`::${first![1]}::\n`);
    expect(lines[6]).toBe(`::${second![1]}::\n`);
  });

  it("untrusted() keeps each entry on its own line even when it contains line breaks", () => {
    const { runner, lines } = harness();
    runner.untrusted(["a\r\n::warning::x"]);
    const token = /^::stop-commands::(.+)\n$/.exec(lines[0]!)![1]!;
    expect(lines.slice(1, -1)).toEqual(["a\n", "::warning::x\n"]);
    expect(lines.at(-1)).toBe(`::${token}::\n`);
  });

  it("annotations carry escaped file, line and title", () => {
    const { runner, lines } = harness();
    runner.error("bad\nlink 100%", { file: "docs/a,b:c.md", line: 12, title: "vampire: x,y" });
    runner.warning("w", { file: "f.md", line: 3 });
    runner.notice("n");
    expect(lines).toEqual([
      "::error file=docs/a%2Cb%3Ac.md,line=12,title=vampire%3A x%2Cy::bad%0Alink 100%25\n",
      "::warning file=f.md,line=3::w\n",
      "::notice::n\n",
    ]);
  });

  it("drops an invalid line number instead of writing it", () => {
    const { runner, lines } = harness();
    runner.warning("w", { file: "f.md", line: 0 });
    runner.warning("w", { file: "f.md", line: 1.5 });
    expect(lines).toEqual(["::warning file=f.md::w\n", "::warning file=f.md::w\n"]);
  });

  it("debug escapes its message", () => {
    const { runner, lines } = harness();
    runner.debug("a\n::error::b");
    expect(lines).toEqual(["::debug::a%0A::error::b\n"]);
  });

  it("info writes trusted text as is", () => {
    const { runner, lines } = harness();
    runner.info("Scanning 3 files");
    expect(lines).toEqual(["Scanning 3 files\n"]);
  });

  it("mask emits ::add-mask:: and skips an empty secret", () => {
    const { runner, lines } = harness();
    runner.mask("ghs_abc%def");
    runner.mask("");
    expect(lines).toEqual(["::add-mask::ghs_abc%25def\n"]);
  });

  it("appends the summary to GITHUB_STEP_SUMMARY", () => {
    const { runner, files, lines } = harness();
    runner.appendSummary("# One");
    runner.appendSummary("two\n");
    expect(files.get("/summary")).toBe("# One\ntwo\n");
    expect(lines).toEqual([]);
  });

  it("throws when GITHUB_STEP_SUMMARY is not set", () => {
    const { runner } = harness({ GITHUB_STEP_SUMMARY: undefined });
    expect(() => runner.appendSummary("x")).toThrow(/GITHUB_STEP_SUMMARY/);
  });
});
