/**
 * Runs the committed bundle (dist/index.mjs) from a copy outside the
 * repository, so it has no node_modules to fall back on (R9.2). The pull
 * request adds no link, so the run makes no network request.
 */

import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseOutputFile } from "./support/action-env.js";
import { tempRepo, type TempRepo } from "./support/repo.js";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const cleanup: string[] = [];
let repo: TempRepo | undefined;

afterEach(() => {
  repo?.remove();
  repo = undefined;
  for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true });
});

function copyBundle(): string {
  const dir = mkdtempSync(join(tmpdir(), "necro-dist-"));
  cleanup.push(dir);
  mkdirSync(join(dir, "dist"));
  copyFileSync(join(dist, "index.mjs"), join(dir, "dist", "index.mjs"));
  copyFileSync(fileURLToPath(new URL("../action.yml", import.meta.url)), join(dir, "action.yml"));
  return join(dir, "dist", "index.mjs");
}

function runNode(script: string, env: Record<string, string>): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [script], { env, shell: false, windowsHide: true, timeout: 120_000 }, (err, stdout) => {
      const code = err && typeof err.code === "number" ? err.code : err ? -1 : 0;
      resolve({ code, stdout });
    });
  });
}

const baseEnv = (): Record<string, string> => ({
  PATH: process.env.PATH ?? "",
  SystemRoot: process.env.SystemRoot ?? "",
  INPUT_TOKEN: "ghs_dist_token",
});

describe("dist/index.mjs", () => {
  it("loads without node_modules and exits 2 with ::error:: for a pr run on a push event", async () => {
    const script = copyBundle();
    const r = await runNode(script, { ...baseEnv(), INPUT_MODE: "pr", GITHUB_EVENT_NAME: "push" });
    expect(r.code).toBe(2);
    expect(r.stdout.split("\n")[0]).toBe("::add-mask::ghs_dist_token");
    expect(r.stdout).toMatch(/^::error::/m);
  });

  it("runs a fork pull request end to end and sets the outputs", async () => {
    const script = copyBundle();
    repo = tempRepo();
    const base = repo.commit({ "a.md": "intro\n" }, "base");
    repo.git("checkout", "-q", "-b", "feature");
    repo.commit({ "a.md": "intro\nmore text\n" }, "feature");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    const runner = mkdtempSync(join(tmpdir(), "necro-dist-runner-"));
    cleanup.push(runner);
    const event = join(runner, "event.json");
    writeFileSync(
      event,
      JSON.stringify({ pull_request: { number: 1, base: { sha: base, repo: { full_name: "o/r" } }, head: { repo: { full_name: "f/r" } } } }),
    );
    writeFileSync(join(runner, "out"), "");
    writeFileSync(join(runner, "sum"), "");
    const r = await runNode(script, {
      ...baseEnv(),
      INPUT_MODE: "pr",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: event,
      GITHUB_WORKSPACE: repo.dir,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SHA: repo.git("rev-parse", "HEAD"),
      GITHUB_OUTPUT: join(runner, "out"),
      GITHUB_STEP_SUMMARY: join(runner, "sum"),
    });
    expect(r.stdout).not.toMatch(/^::error/m);
    expect(r.code).toBe(0);
    expect(parseOutputFile(readFileSync(join(runner, "out"), "utf8"))).toEqual({
      "sarif-file": "necromancer.sarif",
      findings: "0",
      failed: "false",
      "resurrection-pr": "",
    });
  });
});
