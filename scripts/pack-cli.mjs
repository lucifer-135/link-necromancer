#!/usr/bin/env node
// Builds the CLI release tarball dist/link-necromancer-cli-<version>.tgz.
//
// 1. esbuild bundles packages/cli/src/bin.ts with core (from source) and every
//    library into one ES module. esbuild is a dev dependency of the Action
//    only, so this script re-runs itself through
//    `pnpm --filter @link-necromancer/action exec` and loads esbuild from there.
// 2. A generated package.json holds only name, version, type, bin and engines:
//    no dependencies, no scripts.
// 3. `pnpm pack` makes the tarball. Nothing is uploaded.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = fileURLToPath(import.meta.url);
const CLI_DIR = path.join(ROOT, "packages", "cli");
const CORE_SRC = path.join(ROOT, "packages", "core", "src");
const DIST = path.join(ROOT, "dist");
const STAGE = path.join(DIST, "cli-package");
const BIN_FILE = "bin.js";
const NODE_TARGET = "node24";

const CORE_ENTRIES = {
  "@link-necromancer/core": "index.ts",
  "@link-necromancer/core/pure": "pure.ts",
  "@link-necromancer/core/node": "node/index.ts",
  "@link-necromancer/core/testing": "testing.ts",
};

function fail(message) {
  console.error(`pack:cli: ${message}`);
  process.exit(1);
}

/** Runs pnpm the way the current pnpm process was started, so no shell is needed. */
function pnpm(args, cwd) {
  const [command, commandArgs, extra = {}] = pnpmCommand(args);
  const result = spawnSync(command, commandArgs, { ...extra, cwd, stdio: "inherit" });
  if (result.status !== 0) fail(`pnpm ${args.join(" ")} failed`);
}

/** [command, args, extra spawn options] for pnpm. */
function pnpmCommand(args) {
  const execPath = process.env.npm_execpath;
  if (execPath && /pnpm/i.test(path.basename(execPath)) && existsSync(execPath)) {
    if (/\.c?js$/i.test(execPath)) return [process.execPath, [execPath, ...args]];
    return [execPath, args];
  }
  // Started outside pnpm: on Windows pnpm is a .cmd shim, which needs a shell.
  if (process.platform === "win32") {
    const line = ["pnpm", ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(" ");
    return ["cmd.exe", ["/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true }];
  }
  return ["pnpm", args];
}

const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i;

function packageRoot(file) {
  let dir = path.dirname(file);
  while (dir.includes(`${path.sep}node_modules${path.sep}`)) {
    const pj = path.join(dir, "package.json");
    if (existsSync(pj)) {
      const meta = JSON.parse(readFileSync(pj, "utf8"));
      if (typeof meta.name === "string" && typeof meta.version === "string") return { dir, meta };
    }
    dir = path.dirname(dir);
  }
  return null;
}

function thirdPartyLicenses(metafile, workingDir) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const abs = path.resolve(workingDir, input);
    if (!abs.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const root = packageRoot(abs);
    if (root) packages.set(`${root.meta.name}@${root.meta.version}`, root);
  }
  const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const sections = [...packages.keys()].sort(byCodeUnit).map((id) => {
    const { dir, meta } = packages.get(id);
    const license = typeof meta.license === "string" ? meta.license : "UNKNOWN";
    const files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort(byCodeUnit);
    const texts = files.map((f) => readFileSync(path.join(dir, f), "utf8").replace(/\r\n?/g, "\n").trimEnd());
    const body = texts.length > 0 ? texts.join("\n\n") : `(No license file in the package; package.json declares ${license}.)`;
    return `${"=".repeat(78)}\n${id} (${license})\n${"=".repeat(78)}\n\n${body}\n`;
  });
  return `Third-party software bundled in ${BIN_FILE}\n\n${sections.join("\n")}`;
}

async function bundle() {
  // pnpm exec runs this in packages/action, where esbuild is installed.
  const requireFromAction = createRequire(path.join(process.cwd(), "package.json"));
  const { build } = await import(pathToFileURL(requireFromAction.resolve("esbuild")).href);
  const coreFromSource = {
    name: "core-from-source",
    setup(b) {
      b.onResolve({ filter: /^@link-necromancer\/core(\/(pure|node|testing))?$/ }, (args) => ({
        path: path.join(CORE_SRC, CORE_ENTRIES[args.path]),
      }));
    },
  };
  const result = await build({
    absWorkingDir: CLI_DIR,
    entryPoints: ["src/bin.ts"],
    outfile: path.join(STAGE, BIN_FILE),
    bundle: true,
    platform: "node",
    format: "esm",
    target: NODE_TARGET,
    minify: false,
    sourcemap: false,
    metafile: true,
    legalComments: "none",
    charset: "utf8",
    logLevel: "warning",
    plugins: [coreFromSource],
    // CommonJS dependencies call require() for Node built-ins.
    banner: {
      js: 'import { createRequire as __necroCreateRequire } from "node:module";\nconst require = __necroCreateRequire(import.meta.url);',
    },
  });
  writeFileSync(path.join(STAGE, "THIRD_PARTY_LICENSES.txt"), thirdPartyLicenses(result.metafile, CLI_DIR));
}

async function main() {
  if (process.argv[2] === "--bundle") {
    await bundle();
    return;
  }

  const cli = JSON.parse(readFileSync(path.join(CLI_DIR, "package.json"), "utf8"));
  if (typeof cli.name !== "string" || typeof cli.version !== "string") fail("packages/cli/package.json has no name or version");
  const tarballName = `${cli.name.replace(/^@/, "").replace("/", "-")}-${cli.version}.tgz`;

  rmSync(STAGE, { recursive: true, force: true });
  rmSync(path.join(DIST, tarballName), { force: true });
  mkdirSync(STAGE, { recursive: true });

  pnpm(["--filter", "@link-necromancer/action", "exec", "node", SELF, "--bundle"], ROOT);
  if (!existsSync(path.join(STAGE, BIN_FILE))) fail("esbuild wrote no bundle");

  const manifest = {
    name: cli.name,
    version: cli.version,
    type: "module",
    bin: { necro: `./${BIN_FILE}` },
    engines: { node: ">=24" },
  };
  writeFileSync(path.join(STAGE, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (existsSync(path.join(ROOT, "LICENSE"))) cpSync(path.join(ROOT, "LICENSE"), path.join(STAGE, "LICENSE"));

  pnpm(["pack", "--pack-destination", DIST], STAGE);
  const tarball = path.join(DIST, tarballName);
  if (!existsSync(tarball)) fail(`pnpm pack did not write ${tarballName}`);
  console.log(`pack:cli: wrote ${path.relative(ROOT, tarball).split(path.sep).join("/")}`);
}

await main();
