// Bundles the Action into dist/index.mjs, a single self-contained ES module
// that runs on a clean runner with no node_modules, and writes
// dist/THIRD_PARTY_LICENSES.txt with the license text of every bundled
// package. The output is deterministic: a rebuild of a clean tree reproduces
// the committed bytes, which the action-dist CI job checks.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const coreSrc = path.resolve(pkgDir, "../core/src");
const distDir = path.join(pkgDir, "dist");

/** Keep in step with runs.using in action.yml. */
const NODE_TARGET = "node24";

/** Core is bundled from source, so the build does not depend on a stale core dist/. */
const CORE_ENTRIES = {
  "@link-necromancer/core": "index.ts",
  "@link-necromancer/core/pure": "pure.ts",
  "@link-necromancer/core/node": "node/index.ts",
  "@link-necromancer/core/testing": "testing.ts",
};

const coreFromSource = {
  name: "core-from-source",
  setup(b) {
    b.onResolve({ filter: /^@link-necromancer\/core(\/(pure|node|testing))?$/ }, (args) => ({
      path: path.join(coreSrc, CORE_ENTRIES[args.path]),
    }));
  },
};

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const result = await build({
  absWorkingDir: pkgDir,
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.mjs",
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

const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i;

/** Nearest package.json above `file` that is inside a node_modules directory. */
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

const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const abs = path.resolve(pkgDir, input);
  if (!abs.includes(`${path.sep}node_modules${path.sep}`)) continue;
  const root = packageRoot(abs);
  if (!root) continue;
  const id = `${root.meta.name}@${root.meta.version}`;
  if (!packages.has(id)) packages.set(id, root);
}

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sections = [...packages.keys()].sort(byCodeUnit).map((id) => {
  const { dir, meta } = packages.get(id);
  const files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort(byCodeUnit);
  const license = typeof meta.license === "string" ? meta.license : "UNKNOWN";
  const texts = files.map((f) => readFileSync(path.join(dir, f), "utf8").replace(/\r\n?/g, "\n").trimEnd());
  const body = texts.length > 0 ? texts.join("\n\n") : `(No license file in the package; package.json declares ${license}.)`;
  return `${"=".repeat(78)}\n${id} (${license})\n${"=".repeat(78)}\n\n${body}\n`;
});

writeFileSync(
  path.join(distDir, "THIRD_PARTY_LICENSES.txt"),
  `Third-party software bundled in dist/index.mjs\n\n${sections.join("\n")}`,
);

console.log(`dist/index.mjs built for ${NODE_TARGET} with ${packages.size} bundled packages`);
