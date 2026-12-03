/**
 * `necro baseline`: accept today's findings. Scans without baseline
 * filtering and writes `.necromancer/baseline.json` atomically.
 */

import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { BASELINE_PATH, RepoError, baselineFrom, resolveInside, serializeBaseline } from "@link-necromancer/core/node";
import type { Command } from "../args.js";
import type { ExitCode } from "../main.js";
import { writeReport } from "../output.js";
import { prepare, type CommandContext } from "./prepare.js";

type BaselineCommand = Extract<Command, { name: "baseline" }>;

/**
 * Absolute path for a file the CLI writes under root (`dir/name`): the
 * directory is created when missing and must not be or pass through a
 * symbolic link; an existing target must not be a symbolic link either.
 */
export async function writableTarget(root: string, rel: string): Promise<string> {
  const parts = rel.split("/");
  const name = parts.pop()!;
  let dir = root;
  if (parts.length > 0) {
    await mkdir(path.join(root, ...parts), { recursive: true });
    dir = await resolveInside(root, parts.join("/"));
  }
  const target = path.join(dir, name);
  try {
    if ((await lstat(target)).isSymbolicLink()) {
      throw new RepoError(`${rel} is a symbolic link; refusing to write through it`, "SYMLINK");
    }
  } catch (err) {
    if (err instanceof RepoError) throw err;
  }
  return target;
}

export async function baselineCommand(cmd: BaselineCommand, ctx: CommandContext): Promise<ExitCode> {
  const p = await prepare({ paths: cmd.paths, seance: cmd.seance, baseline: false }, ctx);
  const fps = baselineFrom(p.result.findings);
  const file = await writableTarget(ctx.root, BASELINE_PATH);
  await writeReport(serializeBaseline(fps), { file, stdout: ctx.deps.stdout });
  ctx.warn(`necro: wrote ${BASELINE_PATH} with ${fps.size} ${fps.size === 1 ? "fingerprint" : "fingerprints"}.`);
  return 0;
}
