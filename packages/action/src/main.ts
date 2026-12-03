/**
 * GitHub Action entry point: mask the token, read the context, dispatch the
 * mode, set the outputs and return the exit code (R9.4–R9.8).
 *
 * Exit codes: 0 pass, 1 the `pr` failure threshold was met, 2 a tool,
 * config, permission or git error (reported with `::error::`).
 */

import { appendFileSync, readFileSync } from "node:fs";
import { LockError, NecroError, type Ports } from "@link-necromancer/core";
import { RepoError, createGit, workTreeStatus, type Git } from "@link-necromancer/core/node";
import { PermissionError, createApi } from "./github/api.js";
import { runPatrolMode } from "./modes/patrol.js";
import { runPrMode, type ModeResult } from "./modes/pr.js";
import { createRunner, type Runner } from "./runner/commands.js";
import { ActionInputError, readContext } from "./runner/context.js";

export type ExitCode = 0 | 1 | 2;

export interface MainDeps {
  env: Readonly<Record<string, string | undefined>>;
  stdout: { write(s: string): unknown };
  /** Reads the event payload; default `fs.readFileSync(p, 'utf8')`. */
  readFile?: (p: string) => string;
  /** Appends to GITHUB_OUTPUT and GITHUB_STEP_SUMMARY; default `fs.appendFileSync`. */
  appendFile?: (p: string, data: string) => void;
  /** Injected in tests; default: core Node ports built from the context. */
  ports?: Ports;
  /** fetch for the GitHub API wrapper (tests pass one bound to a MockAgent). */
  fetch?: typeof fetch;
  now?: () => Date;
  /** Injected in tests; default: core `createGit`. */
  createGit?: (cwd: string) => Git;
}

/**
 * Throws NOT_A_REPO only when git answers that the workspace is not a work
 * tree. A git failure (timeout, failed start, a refused repository) is
 * thrown as GIT_FAILED with its own message, so a slow git under load is
 * not reported as a missing checkout.
 */
async function requireWorkTree(git: Git): Promise<void> {
  const status = await workTreeStatus(git);
  if (status.kind === "git-failed") throw new RepoError(status.message, "GIT_FAILED");
  if (status.kind === "outside") {
    throw new RepoError("GITHUB_WORKSPACE is not a git checkout; run actions/checkout before this Action", "NOT_A_REPO");
  }
}

function messageOf(err: unknown): string | undefined {
  if (err instanceof LockError) return `links.lock is invalid at ${err.path} (${err.rule}): ${err.message}`;
  if (err instanceof PermissionError) return err.message;
  if (err instanceof ActionInputError) return err.message;
  if (err instanceof RepoError) return err.message;
  if (err instanceof NecroError) return `${err.code}: ${err.message}`;
  return undefined;
}

function report(runner: Runner, err: unknown): void {
  const known = messageOf(err);
  if (known !== undefined) {
    runner.error(known);
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  runner.error(`Unexpected error: ${message}`);
  if (err instanceof Error && err.stack) runner.debug(err.stack);
}

export async function main(deps: MainDeps): Promise<ExitCode> {
  const { env } = deps;
  const appendFile = deps.appendFile ?? ((p: string, data: string) => appendFileSync(p, data, "utf8"));
  const runner = createRunner(env, {
    write: (line) => void deps.stdout.write(line),
    appendFile,
  });
  // Before any other output (R9.7).
  runner.mask((env.INPUT_TOKEN ?? "").trim());

  try {
    const ctx = readContext(env, deps.readFile ?? ((p) => readFileSync(p, "utf8")));
    const git = (deps.createGit ?? createGit)(ctx.workspace);
    await requireWorkTree(git);
    const api = createApi(ctx, deps.fetch ? { fetch: deps.fetch } : {});
    const modeDeps = {
      runner,
      api,
      git,
      now: deps.now ?? (() => new Date()),
      ...(deps.ports ? { ports: deps.ports } : {}),
    };
    const result: ModeResult = ctx.mode === "pr" ? await runPrMode(ctx, modeDeps) : await runPatrolMode(ctx, modeDeps);

    runner.setOutput("sarif-file", ctx.sarifFile);
    runner.setOutput("findings", String(result.findings));
    runner.setOutput("failed", String(result.failed));
    runner.setOutput("resurrection-pr", result.resurrectionPr);
    if (result.failed) runner.info("Link Necromancer: the failure threshold was met.");
    return result.exitCode;
  } catch (err) {
    report(runner, err);
    return 2;
  }
}
