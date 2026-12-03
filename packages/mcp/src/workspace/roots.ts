/**
 * Workspace root selection for `scan_path` (requirements R6.1, R6.7).
 *
 * 1. NECRO_WORKSPACE_ROOT, when set, must be an absolute path to an existing
 *    directory.
 * 2. Otherwise the client's `file://` roots from `roots/list`, canonicalized,
 *    keeping directories only. The list is cached until the client sends
 *    `notifications/roots/list_changed`.
 * 3. Otherwise WORKSPACE_ROOT_UNKNOWN. There is no `process.cwd()` fallback:
 *    the launch directory of a power-managed server is not documented.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { ToolError } from "../errors.js";

export const ROOT_ENV = "NECRO_WORKSPACE_ROOT";

/** The part of the SDK `Server` this module uses. */
export interface RootsSource {
  getClientCapabilities(): { roots?: unknown } | undefined;
  listRoots(
    params?: undefined,
    options?: { signal?: AbortSignal },
  ): Promise<{ roots: Array<{ uri: string }> }>;
}

type Env = Readonly<Record<string, string | undefined>>;

function unknownRoot(message: string): ToolError {
  return new ToolError("WORKSPACE_ROOT_UNKNOWN", message);
}

/** Canonical directory path, or null when `p` is not an existing directory. */
async function canonicalDirectory(p: string): Promise<string | null> {
  try {
    const real = await fs.promises.realpath(p);
    return (await fs.promises.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

async function rootFromEnv(value: string): Promise<string> {
  const bad = unknownRoot(`${ROOT_ENV} must be an absolute path to an existing directory`);
  if (value.includes("\0") || !path.isAbsolute(value)) throw bad;
  const dir = await canonicalDirectory(value);
  if (dir === null) throw bad;
  return dir;
}

/** Local path for a `file://` URI without a remote host, or null. */
function localPath(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "file:" || (url.hostname !== "" && url.hostname !== "localhost"))
    return null;
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

/** Computes the workspace roots without caching. */
export async function getWorkspaceRoots(
  source: RootsSource,
  env: Env = process.env,
  signal?: AbortSignal,
): Promise<string[]> {
  const fromEnv = env[ROOT_ENV];
  if (fromEnv !== undefined && fromEnv !== "") return [await rootFromEnv(fromEnv)];

  if (source.getClientCapabilities()?.roots === undefined) {
    throw unknownRoot(`the client does not share workspace roots; set ${ROOT_ENV}`);
  }
  let listed: Array<{ uri: string }>;
  try {
    listed = (await source.listRoots(undefined, signal ? { signal } : undefined)).roots;
  } catch (err) {
    if (signal?.aborted) throw err;
    throw unknownRoot(`could not list the client's workspace roots; set ${ROOT_ENV}`);
  }
  const roots: string[] = [];
  for (const { uri } of listed) {
    const p = typeof uri === "string" ? localPath(uri) : null;
    const dir = p === null ? null : await canonicalDirectory(p);
    if (dir !== null && !roots.includes(dir)) roots.push(dir);
  }
  if (roots.length === 0)
    throw unknownRoot(`the client shared no usable file:// workspace root; set ${ROOT_ENV}`);
  return roots;
}

/** Workspace roots cached until `invalidate()`. Failures are not cached. */
export class WorkspaceRoots {
  private value: string[] | null = null;
  private generation = 0;

  constructor(
    private readonly source: RootsSource,
    private readonly env: Env = process.env,
  ) {}

  invalidate(): void {
    this.value = null;
    this.generation++;
  }

  async get(signal?: AbortSignal): Promise<string[]> {
    if (this.value !== null) return [...this.value];
    const generation = this.generation;
    const roots = await getWorkspaceRoots(this.source, this.env, signal);
    // A list that was in flight when the roots changed is used once but not kept.
    if (generation === this.generation) this.value = roots;
    return [...roots];
  }
}

/** Workspace roots for `server`, refreshed on `notifications/roots/list_changed`. */
export function createWorkspaceRoots(server: Server, env: Env = process.env): WorkspaceRoots {
  const roots = new WorkspaceRoots(server, env);
  server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
    roots.invalidate();
  });
  return roots;
}
