/**
 * Command-line parsing for `necro`, built on `node:util` `parseArgs` in strict
 * mode. Every value is checked here, so commands receive typed, valid input
 * and any mistake becomes a `UsageError` (exit 2).
 */

import { parseArgs, type ParseArgsConfig } from "node:util";
import type { NecroConfig } from "@link-necromancer/core";

/** `failOn` values the CLI accepts; `wanderer`, `alive` and `unknown` never fail a run. */
export type FailOn = Exclude<NonNullable<NecroConfig["failOn"]>, "wanderer" | "alive" | "unknown">;

export type ScanFormat = "pretty" | "json" | "sarif" | "markdown";

export type Command =
  | {
      name: "scan";
      paths: string[];
      format: ScanFormat;
      output?: string;
      changedSince?: string;
      seance: boolean;
      failOn?: FailOn;
      baseline: boolean;
    }
  | { name: "fix"; paths: string[]; dryRun: boolean; minConfidence?: number; seance: boolean; baseline: boolean }
  | { name: "check"; url: string; linkedAt?: Date }
  | { name: "baseline"; paths: string[]; seance: boolean }
  | { name: "lock"; paths: string[]; check: boolean; update: boolean; updateUrl?: string; archive: boolean }
  | { name: "help" };

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const FORMATS: readonly ScanFormat[] = ["pretty", "json", "sarif", "markdown"];
const FAIL_ON: readonly FailOn[] = ["vampire", "ghost", "zombie", "none"];

const USAGE = `Usage:
  necro scan [paths...] [--format pretty|json|sarif|markdown] [--output <file>]
             [--changed-since <git-ref>] [--fail-on vampire|ghost|zombie|none]
             [--no-seance] [--no-baseline]
  necro fix [paths...] [--dry-run] [--min-confidence <0..1>] [--no-seance] [--no-baseline]
  necro check <url> [--linked-at <ISO 8601 date>]
  necro baseline [paths...] [--no-seance]
  necro lock [paths...] [--check | --update [<url>]] [--no-archive]
  necro help

Paths default to the current directory. Put paths that start with "-" after "--".
Exit codes: 0 pass, 1 failure threshold met, 2 error.`;

export function usage(): string {
  return USAGE;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

const HELP: Options = { help: { type: "boolean", short: "h" } };

const COMMAND_OPTIONS = {
  scan: {
    ...HELP,
    format: { type: "string" },
    output: { type: "string" },
    "changed-since": { type: "string" },
    "fail-on": { type: "string" },
    "no-seance": { type: "boolean" },
    "no-baseline": { type: "boolean" },
  },
  fix: {
    ...HELP,
    "dry-run": { type: "boolean" },
    "min-confidence": { type: "string" },
    "no-seance": { type: "boolean" },
    "no-baseline": { type: "boolean" },
  },
  check: { ...HELP, "linked-at": { type: "string" } },
  baseline: { ...HELP, "no-seance": { type: "boolean" } },
  lock: {
    ...HELP,
    check: { type: "boolean" },
    update: { type: "boolean" },
    "no-archive": { type: "boolean" },
  },
} as const satisfies Record<string, Options>;

type CommandName = keyof typeof COMMAND_OPTIONS;

function isCommandName(s: string): s is CommandName {
  return Object.hasOwn(COMMAND_OPTIONS, s);
}

interface Parsed {
  values: Record<string, string | boolean | undefined>;
  positionals: string[];
}

function parse(name: CommandName, args: string[]): Parsed {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: COMMAND_OPTIONS[name],
      strict: true,
      allowPositionals: true,
    });
    const flat: Record<string, string | boolean | undefined> = {};
    for (const [key, value] of Object.entries(values)) {
      flat[key] = Array.isArray(value) ? value[value.length - 1] : value;
    }
    return { values: flat, positionals };
  } catch (err) {
    // parseArgs throws TypeError with ERR_PARSE_ARGS_* codes for bad input.
    const message = err instanceof Error ? err.message : String(err);
    throw new UsageError(`necro ${name}: ${message}`);
  }
}

function str(p: Parsed, key: string): string | undefined {
  const v = p.values[key];
  return typeof v === "string" ? v : undefined;
}

function flag(p: Parsed, key: string): boolean {
  return p.values[key] === true;
}

export function parseCommand(argv: readonly string[]): Command {
  const [first, ...rest] = argv;
  if (first === undefined || first === "help" || first === "--help" || first === "-h") {
    return { name: "help" };
  }
  if (!isCommandName(first)) {
    throw new UsageError(`Unknown command ${JSON.stringify(first)}. Run "necro help" for usage.`);
  }

  if (first === "lock") return parseLock(rest);

  const p = parse(first, rest);
  if (flag(p, "help")) return { name: "help" };

  switch (first) {
    case "scan":
      return parseScan(p);
    case "fix":
      return parseFix(p);
    case "check":
      return parseCheck(p);
    case "baseline":
      return { name: "baseline", paths: p.positionals, seance: !flag(p, "no-seance") };
  }
}

function parseScan(p: Parsed): Command {
  const cmd: Extract<Command, { name: "scan" }> = {
    name: "scan",
    paths: p.positionals,
    format: oneOf(str(p, "format") ?? "pretty", FORMATS, "--format"),
    seance: !flag(p, "no-seance"),
    baseline: !flag(p, "no-baseline"),
  };
  const output = str(p, "output");
  if (output !== undefined) {
    if (output === "") throw new UsageError("--output needs a file name");
    cmd.output = output;
  }
  const changedSince = str(p, "changed-since");
  if (changedSince !== undefined) {
    if (changedSince === "" || changedSince.startsWith("-")) {
      throw new UsageError("--changed-since needs a git ref that does not start with '-'");
    }
    cmd.changedSince = changedSince;
  }
  const failOn = str(p, "fail-on");
  if (failOn !== undefined) cmd.failOn = oneOf(failOn, FAIL_ON, "--fail-on");
  return cmd;
}

function parseFix(p: Parsed): Command {
  const cmd: Extract<Command, { name: "fix" }> = {
    name: "fix",
    paths: p.positionals,
    dryRun: flag(p, "dry-run"),
    seance: !flag(p, "no-seance"),
    baseline: !flag(p, "no-baseline"),
  };
  const min = str(p, "min-confidence");
  if (min !== undefined) cmd.minConfidence = parseUnitInterval(min);
  return cmd;
}

function parseCheck(p: Parsed): Command {
  if (p.positionals.length === 0 || p.positionals[0] === "") {
    throw new UsageError("necro check needs a URL");
  }
  if (p.positionals.length > 1) throw new UsageError("necro check takes exactly one URL");
  const cmd: Extract<Command, { name: "check" }> = { name: "check", url: p.positionals[0]! };
  const linkedAt = str(p, "linked-at");
  if (linkedAt !== undefined) cmd.linkedAt = parseIsoDate(linkedAt);
  return cmd;
}

const HTTP_URL = /^https?:\/\//i;

/**
 * `--update` takes an optional URL, which `parseArgs` cannot express. The
 * value is taken from `--update=<url>`, or from the next argument when that
 * argument is an http(s) URL. Nothing after `--` is ever consumed.
 */
function parseLock(rest: string[]): Command {
  const args: string[] = [];
  let updateUrl: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--") {
      args.push(...rest.slice(i));
      break;
    }
    if (arg.startsWith("--update=")) {
      updateUrl = arg.slice("--update=".length);
      if (!HTTP_URL.test(updateUrl)) throw new UsageError("--update takes an http(s) URL");
      args.push("--update");
      continue;
    }
    if (arg === "--update") {
      const next = rest[i + 1];
      if (next !== undefined && HTTP_URL.test(next)) {
        updateUrl = next;
        i++;
      }
    }
    args.push(arg);
  }

  const p = parse("lock", args);
  if (flag(p, "help")) return { name: "help" };
  const check = flag(p, "check");
  const update = flag(p, "update");
  if (check && update) throw new UsageError("--check and --update cannot be used together");
  const cmd: Extract<Command, { name: "lock" }> = {
    name: "lock",
    paths: p.positionals,
    check,
    update,
    archive: !flag(p, "no-archive"),
  };
  if (updateUrl !== undefined) cmd.updateUrl = updateUrl;
  return cmd;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined) {
    throw new UsageError(`${name} must be one of ${allowed.join(", ")}; got ${JSON.stringify(value)}`);
  }
  return found;
}

const DECIMAL = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

function parseUnitInterval(value: string): number {
  const n = DECIMAL.test(value) ? Number(value) : Number.NaN;
  if (!(n >= 0 && n <= 1)) {
    throw new UsageError(`--min-confidence must be a number from 0 to 1; got ${JSON.stringify(value)}`);
  }
  return n;
}

const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** Accepts `YYYY-MM-DD` (UTC midnight) or a date-time with `Z` or an offset. */
function parseIsoDate(value: string): Date {
  const bad = new UsageError(
    `--linked-at must be an ISO 8601 date such as 2021-06-01 or 2021-06-01T12:00:00Z; got ${JSON.stringify(value)}`,
  );
  const m = ISO_DATE.exec(value);
  if (!m) throw bad;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw bad;
  }
  if (m[4] === undefined) return probe;
  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6] ?? "0")];
  if (hour > 23 || minute > 59 || second > 59) throw bad;
  const zone = m[7]!;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) throw bad;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw bad;
  return date;
}
