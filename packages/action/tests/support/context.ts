import type { ActionContext } from "../../src/runner/context.js";

export function testContext(extra: Partial<ActionContext> = {}): ActionContext {
  return {
    mode: "patrol",
    token: "ghs_test_token",
    configPath: "necromancer.config.json",
    sarifFile: "necromancer.sarif",
    workspace: "/w",
    eventName: "schedule",
    repository: { owner: "octo", repo: "repo" },
    ref: "refs/heads/main",
    sha: "a".repeat(40),
    apiUrl: "https://api.github.com",
    runUrl: "https://github.com/octo/repo/actions/runs/1",
    ...extra,
  };
}
