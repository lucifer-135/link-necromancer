import { describe, expect, it } from "vitest";
import { ActionInputError, readContext } from "../../src/runner/context.js";

const SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const WORKSPACE = process.platform === "win32" ? "D:\\a\\repo\\repo" : "/home/runner/work/repo/repo";

function prPayload(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    pull_request: {
      number: 42,
      title: "$(touch pwned) title",
      head: { ref: "$(touch pwned)", sha: SHA, repo: { full_name: "octo/repo" } },
      base: { ref: "main", sha: BASE_SHA, repo: { full_name: "octo/repo" } },
      ...over,
    },
  });
}

function env(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    INPUT_MODE: "pr",
    INPUT_TOKEN: "ghs_secret",
    INPUT_CONFIG: "necromancer.config.json",
    "INPUT_SARIF-FILE": "necromancer.sarif",
    GITHUB_WORKSPACE: WORKSPACE,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: "/event.json",
    GITHUB_REPOSITORY: "octo/repo",
    GITHUB_REF: "refs/pull/42/merge",
    GITHUB_SHA: SHA,
    GITHUB_API_URL: "https://api.github.com",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_RUN_ID: "123456",
    ...over,
  };
}

function reader(payload: string) {
  const reads: string[] = [];
  const read = (p: string): string => {
    reads.push(p);
    return payload;
  };
  return Object.assign(read, { reads });
}

function inputError(e: Record<string, string | undefined>, payload = prPayload()): ActionInputError {
  try {
    readContext(e, reader(payload));
  } catch (err) {
    if (err instanceof ActionInputError) return err;
    throw err;
  }
  throw new Error("expected ActionInputError");
}

describe("readContext", () => {
  it("reads a pull_request run", () => {
    const read = reader(prPayload());
    const ctx = readContext(env(), read);
    expect(ctx).toEqual({
      mode: "pr",
      token: "ghs_secret",
      configPath: "necromancer.config.json",
      sarifFile: "necromancer.sarif",
      workspace: WORKSPACE,
      eventName: "pull_request",
      repository: { owner: "octo", repo: "repo" },
      ref: "refs/pull/42/merge",
      sha: SHA,
      apiUrl: "https://api.github.com",
      runUrl: "https://github.com/octo/repo/actions/runs/123456",
      lockCheck: false,
      pullRequest: { number: 42, baseSha: BASE_SHA, isFork: false },
    });
    expect(read.reads).toEqual(["/event.json"]);
  });

  it("applies input defaults when optional inputs are missing or blank", () => {
    const ctx = readContext(
      env({ INPUT_CONFIG: undefined, "INPUT_SARIF-FILE": "  ", "INPUT_FAIL-ON": "", GITHUB_API_URL: undefined }),
      reader(prPayload()),
    );
    expect(ctx.configPath).toBe("necromancer.config.json");
    expect(ctx.sarifFile).toBe("necromancer.sarif");
    expect(ctx.failOn).toBeUndefined();
    expect(ctx.apiUrl).toBe("https://api.github.com");
  });

  it("reads INPUT_FAIL-ON and trims inputs", () => {
    const ctx = readContext(env({ "INPUT_FAIL-ON": " ghost ", INPUT_MODE: " pr " }), reader(prPayload()));
    expect(ctx.failOn).toBe("ghost");
    expect(ctx.mode).toBe("pr");
  });

  it("normalises relative paths to POSIX form", () => {
    const ctx = readContext(
      env({ INPUT_CONFIG: "./config\\necro.json", "INPUT_SARIF-FILE": "out//a/../report.sarif" }),
      reader(prPayload()),
    );
    expect(ctx.configPath).toBe("config/necro.json");
    expect(ctx.sarifFile).toBe("out/report.sarif");
  });

  it.each(["", "push", "PR", "Patrol"])("rejects mode %j", (mode) => {
    expect(inputError(env({ INPUT_MODE: mode })).message).toMatch(/mode/);
  });

  it.each(["wanderer", "alive", "all"])("rejects fail-on %j", (failOn) => {
    expect(inputError(env({ "INPUT_FAIL-ON": failOn })).message).toMatch(/fail-on/);
  });

  it.each(["../x", "/etc/x", "a/../../x", "C:\\x", "c:x", "\\\\server\\share\\x", "..", ".", "a\0b"])(
    "rejects config and sarif-file %j",
    (p) => {
      expect(inputError(env({ INPUT_CONFIG: p })).message).toMatch(/config/);
      expect(inputError(env({ "INPUT_SARIF-FILE": p })).message).toMatch(/sarif-file/);
    },
  );

  it("requires a token", () => {
    expect(inputError(env({ INPUT_TOKEN: "" })).message).toMatch(/token/);
  });

  it("requires an absolute GITHUB_WORKSPACE", () => {
    inputError(env({ GITHUB_WORKSPACE: undefined }));
    inputError(env({ GITHUB_WORKSPACE: "relative/dir" }));
  });

  it.each(["A".repeat(40), "a".repeat(39), "g".repeat(40), "a".repeat(41), `${SHA}\n`, "a".repeat(63)])(
    "rejects GITHUB_SHA %j",
    (sha) => {
      expect(inputError(env({ GITHUB_SHA: sha })).message).toMatch(/GITHUB_SHA/);
    },
  );

  it("accepts a 64-character SHA-256 commit id", () => {
    const sha = "c".repeat(64);
    expect(readContext(env({ GITHUB_SHA: sha }), reader(prPayload())).sha).toBe(sha);
  });

  it.each(["octo", "octo/repo/x", "octo/re po", "$(x)/repo", "", "octo/"])("rejects GITHUB_REPOSITORY %j", (repo) => {
    expect(inputError(env({ GITHUB_REPOSITORY: repo })).message).toMatch(/GITHUB_REPOSITORY/);
  });

  it.each([0, -1, 1.5, "42", null, 2 ** 53])("rejects pull request number %j", (number) => {
    expect(inputError(env(), prPayload({ number })).message).toMatch(/number/);
  });

  it("rejects a bad base SHA in the payload", () => {
    const payload = prPayload({ base: { sha: "$(touch pwned)", repo: { full_name: "octo/repo" } } });
    expect(inputError(env(), payload).message).toMatch(/base\.sha/);
  });

  it("rejects an unreadable or invalid event payload", () => {
    inputError(env(), "{not json");
    inputError(env(), JSON.stringify({}));
    inputError(env(), "[]");
    expect(() =>
      readContext(env(), () => {
        throw new Error("ENOENT");
      }),
    ).toThrow(ActionInputError);
    inputError(env({ GITHUB_EVENT_PATH: undefined }));
  });

  it("detects a fork by repository name", () => {
    const payload = prPayload({
      head: { ref: "x", sha: SHA, repo: { full_name: "someone/repo" } },
    });
    expect(readContext(env(), reader(payload)).pullRequest?.isFork).toBe(true);
  });

  it("treats a deleted head repository as a fork", () => {
    const payload = prPayload({ head: { ref: "x", sha: SHA, repo: null } });
    expect(readContext(env(), reader(payload)).pullRequest?.isFork).toBe(true);
  });

  it("rejects pr mode on a push event", () => {
    expect(inputError(env({ GITHUB_EVENT_NAME: "push" })).message).toMatch(/pull_request/);
  });

  it("rejects pr mode on pull_request_target", () => {
    inputError(env({ GITHUB_EVENT_NAME: "pull_request_target" }));
  });

  it("reads a patrol run without the event payload", () => {
    const read = reader("{}");
    const ctx = readContext(
      env({ INPUT_MODE: "patrol", GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main" }),
      read,
    );
    expect(ctx.mode).toBe("patrol");
    expect(ctx.pullRequest).toBeUndefined();
    expect(read.reads).toEqual([]);
    expect(readContext(env({ INPUT_MODE: "patrol", GITHUB_EVENT_NAME: "workflow_dispatch" }), read).eventName).toBe(
      "workflow_dispatch",
    );
  });

  it("rejects patrol mode on a pull_request event", () => {
    expect(inputError(env({ INPUT_MODE: "patrol" })).message).toMatch(/schedule/);
  });

  it("never reads branch names or titles from the payload into the context", () => {
    const ctx = readContext(env(), reader(prPayload()));
    const text = JSON.stringify(ctx);
    expect(text).not.toContain("pwned");
    expect(text).not.toContain("title");
  });

  it("rejects a non-http API URL and strips a trailing slash", () => {
    inputError(env({ GITHUB_API_URL: "file:///etc/passwd" }));
    inputError(env({ GITHUB_API_URL: "not a url" }));
    expect(readContext(env({ GITHUB_API_URL: "https://ghe.example/api/v3/" }), reader(prPayload())).apiUrl).toBe(
      "https://ghe.example/api/v3",
    );
  });

  it("falls back to the repository's Actions page when the run id is missing or invalid", () => {
    expect(readContext(env({ GITHUB_RUN_ID: undefined }), reader(prPayload())).runUrl).toBe(
      "https://github.com/octo/repo/actions",
    );
    expect(readContext(env({ GITHUB_RUN_ID: "1;x" }), reader(prPayload())).runUrl).toBe(
      "https://github.com/octo/repo/actions",
    );
  });

  it("never puts the token in an error message", () => {
    const err = inputError(env({ INPUT_TOKEN: "ghs_secret", INPUT_MODE: "ghs_secret" }));
    expect(err.message).not.toContain("ghs_secret");
  });

  it("reads the lock-check input as true or false and rejects anything else", () => {
    expect(readContext(env({ "INPUT_LOCK-CHECK": "true" }), reader(prPayload())).lockCheck).toBe(true);
    expect(readContext(env({ "INPUT_LOCK-CHECK": "false" }), reader(prPayload())).lockCheck).toBe(false);
    expect(readContext(env({ "INPUT_LOCK-CHECK": "" }), reader(prPayload())).lockCheck).toBe(false);
    expect(inputError(env({ "INPUT_LOCK-CHECK": "yes" })).message).toMatch(/lock-check/);
  });
});
