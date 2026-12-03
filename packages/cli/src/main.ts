/**
 * `necro` entry point: command dispatch and top-level error handling.
 *
 * Exit codes: 0 pass, 1 failure threshold met (or `lock --check` problems,
 * or a failed `lock --update`), 2 any error. Error messages can carry text
 * from scanned files, so they pass through sanitizeTerminal; the stack is
 * printed only with NECRO_DEBUG=1, and no error path prints the environment.
 */

import { LockError, NecroError, type Cache, type Ports } from "@link-necromancer/core";
import { RepoError, type Git } from "@link-necromancer/core/node";
import { UsageError, parseCommand, usage } from "./args.js";
import { baselineCommand } from "./commands/baseline.js";
import { checkCommand } from "./commands/check.js";
import { fixCommand } from "./commands/fix.js";
import { lockCommand } from "./commands/lock.js";
import { createContext } from "./commands/prepare.js";
import { scanCommand } from "./commands/scan.js";
import { CliError } from "./errors.js";
import { sanitizeTerminal } from "./pretty.js";

export type ExitCode = 0 | 1 | 2;

export interface CliDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stdout: NodeJS.WritableStream & { isTTY?: boolean };
  stderr: NodeJS.WritableStream;
  /** Default: core/node createNodePorts({ githubToken: env.GITHUB_TOKEN, git, scheduler }). */
  ports?: Ports;
  /** Default: core DiskCache in the user cache folder (see cache-dir.ts); never inside the scanned repository. */
  cache?: Cache;
  /** Default: process.platform. Chooses the user cache folder. */
  platform?: NodeJS.Platform;
  /** Default: os.homedir(). Used for the user cache folder. */
  homedir?: string;
  /** Default: createGit(cwd) inside a git work tree, else null. */
  git?: Git | null;
  /** Clock for lock dates; default the system clock. */
  now?: () => Date;
}

function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve) => {
    stream.write(text, () => resolve());
  });
}

function describe(err: unknown): string {
  if (err instanceof UsageError || err instanceof CliError) return err.message;
  if (err instanceof NecroError) return `${err.code === "INVALID_CONFIG" ? "" : `${err.code}: `}${err.message}`;
  if (err instanceof RepoError) {
    const hint =
      err.code === "NOT_A_REPO"
        ? " (git is needed for this)"
        : err.code === "BAD_REF" || err.code === "MISSING_COMMIT"
          ? " (check the git ref)"
          : "";
    return `${err.message}${hint}`;
  }
  if (err instanceof LockError) return `links.lock is invalid: ${err.message}`;
  return `unexpected error: ${err instanceof Error ? err.message : String(err)}`;
}

export async function run(argv: readonly string[], deps: CliDeps): Promise<ExitCode> {
  try {
    const cmd = parseCommand(argv);
    if (cmd.name === "help") {
      await write(deps.stdout, `${usage()}\n`);
      return 0;
    }
    const ctx = await createContext(deps);
    switch (cmd.name) {
      case "scan":
        return await scanCommand(cmd, ctx);
      case "fix":
        return await fixCommand(cmd, ctx);
      case "check":
        return await checkCommand(cmd, ctx);
      case "baseline":
        return await baselineCommand(cmd, ctx);
      case "lock":
        return await lockCommand(cmd, ctx);
    }
  } catch (err) {
    let text = `necro: ${sanitizeTerminal(describe(err))}\n`;
    if (err instanceof UsageError) text += `\n${usage()}\n`;
    if (deps.env.NECRO_DEBUG === "1" && err instanceof Error && err.stack !== undefined) {
      text += `${sanitizeTerminal(err.stack, true)}\n`;
    }
    await write(deps.stderr, text);
    return 2;
  }
}
