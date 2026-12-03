import { describe, expect, it } from "vitest";
import { UsageError, parseCommand, usage } from "../src/args.js";

function usageError(argv: string[]): UsageError {
  try {
    parseCommand(argv);
  } catch (err) {
    if (err instanceof UsageError) return err;
    throw err;
  }
  throw new Error(`expected UsageError for ${JSON.stringify(argv)}`);
}

describe("parseCommand: scan", () => {
  it("defaults to pretty format, séance on, baseline on, no paths", () => {
    expect(parseCommand(["scan"])).toEqual({
      name: "scan",
      paths: [],
      format: "pretty",
      seance: true,
      baseline: true,
    });
  });

  it("accepts every flag", () => {
    expect(
      parseCommand([
        "scan",
        "docs",
        "README.md",
        "--format",
        "sarif",
        "--output",
        "out.sarif",
        "--changed-since",
        "origin/main",
        "--no-seance",
        "--fail-on",
        "ghost",
        "--no-baseline",
      ]),
    ).toEqual({
      name: "scan",
      paths: ["docs", "README.md"],
      format: "sarif",
      output: "out.sarif",
      changedSince: "origin/main",
      seance: false,
      failOn: "ghost",
      baseline: false,
    });
  });

  it.each(["pretty", "json", "sarif", "markdown"] as const)("accepts --format %s", (format) => {
    expect(parseCommand(["scan", `--format=${format}`])).toMatchObject({ format });
  });

  it.each(["vampire", "ghost", "zombie", "none"] as const)("accepts --fail-on %s", (failOn) => {
    expect(parseCommand(["scan", "--fail-on", failOn])).toMatchObject({ failOn });
  });

  it("rejects --format patch and other unknown formats", () => {
    expect(usageError(["scan", "--format", "patch"]).message).toContain("--format");
    usageError(["scan", "--format", "html"]);
  });

  it("rejects --fail-on wanderer", () => {
    expect(usageError(["scan", "--fail-on", "wanderer"]).message).toContain("--fail-on");
  });

  it("rejects an unknown flag", () => {
    usageError(["scan", "--frobnicate"]);
    usageError(["scan", "-x"]);
  });

  it("rejects a --changed-since ref that starts with '-'", () => {
    usageError(["scan", "--changed-since=--output=x"]);
    usageError(["scan", "--changed-since", "-x"]);
  });

  it("rejects an empty --output", () => {
    usageError(["scan", "--output="]);
  });

  it("treats values after -- as paths, even when they look like flags", () => {
    expect(parseCommand(["scan", "--", "--format", "-n.md"])).toMatchObject({
      paths: ["--format", "-n.md"],
      format: "pretty",
    });
  });
});

describe("parseCommand: fix", () => {
  it("has the documented defaults", () => {
    expect(parseCommand(["fix"])).toEqual({
      name: "fix",
      paths: [],
      dryRun: false,
      seance: true,
      baseline: true,
    });
  });

  it("accepts every flag", () => {
    expect(
      parseCommand(["fix", "docs", "--dry-run", "--min-confidence", "0.75", "--no-seance", "--no-baseline"]),
    ).toEqual({
      name: "fix",
      paths: ["docs"],
      dryRun: true,
      minConfidence: 0.75,
      seance: false,
      baseline: false,
    });
  });

  it.each(["0", "1", "0.5", "1.0", ".9"])("accepts --min-confidence %s", (value) => {
    expect(parseCommand(["fix", "--min-confidence", value])).toMatchObject({ minConfidence: Number(value) });
  });

  it.each(["1.5", "abc", "-0.1", "", "NaN", "Infinity", "0x1", "1e-1", " 0.5"])(
    "rejects --min-confidence %j",
    (value) => {
      expect(usageError(["fix", `--min-confidence=${value}`]).message).toContain("--min-confidence");
    },
  );

  it("rejects scan-only flags", () => {
    usageError(["fix", "--format", "json"]);
    usageError(["fix", "--fail-on", "ghost"]);
  });
});

describe("parseCommand: check", () => {
  it("takes one URL", () => {
    expect(parseCommand(["check", "https://example.org/a"])).toEqual({
      name: "check",
      url: "https://example.org/a",
    });
  });

  it("parses --linked-at as a date-only ISO 8601 value in UTC", () => {
    const cmd = parseCommand(["check", "https://example.org/a", "--linked-at", "2020-02-29"]);
    expect(cmd).toEqual({
      name: "check",
      url: "https://example.org/a",
      linkedAt: new Date(Date.UTC(2020, 1, 29)),
    });
  });

  it("parses --linked-at with time and offset", () => {
    const cmd = parseCommand(["check", "https://example.org/a", "--linked-at=2021-06-01T12:30:00+02:00"]);
    expect(cmd).toMatchObject({ linkedAt: new Date("2021-06-01T10:30:00Z") });
  });

  it.each(["2020-13-01", "2021-02-29", "2020-1-1", "yesterday", "2020-01-01T25:00Z", "1590000000", ""])(
    "rejects --linked-at %j",
    (value) => {
      expect(usageError(["check", "https://example.org/a", `--linked-at=${value}`]).message).toContain(
        "--linked-at",
      );
    },
  );

  it("requires a URL", () => {
    expect(usageError(["check"]).message).toContain("URL");
  });

  it("rejects more than one URL", () => {
    usageError(["check", "https://a.example/", "https://b.example/"]);
  });

  it("rejects --no-baseline, --no-seance and --format", () => {
    usageError(["check", "https://example.org/a", "--no-baseline"]);
    usageError(["check", "https://example.org/a", "--no-seance"]);
    usageError(["check", "https://example.org/a", "--format", "json"]);
  });

  it("passes a non-http URL through so the command can report it as skipped", () => {
    expect(parseCommand(["check", "ftp://example.org/x"])).toMatchObject({ url: "ftp://example.org/x" });
  });
});

describe("parseCommand: baseline", () => {
  it("accepts paths and --no-seance", () => {
    expect(parseCommand(["baseline"])).toEqual({ name: "baseline", paths: [], seance: true });
    expect(parseCommand(["baseline", "docs", "--no-seance"])).toEqual({
      name: "baseline",
      paths: ["docs"],
      seance: false,
    });
  });

  it("rejects --no-baseline", () => {
    usageError(["baseline", "--no-baseline"]);
  });
});

describe("parseCommand: lock", () => {
  it("has the documented defaults", () => {
    expect(parseCommand(["lock"])).toEqual({
      name: "lock",
      paths: [],
      check: false,
      update: false,
      archive: true,
    });
  });

  it("accepts --check with paths", () => {
    expect(parseCommand(["lock", "--check", "docs"])).toEqual({
      name: "lock",
      paths: ["docs"],
      check: true,
      update: false,
      archive: true,
    });
  });

  it("accepts --update without a URL", () => {
    expect(parseCommand(["lock", "--update", "docs"])).toEqual({
      name: "lock",
      paths: ["docs"],
      check: false,
      update: true,
      archive: true,
    });
  });

  it("accepts --update <url> and --update=<url>", () => {
    expect(parseCommand(["lock", "--update", "https://example.org/a", "docs"])).toEqual({
      name: "lock",
      paths: ["docs"],
      check: false,
      update: true,
      updateUrl: "https://example.org/a",
      archive: true,
    });
    expect(parseCommand(["lock", "--update=HTTP://example.org/b"])).toMatchObject({
      update: true,
      updateUrl: "HTTP://example.org/b",
    });
  });

  it("accepts --no-archive", () => {
    expect(parseCommand(["lock", "--no-archive"])).toMatchObject({ archive: false });
  });

  it("rejects --check together with --update", () => {
    expect(usageError(["lock", "--check", "--update"]).message).toContain("--check");
    usageError(["lock", "--update=https://example.org/", "--check"]);
  });

  it("rejects an empty or non-http --update value", () => {
    usageError(["lock", "--update="]);
    usageError(["lock", "--update=docs/a.md"]);
  });

  it("does not treat a URL after -- as the --update value", () => {
    expect(parseCommand(["lock", "--update", "--", "https://example.org/a"])).toMatchObject({
      update: true,
      paths: ["https://example.org/a"],
    });
    expect(parseCommand(["lock", "--update", "--", "https://example.org/a"])).not.toHaveProperty("updateUrl");
  });

  it("rejects an unknown flag", () => {
    usageError(["lock", "--prune"]);
  });
});

describe("parseCommand: help and errors", () => {
  it.each([[[]], [["help"]], [["--help"]], [["-h"]], [["scan", "--help"]], [["lock", "-h"]]])(
    "returns help for %j",
    (argv) => {
      expect(parseCommand(argv)).toEqual({ name: "help" });
    },
  );

  it("rejects an unknown command", () => {
    expect(usageError(["scna"]).message).toContain("scna");
  });

  it("rejects a flag in place of a command", () => {
    usageError(["--format", "json"]);
  });

  it("usage text names every command", () => {
    const text = usage();
    for (const name of ["scan", "fix", "check", "baseline", "lock"]) expect(text).toContain(`necro ${name}`);
  });

  it("UsageError is an Error with its own name", () => {
    const err = usageError(["nope"]);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("UsageError");
  });
});
