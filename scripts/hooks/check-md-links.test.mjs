import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const SCRIPT = path.join(here, "check-md-links.mjs");
const HOOK = path.join(repoRoot, ".kiro", "hooks", "check-links-on-md-save.json");

const temps = [];

afterEach(() => {
  while (temps.length > 0) fs.rmSync(temps.pop(), { recursive: true, force: true });
});

/**
 * A throwaway workspace holding a copy of the hook script at the same
 * relative path, so the script finds its root and the CLI build there.
 * `cli` is the body of a fake packages/cli/dist/bin.js, or null for no build.
 */
function workspace(cli) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "necro-hook-"));
  temps.push(root);
  fs.mkdirSync(path.join(root, "scripts", "hooks"), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, "scripts", "hooks", "check-md-links.mjs"));
  fs.writeFileSync(path.join(root, "README.md"), "# Test\n");
  if (cli !== null) {
    fs.mkdirSync(path.join(root, "packages", "cli", "dist"), { recursive: true });
    fs.writeFileSync(path.join(root, "packages", "cli", "dist", "bin.js"), cli);
  }
  return root;
}

/** Every file under root with its size and mtime, to prove nothing was written. */
function snapshot(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else {
        const st = fs.statSync(abs);
        out.push(`${path.relative(root, abs)}|${st.size}|${st.mtimeMs}`);
      }
    }
  };
  walk(root);
  return out.sort();
}

/** Runs the copied hook script with `input` on stdin, from the workspace root. */
function runHook(root, input) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = execFile(
      process.execPath,
      [path.join(root, "scripts", "hooks", "check-md-links.mjs")],
      { cwd: root, timeout: 60_000, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : -1) : 0;
        resolve({ code, out: stdout + stderr, ms: Date.now() - started });
      },
    );
    child.stdin.end(input);
  });
}

const ECHO_CLI = `process.stdout.write("ARGS " + JSON.stringify(process.argv.slice(2)) + "\\n");`;

describe("check-md-links hook script", () => {
  it("prints the skip notice and exits 0 when the CLI build is missing", async () => {
    const root = workspace(null);
    const r = await runHook(root, JSON.stringify({ path: "README.md" }));
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("Link check skipped: run pnpm build first.");
  });

  it("exits 0 with a notice when the input has no path", async () => {
    const root = workspace(ECHO_CLI);
    for (const input of ["", "not json", "{}", JSON.stringify({ path: 42 }), JSON.stringify({ path: "" })]) {
      const r = await runHook(root, input);
      expect(r.code, input).toBe(0);
      expect(r.out, input).not.toContain("ARGS");
      expect(r.out.trim().split("\n"), input).toHaveLength(1);
    }
  });

  it("exits 0 with a notice for a path outside the workspace", async () => {
    const root = workspace(ECHO_CLI);
    const outside = path.join(os.tmpdir(), "elsewhere", "README.md");
    for (const p of ["../README.md", outside]) {
      const r = await runHook(root, JSON.stringify({ path: p }));
      expect(r.code, p).toBe(0);
      expect(r.out, p).not.toContain("ARGS");
      expect(r.out, p).toContain("outside the workspace");
    }
  });

  it.each([
    ["path", { path: "README.md" }],
    ["file_path", { file_path: "README.md" }],
    ["tool_input.path", { tool_input: { path: "README.md" } }],
  ])("reads the saved path from %s and runs scan with --no-seance", async (_name, input) => {
    const root = workspace(ECHO_CLI);
    const r = await runHook(root, JSON.stringify(input));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ARGS ${JSON.stringify(["scan", "README.md", "--no-seance"])}`);
  });

  it("accepts an absolute path inside the workspace and passes it relative to the root", async () => {
    const root = workspace(ECHO_CLI);
    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "docs", "x.md"), "x\n");
    const r = await runHook(root, JSON.stringify({ path: path.join(root, "docs", "x.md") }));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ARGS ${JSON.stringify(["scan", "docs/x.md", "--no-seance"])}`);
  });

  it("still exits 0 and prints the output when the CLI exits 1", async () => {
    const root = workspace(`process.stdout.write("ghost/http-404 README.md:1\\n"); process.exit(1);`);
    const r = await runHook(root, JSON.stringify({ path: "README.md" }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("ghost/http-404 README.md:1");
  });

  it("still exits 0 when the CLI exits 2 with an error on stderr", async () => {
    const root = workspace(`process.stderr.write("necro: boom\\n"); process.exit(2);`);
    const r = await runHook(root, JSON.stringify({ path: "README.md" }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("necro: boom");
  });

  it("kills a CLI that runs longer than 25 s and exits 0", async () => {
    const root = workspace(`setTimeout(() => process.stdout.write("too late\\n"), 120000);`);
    const r = await runHook(root, JSON.stringify({ path: "README.md" }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("Link check stopped after 25 s.");
    expect(r.out).not.toContain("too late");
    expect(r.ms).toBeGreaterThanOrEqual(24_000);
    expect(r.ms).toBeLessThan(30_000);
  }, 60_000);

  it("writes no file", async () => {
    const root = workspace(ECHO_CLI);
    const before = snapshot(root);
    for (const input of [JSON.stringify({ path: "README.md" }), "{}", JSON.stringify({ path: "../x.md" })]) {
      await runHook(root, input);
    }
    expect(snapshot(root)).toEqual(before);
  });

  it("uses only Node built-ins", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    const specifiers = [...src.matchAll(/\bfrom\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const s of specifiers) expect(s.startsWith("node:"), s).toBe(true);
  });
});

describe("check-links-on-md-save hook JSON", () => {
  const hookFile = JSON.parse(fs.readFileSync(HOOK, "utf8"));
  const hook = hookFile.hooks[0];
  const matcher = new RegExp(hook.matcher);

  it("is a v1 PostFileSave command hook that runs the script within 30 s", () => {
    expect(hookFile.version).toBe("v1");
    expect(hookFile.hooks).toHaveLength(1);
    expect(hook.trigger).toBe("PostFileSave");
    expect(hook.action.type).toBe("command");
    expect(hook.action.command).toBe("node scripts/hooks/check-md-links.mjs");
    expect(hook.action.timeout).toBeLessThanOrEqual(30);
    expect(hook.action.timeout).toBeGreaterThan(25);
  });

  it("has no shell operators or variables in its command", () => {
    expect(hook.action.command).not.toMatch(/[|&;<>$%`]/);
  });

  it.each(["README.md", "docs/x.md", "docs\\x.md", "packages/cli/README.md", "C:\\repo\\docs\\x.md", "/repo/README.md"])(
    "matches %s",
    (p) => {
      expect(matcher.test(p)).toBe(true);
    },
  );

  it.each(["docs/a/x.md", ".kiro/specs/a/tasks.md", "x.ts", "README.mdx", "NOTREADME.md", "docs/x.md.bak"])(
    "does not match %s",
    (p) => {
      expect(matcher.test(p)).toBe(false);
    },
  );
});
