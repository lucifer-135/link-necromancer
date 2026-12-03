/**
 * Reads the Action's inputs, the runner environment and the event payload
 * into a validated ActionContext.
 *
 * Only fields that are checked here enter the context. Branch names, titles
 * and other free-text payload strings are never read, so they cannot reach a
 * git argument or a log line by accident.
 */

import { isAbsolute, posix } from "node:path";
import type { NecroConfig } from "@link-necromancer/core/pure";

/** `failOn` values the Action accepts; `wanderer`, `alive` and `unknown` never fail a run. */
export type FailOn = Exclude<NonNullable<NecroConfig["failOn"]>, "wanderer" | "alive" | "unknown">;

export interface ActionContext {
  mode: "pr" | "patrol";
  token: string;
  /** POSIX, relative, inside the workspace. */
  configPath: string;
  /** POSIX, relative, inside the workspace. */
  sarifFile: string;
  failOn?: FailOn;
  /** GITHUB_WORKSPACE (absolute). */
  workspace: string;
  eventName: string;
  repository: { owner: string; repo: string };
  ref: string;
  sha: string;
  apiUrl: string;
  runUrl: string;
  pullRequest?: { number: number; baseSha: string; isFork: boolean };
  /** Input `lock-check`: run the links.lock check on the head (unbreakable-links R5.3). */
  lockCheck?: boolean;
}

export class ActionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionInputError";
  }
}

export const COMMIT_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MODES = ["pr", "patrol"] as const;
const FAIL_ON: readonly FailOn[] = ["vampire", "ghost", "zombie", "none"];
const PATROL_EVENTS = ["schedule", "workflow_dispatch"];

type Env = Readonly<Record<string, string | undefined>>;

function input(env: Env, name: string): string {
  return (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}

/**
 * Turns a workspace-relative input into a normalised POSIX path. Absolute
 * paths, drive letters, UNC paths, NUL and any path that leaves the
 * workspace are rejected. Symlinks are checked when the file is read.
 */
function workspacePath(raw: string, fallback: string, name: string): string {
  const value = raw === "" ? fallback : raw;
  const bad = new ActionInputError(`Input ${name} must be a relative path inside GITHUB_WORKSPACE`);
  if (value.includes("\0")) throw bad;
  const slashed = value.replaceAll("\\", "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) throw bad;
  const normal = posix.normalize(slashed).replace(/^(\.\/)+/, "");
  if (normal === "." || normal === ".." || normal.startsWith("../") || normal === "") throw bad;
  return normal;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  const found = allowed.find((a) => a === value);
  if (found === undefined) throw new ActionInputError(`Input ${name} must be one of: ${allowed.join(", ")}`);
  return found;
}

function httpUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ActionInputError(`${name} is not a valid URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ActionInputError(`${name} must be an http(s) URL`);
  }
  return url.href.replace(/\/+$/, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readPullRequest(
  env: Env,
  readFile: (p: string) => string,
  repository: string,
): NonNullable<ActionContext["pullRequest"]> {
  const path = env.GITHUB_EVENT_PATH;
  if (path === undefined || path === "") throw new ActionInputError("GITHUB_EVENT_PATH is not set");
  let payload: unknown;
  try {
    payload = JSON.parse(readFile(path));
  } catch {
    throw new ActionInputError("The event payload at GITHUB_EVENT_PATH could not be read as JSON");
  }
  const pr = isRecord(payload) ? payload.pull_request : undefined;
  if (!isRecord(pr)) throw new ActionInputError("The event payload has no pull_request object");

  const number = pr.number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
    throw new ActionInputError("pull_request.number in the event payload must be a positive integer");
  }
  const base = isRecord(pr.base) ? pr.base : {};
  const baseSha = base.sha;
  if (typeof baseSha !== "string" || !COMMIT_SHA.test(baseSha)) {
    throw new ActionInputError("pull_request.base.sha in the event payload must be 40 or 64 lowercase hex characters");
  }
  const baseRepo = isRecord(base.repo) && typeof base.repo.full_name === "string" ? base.repo.full_name : repository;
  const head = isRecord(pr.head) ? pr.head : {};
  // A deleted head repository arrives as null; treat it as a fork (read-only token).
  const headRepo = isRecord(head.repo) && typeof head.repo.full_name === "string" ? head.repo.full_name : null;
  return { number, baseSha, isFork: headRepo === null || headRepo !== baseRepo };
}

export function readContext(env: Env, readFile: (p: string) => string): ActionContext {
  const mode = oneOf(input(env, "mode"), MODES, "mode");

  const token = input(env, "token");
  if (token === "") throw new ActionInputError("Input token is empty");

  const configPath = workspacePath(input(env, "config"), "necromancer.config.json", "config");
  const sarifFile = workspacePath(input(env, "sarif-file"), "necromancer.sarif", "sarif-file");
  const failOnRaw = input(env, "fail-on");
  const failOn = failOnRaw === "" ? undefined : oneOf(failOnRaw, FAIL_ON, "fail-on");
  const lockCheckRaw = input(env, "lock-check");
  const lockCheck = lockCheckRaw === "" ? false : oneOf(lockCheckRaw, ["true", "false"], "lock-check") === "true";

  const workspace = env.GITHUB_WORKSPACE ?? "";
  if (workspace === "" || !isAbsolute(workspace)) {
    throw new ActionInputError("GITHUB_WORKSPACE must be set to an absolute path");
  }

  const eventName = env.GITHUB_EVENT_NAME ?? "";
  if (mode === "pr" && eventName !== "pull_request") {
    throw new ActionInputError("mode pr runs only on the pull_request event");
  }
  if (mode === "patrol" && !PATROL_EVENTS.includes(eventName)) {
    throw new ActionInputError("mode patrol runs only on the schedule or workflow_dispatch events");
  }

  const fullName = env.GITHUB_REPOSITORY ?? "";
  if (!REPOSITORY.test(fullName)) throw new ActionInputError("GITHUB_REPOSITORY must look like owner/repo");
  const [owner, repo] = fullName.split("/") as [string, string];

  const sha = env.GITHUB_SHA ?? "";
  if (!COMMIT_SHA.test(sha)) throw new ActionInputError("GITHUB_SHA must be 40 or 64 lowercase hex characters");

  const apiUrl = httpUrl(env.GITHUB_API_URL || "https://api.github.com", "GITHUB_API_URL");
  const serverUrl = httpUrl(env.GITHUB_SERVER_URL || "https://github.com", "GITHUB_SERVER_URL");
  const runId = env.GITHUB_RUN_ID ?? "";
  const runUrl = /^\d+$/.test(runId)
    ? `${serverUrl}/${owner}/${repo}/actions/runs/${runId}`
    : `${serverUrl}/${owner}/${repo}/actions`;

  const ctx: ActionContext = {
    mode,
    token,
    configPath,
    sarifFile,
    workspace,
    eventName,
    repository: { owner, repo },
    ref: env.GITHUB_REF ?? "",
    sha,
    apiUrl,
    runUrl,
    lockCheck,
  };
  if (failOn !== undefined) ctx.failOn = failOn;
  if (mode === "pr") ctx.pullRequest = readPullRequest(env, readFile, fullName);
  return ctx;
}
