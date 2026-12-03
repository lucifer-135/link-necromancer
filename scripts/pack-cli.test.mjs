import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Runs pnpm the way the current pnpm process was started, so no shell is needed. */
function pnpm(args, cwd) {
  const execPath = process.env.npm_execpath;
  const options = { cwd, encoding: "utf8" };
  if (execPath && /pnpm/i.test(path.basename(execPath)) && fs.existsSync(execPath)) {
    return /\.c?js$/i.test(execPath)
      ? spawnSync(process.execPath, [execPath, ...args], options)
      : spawnSync(execPath, args, options);
  }
  if (process.platform === "win32") {
    return spawnSync("cmd.exe", ["/d", "/s", "/c", `"pnpm ${args.join(" ")}"`], { ...options, windowsVerbatimArguments: true });
  }
  return spawnSync("pnpm", args, options);
}

/** The npx that ships with this Node, run through node so no shell is needed. */
function npx(args, options) {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  ];
  const cli = candidates.find((file) => fs.existsSync(file));
  if (cli) return spawnSync(process.execPath, [cli, ...args], { ...options, encoding: "utf8" });
  return spawnSync("npx", args, { ...options, encoding: "utf8" });
}

/** Reads one file from a .tgz without a tar dependency. */
function readFromTarball(tarball, name) {
  const tar = gunzipSync(fs.readFileSync(tarball));
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
    const prefix = field(345, 155);
    const entry = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const start = offset + 512;
    if (entry === name) return tar.subarray(start, start + size).toString("utf8");
    offset = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

let tarball;
let packOutput;
let emptyDir;

beforeAll(() => {
  const result = pnpm(["pack:cli"], ROOT);
  packOutput = `${result.stdout}${result.stderr}`;
  expect(result.status, packOutput).toBe(0);
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/cli/package.json"), "utf8")).version;
  tarball = path.join(ROOT, "dist", `link-necromancer-cli-${version}.tgz`);
}, 300_000);

afterAll(() => {
  if (emptyDir) fs.rmSync(emptyDir, { recursive: true, force: true });
});

describe("pack:cli", () => {
  it("writes the tarball into the gitignored dist/", () => {
    expect(fs.existsSync(tarball), packOutput).toBe(true);
  });

  it("ships a package.json with no dependencies, no scripts and no workspace: string", () => {
    const text = readFromTarball(tarball, "package/package.json");
    expect(text).not.toBeNull();
    const manifest = JSON.parse(text ?? "{}");
    expect(manifest).not.toHaveProperty("dependencies");
    expect(manifest).not.toHaveProperty("devDependencies");
    expect(manifest).not.toHaveProperty("scripts");
    expect(text).not.toContain("workspace:");
    expect(Object.keys(manifest).sort()).toEqual(["bin", "engines", "name", "type", "version"]);
    expect(readFromTarball(tarball, `package/${manifest.bin.necro.replace(/^\.\//, "")}`)).not.toBeNull();
  });

  it("runs with npx from an empty folder outside the repository, offline", () => {
    emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "necro-npx-"));
    expect(path.relative(ROOT, emptyDir).startsWith("..")).toBe(true);
    const copy = path.join(emptyDir, path.basename(tarball));
    fs.copyFileSync(tarball, copy);
    // `file:` marks the absolute path as a package spec; a bare path on Windows
    // is run as a command, which opens the .tgz with its file association.
    const spec = `file:${copy.split(path.sep).join("/")}`;
    const run = npx(["--yes", spec, "check", "https://example.invalid/"], {
      cwd: emptyDir,
      env: {
        ...process.env,
        npm_config_offline: "true",
        npm_config_update_notifier: "false",
        npm_config_cache: path.join(emptyDir, ".npm-cache"),
        NO_COLOR: "1",
      },
    });
    const out = `${run.stdout}${run.stderr}`;
    expect(out).toMatch(/verdict\s+unknown\/skipped/);
  });
});
