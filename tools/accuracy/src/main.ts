#!/usr/bin/env node
/**
 * `pnpm --filter @link-necromancer/accuracy start [-- --draft]`
 *
 * Checks every link in links.json once with core's checkUrls over live
 * ports, then prints the false dead rate, each verdict's share of correct
 * results, the run time, the date and the commit. It makes live requests, so
 * it is never part of `pnpm test`.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Scheduler } from "@link-necromancer/core";
import { createNodePorts } from "@link-necromancer/core/node";
import { formatReport } from "./format.js";
import { LabelError, parseLabels } from "./labels.js";
import { gate, runAccuracy } from "./run.js";

const LINKS_FILE = fileURLToPath(new URL("../links.json", import.meta.url));
const USAGE = "Usage: pnpm --filter @link-necromancer/accuracy start [-- --draft]";

function commitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" }).trim();
  } catch {
    return "unknown (git rev-parse failed)";
  }
}

async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a) => a !== "--");
  const unknownArgs = args.filter((a) => a !== "--draft");
  if (unknownArgs.length > 0) {
    process.stderr.write(`Unknown argument: ${unknownArgs.join(" ")}\n${USAGE}\n`);
    return 2;
  }
  const draft = args.includes("--draft");

  let entries;
  try {
    entries = parseLabels(JSON.parse(readFileSync(LINKS_FILE, "utf8")));
  } catch (error) {
    const message = error instanceof LabelError || error instanceof SyntaxError ? error.message : String(error);
    process.stderr.write(`links.json is not valid: ${message}\n`);
    return 2;
  }

  const allowed = gate(entries, { draft });
  if (!allowed.ok) {
    process.stderr.write(`${allowed.message}\n`);
    return 1;
  }

  const scheduler = new Scheduler();
  const githubToken = process.env.GITHUB_TOKEN;
  const ports = createNodePorts({ scheduler, ...(githubToken ? { githubToken } : {}) });
  const report = await runAccuracy(entries, {
    draft: allowed.draft,
    ports,
    runtime: { scheduler },
    commit: commitSha(),
  });
  process.stdout.write(formatReport(report));
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
