import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGitOnPath } from "@link-necromancer/core/node";
import {
  CLONE_TIMEOUT_MS,
  CloneError,
  MAX_CLONE_BYTES,
  cloneArgs,
  cloneEnv,
  cloneRepo,
  type ExecFileFn,
  type ExecFileOptionsLike,
} from "../src/clone.js";

const CANARY = "canaryowner7q/canary-repo-zx";

interface Call {
  file: string;
  args: readonly string[];
  options: ExecFileOptionsLike;
}

function fakeExec(
  outcome: (call: Call) => Error | null = () => null,
  onCall?: (call: Call) => void,
): { fn: ExecFileFn; calls: Call[]; killed: () => boolean } {
  const calls: Call[] = [];
  let killed = false;
  const fn: ExecFileFn = (file, args, options, callback) => {
    const call = { file, args, options };
    calls.push(call);
    onCall?.(call);
    setImmediate(() => callback(outcome(call), "", `fatal: could not read ${CANARY}`));
    return {
      kill: () => {
        killed = true;
        return true;
      },
    };
  };
  return { fn, calls, killed: () => killed };
}

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "census-clone-test-"));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("cloneArgs", () => {
  it("matches the design exactly for GitHub", () => {
    expect(cloneArgs("octo-org/hello.world", "/tmp/dest")).toEqual([
      "-c", "credential.helper=",
      "-c", "core.symlinks=false",
      "-c", "core.longpaths=true",
      "-c", "protocol.allow=never",
      "-c", "protocol.https.allow=always",
      "clone", "--depth=1", "--single-branch", "--no-tags", "--no-recurse-submodules",
      "--filter=blob:limit=1m",
      "--",
      "https://github.com/octo-org/hello.world.git",
      "/tmp/dest",
    ]);
  });

  it("allows long file names, so deep trees clone on Windows", () => {
    const args = cloneArgs("o/r", "/d");
    expect(args.slice(0, args.indexOf("clone"))).toContain("core.longpaths=true");
  });

  it("keeps clones up to 1 GiB", () => {
    expect(MAX_CLONE_BYTES).toBe(1024 * 1024 * 1024);
  });

  it("allows the file protocol only for a file base", () => {
    const args = cloneArgs("o/r", "/d", "file:///srv/repos/");
    expect(args).toContain("protocol.file.allow=always");
    expect(args.at(-2)).toBe("file:///srv/repos/o/r.git");
    expect(cloneArgs("o/r", "/d")).not.toContain("protocol.file.allow=always");
  });

  it.each(["../x", "o/r/../../y", "-o/r", "o/r --upload-pack=x", "o", ""])(
    "rejects an invalid slug %j",
    (slug) => {
      expect(() => cloneArgs(slug, "/d")).toThrow(TypeError);
    },
  );

  it.each(["http://github.com/", "ssh://github.com/", "https://github.com", "ext::sh -c x/"])(
    "rejects base %j",
    (base) => {
      expect(() => cloneArgs("o/r", "/d", base)).toThrow(TypeError);
    },
  );
});

describe("cloneEnv", () => {
  const source = {
    PATH: "/usr/bin",
    SystemRoot: "C:\\Windows",
    GITHUB_TOKEN: "ghp_secret",
    GH_TOKEN: "gho_secret",
    GIT_ASKPASS: "/bin/askpass",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "/evil",
    HOME: "/home/me",
    NPM_TOKEN: "x",
  };

  it("keeps only the process essentials and sets the git safety variables", () => {
    const env = cloneEnv("/tmp/cfg/gitconfig", "/tmp/cfg/templates", "/tmp/cfg", source);
    expect(env).toEqual({
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      HOME: "/tmp/cfg",
      XDG_CONFIG_HOME: "/tmp/cfg",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/tmp/cfg/gitconfig",
      GIT_TEMPLATE_DIR: "/tmp/cfg/templates",
      GIT_ASKPASS: "",
      SSH_ASKPASS: "",
    });
  });

  it("never carries a token", () => {
    const env = cloneEnv("/c", "/t", "/h", source);
    for (const [k, v] of Object.entries(env)) {
      expect(k).not.toMatch(/TOKEN/i);
      expect(v).not.toMatch(/secret/);
    }
  });
});

describe("cloneRepo with a fake execFile", () => {
  it("runs git with the exact args, shell false, a time limit and a clean env", async () => {
    const dest = join(work, "dest");
    const { fn, calls } = fakeExec(() => null, (call) => {
      mkdirSync(call.args.at(-1) as string, { recursive: true });
      const cfg = call.options.env.GIT_CONFIG_GLOBAL;
      expect(readFileSync(cfg, "utf8")).toBe("");
      expect(readdirSync(call.options.env.GIT_TEMPLATE_DIR)).toEqual([]);
    });
    await cloneRepo("o/r", dest, { execFile: fn, env: { PATH: "/bin", GITHUB_TOKEN: "t" } });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    // Started by its absolute path from PATH, never by the bare name.
    expect(isAbsolute(call.file)).toBe(true);
    expect(call.file).toBe(findGitOnPath({ cwd: [process.cwd(), work] }));
    expect(call.args).toEqual(cloneArgs("o/r", dest));
    expect(call.options.shell).toBe(false);
    expect(call.options.timeout).toBe(CLONE_TIMEOUT_MS);
    expect(CLONE_TIMEOUT_MS).toBe(600_000);
    expect(call.options.env.GITHUB_TOKEN).toBeUndefined();
    expect(call.options.env.GIT_TERMINAL_PROMPT).toBe("0");
    // The temporary config directory is removed afterwards.
    expect(existsSync(call.options.env.GIT_CONFIG_GLOBAL)).toBe(false);
    expect(existsSync(dest)).toBe(true);
  });

  it("records a failed clone without the slug or git output and removes the directory", async () => {
    const dest = join(work, "dest");
    const { fn } = fakeExec(
      () => new Error(`git exited 128 for ${CANARY}`),
      (call) => mkdirSync(call.args.at(-1) as string, { recursive: true }),
    );
    const err = await cloneRepo(CANARY, dest, { execFile: fn }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloneError);
    expect((err as CloneError).failure).toBe("clone");
    expect((err as CloneError).message).not.toContain("canary");
    expect(String((err as CloneError).stack)).not.toContain("canary");
    expect(existsSync(dest)).toBe(false);
  });

  it("reports a timeout as a timeout", async () => {
    const dest = join(work, "dest");
    const { fn } = fakeExec(() => Object.assign(new Error("killed"), { killed: true, signal: "SIGKILL" }));
    const err = await cloneRepo("o/r", dest, { execFile: fn }).catch((e: unknown) => e);
    expect((err as CloneError).failure).toBe("timeout");
    expect((err as CloneError).kind).toBe("timeout");
  });

  it("kills git and fails when the clone grows past the size limit", async () => {
    const dest = join(work, "dest");
    let finish: ((error: Error | null) => void) | undefined;
    let killed = false;
    const fn: ExecFileFn = (_file, args, _options, callback) => {
      mkdirSync(args.at(-1) as string, { recursive: true });
      finish = (e) => callback(e, "", "");
      return {
        kill: () => {
          killed = true;
          finish?.(Object.assign(new Error("killed"), { killed: true }));
          return true;
        },
      };
    };
    const err = await cloneRepo("o/r", dest, {
      execFile: fn,
      maxBytes: 10,
      sizePollMs: 5,
      dirSize: async () => 11,
    }).catch((e: unknown) => e);
    expect(killed).toBe(true);
    expect((err as CloneError).kind).toBe("size");
    expect((err as CloneError).failure).toBe("clone");
    expect(existsSync(dest)).toBe(false);
  });

  it("uses the git path it is given and fails without starting anything when none is found", async () => {
    const dest = join(work, "dest");
    const { fn, calls } = fakeExec(() => null, (call) => mkdirSync(call.args.at(-1) as string, { recursive: true }));
    const given = join(work, "bin", process.platform === "win32" ? "git.exe" : "git");
    await cloneRepo("o/r", dest, { execFile: fn, gitPath: given });
    expect(calls[0]?.file).toBe(given);

    const err = await cloneRepo("o/r", join(work, "dest2"), { execFile: fn, gitPath: null }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloneError);
    expect((err as CloneError).kind).toBe("no-git");
    expect(calls).toHaveLength(1);
    expect(existsSync(join(work, "dest2"))).toBe(false);
  });

  it("refuses a relative git path", async () => {
    const { fn, calls } = fakeExec();
    await expect(cloneRepo("o/r", join(work, "dest"), { execFile: fn, gitPath: "git" })).rejects.toThrow(CloneError);
    expect(calls).toHaveLength(0);
  });

  it("kills git and removes the directory when the signal aborts", async () => {
    const dest = join(work, "dest");
    const controller = new AbortController();
    let killed = false;
    const fn: ExecFileFn = (_file, args, _options, callback) => {
      mkdirSync(args.at(-1) as string, { recursive: true });
      setImmediate(() => controller.abort());
      return {
        kill: () => {
          killed = true;
          callback(Object.assign(new Error("killed"), { killed: true }), "", "");
          return true;
        },
      };
    };
    const err = await cloneRepo("o/r", dest, { execFile: fn, signal: controller.signal }).catch((e: unknown) => e);
    expect(killed).toBe(true);
    expect(err).toBeInstanceOf(CloneError);
    expect((err as CloneError).kind).toBe("aborted");
    expect(existsSync(dest)).toBe(false);
  });

  it("starts nothing when the signal has already aborted", async () => {
    const { fn, calls } = fakeExec();
    const err = await cloneRepo("o/r", join(work, "dest"), { execFile: fn, signal: AbortSignal.abort() }).catch(
      (e: unknown) => e,
    );
    expect((err as CloneError).kind).toBe("aborted");
    expect(calls).toHaveLength(0);
  });

  it("refuses a destination that already exists", async () => {
    const { fn, calls } = fakeExec();
    await expect(cloneRepo("o/r", work, { execFile: fn })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("cloneRepo against a local bare repository", () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      stdio: "pipe",
    });

  function makeBare(): string {
    const src = join(work, "src");
    mkdirSync(src);
    git(src, "init", "-q", "-b", "main");
    writeFileSync(join(src, "README.md"), "see https://example.org/\n");
    mkdirSync(join(src, ".githooks"));
    writeFileSync(join(src, ".githooks", "post-checkout"), "#!/bin/sh\necho ran > hook-ran\n");
    git(src, "add", ".");
    git(src, "commit", "-q", "-m", "init");
    const reposDir = join(work, "remote");
    mkdirSync(join(reposDir, "owner"), { recursive: true });
    git(work, "clone", "-q", "--bare", src, join(reposDir, "owner", "name.git"));
    return `${pathToFileURL(reposDir).href}/`;
  }

  it("clones through the base argument and runs no hook", async () => {
    const base = makeBare();
    const dest = join(work, "clone");
    await cloneRepo("owner/name", dest, { base });
    expect(readFileSync(join(dest, "README.md"), "utf8")).toContain("example.org");
    expect(existsSync(join(dest, "hook-ran"))).toBe(false);
    const hooks = join(dest, ".git", "hooks");
    const active = existsSync(hooks) ? readdirSync(hooks).filter((f) => !f.endsWith(".sample")) : [];
    expect(active).toEqual([]);
  }, 60_000);

  it("removes a clone that is over the size limit", async () => {
    const base = makeBare();
    const dest = join(work, "clone");
    const err = await cloneRepo("owner/name", dest, { base, maxBytes: 1 }).catch((e: unknown) => e);
    expect((err as CloneError).kind).toBe("size");
    expect(existsSync(dest)).toBe(false);
  }, 60_000);

  it("fails cleanly for a repository that does not exist", async () => {
    const base = makeBare();
    const dest = join(work, "clone");
    const err = await cloneRepo("owner/missing", dest, { base }).catch((e: unknown) => e);
    expect((err as CloneError).kind).toBe("exit");
    expect(existsSync(dest)).toBe(false);
  }, 60_000);
});
