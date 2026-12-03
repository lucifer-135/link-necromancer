/**
 * Census command line.
 *
 *   select  [--date YYYY-MM-DD] [--count N]   build repos.json from the GitHub search API (live)
 *   run     [--concurrency N]                 clone and check every repository; resumable
 *   publish [--date YYYY-MM-DD]               write out/census.json and out/census.md
 *
 * Exit codes: 0 done, 1 stopped or incomplete, 2 bad arguments or input.
 *
 * Output never names a repository, owner, link or domain: `run` prints one
 * line of counts per repository, and error messages come from fixed text or
 * from errors whose messages are known to hold no names.
 *
 * `run` hands `GITHUB_TOKEN` from the environment, when set, to the GitHub
 * client for owner lookups (60 an hour without it). Clones never get it.
 */

import { readFile, rename, rm, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Scheduler, type Ports } from "@link-necromancer/core";
import { createGit, createNodePorts, type Git, type NodePortsOptions } from "@link-necromancer/core/node";
import { aggregate } from "./aggregate.js";
import { CloneError, type ExecFileFn } from "./clone.js";
import { CensusInputError, inputDigest, isValidDate, parseInput, type CensusInput } from "./input.js";
import { publish } from "./publish.js";
import { DEFAULT_REPO_CONCURRENCY, MAX_REPO_CONCURRENCY, formatProgress, runCensus } from "./run.js";
import { DEFAULT_COUNT, writeRepoList } from "./select.js";
import { loadResults } from "./state.js";

export interface CensusPaths {
  /** `repos.json`. */
  input: string;
  /** `.census/` (git-ignored): results and clones. */
  stateDir: string;
  /** `out/`: the published files. */
  outDir: string;
}

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

export const DEFAULT_PATHS: Readonly<CensusPaths> = Object.freeze({
  input: join(PACKAGE_DIR, "repos.json"),
  stateDir: join(PACKAGE_DIR, ".census"),
  outDir: join(PACKAGE_DIR, "out"),
});

export interface MainDeps {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  paths?: CensusPaths;
  /** Offline ports for tests; a real run builds production ports. */
  ports?: Ports;
  /** Builds the production ports; tests pass a spy. Default `createNodePorts`. */
  createPorts?: (options: NodePortsOptions) => Ports;
  /** Environment read for `GITHUB_TOKEN`; default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Clone base for tests. */
  base?: string;
  execFile?: ExecFileFn;
  /** Stop on Ctrl+C; default true. */
  installSignalHandlers?: boolean;
  now?: () => Date;
}

/** The core package version. */
export function engineVersion(): string {
  const text = readFileSync(new URL("../../../packages/core/package.json", import.meta.url), "utf8");
  const version = (JSON.parse(text) as { version?: unknown }).version;
  if (typeof version !== "string") throw new Error("core package.json has no version");
  return version;
}

const CORE_DIR = fileURLToPath(new URL("../../../packages/core", import.meta.url));
const COMMIT_RE = /^[0-9a-f]{40}$/;

export interface EngineIdOptions {
  /** Git runner in `packages/core`; null when there is none. Default `createGit(packages/core)`. */
  git?: Git | null;
}

/**
 * The engine identifier stored with every result and published: the core
 * version plus, when git can name it, the last commit that changed
 * `packages/core` (`0.0.1+<sha>`), with `.dirty` when `packages/core` has
 * uncommitted changes. Stored results count only for the same identifier, so
 * results from before a core fix are never mixed with later ones. Without git,
 * a repository or a commit it is the version alone.
 */
export async function engineId(options: EngineIdOptions = {}): Promise<string> {
  const version = engineVersion();
  const git = options.git === undefined ? createGit(CORE_DIR) : options.git;
  if (git === null) return version;
  try {
    const log = await git.run(["log", "-1", "--format=%H", "--", "."]);
    const sha = log.stdout.toString("utf8").trim();
    if (log.code !== 0 || !COMMIT_RE.test(sha)) return version;
    const status = await git.run(["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]);
    // A failed status cannot vouch for a clean tree.
    const dirty = status.code !== 0 || status.stdout.length > 0;
    return `${version}+${sha}${dirty ? ".dirty" : ""}`;
  } catch {
    return version;
  }
}

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

class IncompleteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IncompleteError";
  }
}

const OPTIONS: Record<string, readonly string[]> = {
  select: ["--date", "--count"],
  run: ["--concurrency"],
  publish: ["--date"],
};

function parseArgs(argv: readonly string[]): { command: string; values: Map<string, string> } {
  const [command, ...rest] = argv;
  if (command === undefined || !Object.hasOwn(OPTIONS, command)) {
    throw new UsageError("usage: census select|run|publish [options]");
  }
  const allowed = OPTIONS[command]!;
  const values = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (!allowed.includes(name)) throw new UsageError(`unknown option for ${command}; allowed: ${allowed.join(", ")}`);
    const value = eq === -1 ? rest[++i] : arg.slice(eq + 1);
    if (value === undefined) throw new UsageError(`${name} needs a value`);
    values.set(name, value);
  }
  return { command, values };
}

function dateOption(values: Map<string, string>, now: Date): string {
  const date = values.get("--date") ?? now.toISOString().slice(0, 10);
  if (!isValidDate(date)) throw new UsageError("--date must be a calendar date YYYY-MM-DD");
  return date;
}

function intOption(values: Map<string, string>, name: string, fallback: number, min: number, max: number): number {
  const raw = values.get(name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new UsageError(`${name} must be a whole number from ${min} to ${max}`);
  }
  return Number(raw);
}

async function readInput(path: string): Promise<CensusInput> {
  return parseInput(await readFile(path));
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, "utf8");
  try {
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

async function commandRun(values: Map<string, string>, deps: MainDeps, paths: CensusPaths): Promise<number> {
  const concurrency = intOption(values, "--concurrency", DEFAULT_REPO_CONCURRENCY, 1, MAX_REPO_CONCURRENCY);
  const input = await readInput(paths.input);
  const scheduler = new Scheduler({ globalConcurrency: 16, perHostConcurrency: 2 });
  // The token is handed to the GitHub client only: never printed, stored or written to a result.
  const githubToken = (deps.env ?? process.env)["GITHUB_TOKEN"] ?? "";
  if (githubToken === "") {
    deps.stderr("GITHUB_TOKEN is not set: GitHub answers 60 owner lookups an hour, so some GitHub links will not be checked for namespace-available.");
  }
  const ports = deps.ports ?? (deps.createPorts ?? createNodePorts)({ scheduler, githubToken, git: null });
  const engine = await engineId();
  const controller = new AbortController();
  let interrupts = 0;
  const onSigint = (): void => {
    interrupts++;
    if (interrupts === 1) {
      deps.stderr("Stopping. Finished repositories are saved; run the same command again to continue.");
      controller.abort();
    } else {
      process.exit(130);
    }
  };
  const handle = deps.installSignalHandlers !== false;
  if (handle) process.on("SIGINT", onSigint);
  try {
    const summary = await runCensus({
      input,
      engine,
      stateDir: paths.stateDir,
      ports,
      scheduler,
      concurrency,
      signal: controller.signal,
      onProgress: (p) => deps.stdout(formatProgress(p)),
      ...(deps.base !== undefined ? { base: deps.base } : {}),
      ...(deps.execFile ? { execFile: deps.execFile } : {}),
    });
    if (summary.stopped) {
      deps.stderr(`Stopped at ${formatProgress(summary)}.`);
      return 1;
    }
    deps.stdout(`Census run complete: ${formatProgress(summary)}.`);
    return 0;
  } finally {
    if (handle) process.off("SIGINT", onSigint);
  }
}

async function commandPublish(values: Map<string, string>, deps: MainDeps, paths: CensusPaths): Promise<number> {
  const date = dateOption(values, (deps.now ?? (() => new Date()))());
  const input = await readInput(paths.input);
  const engine = await engineId();
  const results = loadResults(paths.stateDir, inputDigest(input), engine, input.repos);
  if (input.repos.length === 0) throw new IncompleteError("repos.json lists no repositories; run select first");
  if (results.length < input.repos.length) {
    throw new IncompleteError(
      `${results.length} of ${input.repos.length} repositories have results for this input and engine; run the census first`,
    );
  }
  const { json, markdown } = publish(aggregate(results), { date, engine, input });
  await mkdir(paths.outDir, { recursive: true });
  await writeAtomic(join(paths.outDir, "census.json"), json);
  await writeAtomic(join(paths.outDir, "census.md"), markdown);
  deps.stdout(`Published totals for ${results.length} repositories.`);
  return 0;
}

async function commandSelect(values: Map<string, string>, deps: MainDeps, paths: CensusPaths): Promise<number> {
  const date = dateOption(values, (deps.now ?? (() => new Date()))());
  const count = intOption(values, "--count", DEFAULT_COUNT, 1, 1000);
  const input = await writeRepoList(paths.input, date, count);
  deps.stdout(`Selected ${input.repos.length} repositories.`);
  return 0;
}

/** Runs one command and returns the exit code. */
export async function main(argv: readonly string[], deps: MainDeps): Promise<number> {
  const paths = deps.paths ?? DEFAULT_PATHS;
  try {
    const { command, values } = parseArgs(argv);
    if (command === "run") return await commandRun(values, deps, paths);
    if (command === "publish") return await commandPublish(values, deps, paths);
    return await commandSelect(values, deps, paths);
  } catch (err) {
    if (err instanceof UsageError || err instanceof CensusInputError) {
      deps.stderr(err.message);
      return 2;
    }
    if (err instanceof IncompleteError || err instanceof CloneError) {
      deps.stderr(err.message);
      return 1;
    }
    // Other messages may quote file paths or remote text; print only the kind.
    const name = err instanceof Error ? err.name : "error";
    deps.stderr(`census failed (${name})`);
    return 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  process.exitCode = await main(process.argv.slice(2), {
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  });
}
