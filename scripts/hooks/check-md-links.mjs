#!/usr/bin/env node
/**
 * Command for the Kiro hook .kiro/hooks/check-links-on-md-save.json.
 *
 * Reads the hook's JSON from stdin, takes the saved file's path and runs the
 * built necro CLI on that one file without the séance. Uses Node built-ins
 * only, never writes a file and always exits 0, so a save never fails
 * because of this hook. Every problem becomes a one-line notice.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TIMEOUT_MS = 25_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = path.join(root, "packages", "cli", "dist", "bin.js");

function say(line) {
  process.stdout.write(`${line}\n`);
}

/** Reads stdin to the end; an interactive terminal counts as no input. */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The saved path from the hook input. The field is not documented for
 * PostFileSave, so each candidate from the release design is tried in turn:
 * `path`, `file_path`, `tool_input.path`.
 */
function savedPath(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const toolInput = typeof data.tool_input === "object" && data.tool_input !== null ? data.tool_input : {};
  for (const value of [data.path, data.file_path, toolInput.path]) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** POSIX path of `file` relative to the workspace root, or null when it lies outside. */
function insideRoot(file) {
  const abs = path.resolve(root, file);
  for (const [base, target] of [
    [root, abs],
    [realOrSelf(root), realOrSelf(abs)],
  ]) {
    const rel = path.relative(base, target);
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  }
  return null;
}

function runCli(rel) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [bin, "scan", rel, "--no-seance"],
      { cwd: root, shell: false, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
      (err, stdout, stderr) => {
        if (stdout) process.stdout.write(stdout);
        if (stderr) process.stdout.write(stderr);
        if (err && err.killed) say("Link check stopped after 25 s.");
        else if (err && typeof err.code !== "number") say(`Link check could not run: ${err.message}`);
        resolve();
      },
    );
  });
}

async function main() {
  const file = savedPath(await readStdin());
  if (file === null) {
    say("Link check skipped: the hook input named no saved file.");
    return;
  }
  const rel = insideRoot(file);
  if (rel === null) {
    say("Link check skipped: the saved file is outside the workspace.");
    return;
  }
  if (!fs.existsSync(bin)) {
    say("Link check skipped: run pnpm build first.");
    return;
  }
  await runCli(rel);
}

main()
  .catch((err) => say(`Link check skipped: ${err instanceof Error ? err.message : String(err)}`))
  .finally(() => {
    process.exitCode = 0;
  });
