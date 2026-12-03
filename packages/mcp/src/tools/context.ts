/**
 * Dependencies shared by the tool handlers. Production values come from
 * `createToolContext`; tests replace the ports, the roots and, where they
 * need to observe calls, the core functions.
 */
import { checkUrls, resurrect, scan, type Ports } from "@link-necromancer/core";
import { createGit, createNodePorts, type Git } from "@link-necromancer/core/node";
import { Busy, createSharedRuntime, type SharedRuntime } from "../runtime.js";

/** The core calls the tools make; replaceable in tests. */
export interface CoreApi {
  checkUrls: typeof checkUrls;
  resurrect: typeof resurrect;
  scan: typeof scan;
}

export const CORE_API: CoreApi = Object.freeze({ checkUrls, resurrect, scan });

export interface RootsProvider {
  get(signal?: AbortSignal): Promise<string[]>;
}

export interface ToolContext {
  core: CoreApi;
  /** Ports for check_link, resurrect_link and seance (no blame). */
  ports: Ports;
  /** Ports for scan_path, with Git blame when the root is in a work tree. */
  scanPorts(git: Git | null): Ports;
  createGit(root: string): Git;
  shared: SharedRuntime;
  roots: RootsProvider;
  busy: Busy;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Production context: core's Node ports with the token from the environment (empty means absent). */
export function createToolContext(roots: RootsProvider, env: Env = process.env): ToolContext {
  const shared = createSharedRuntime();
  const raw = env.GITHUB_TOKEN;
  const githubToken = raw !== undefined && raw !== "" ? raw : undefined;
  const base = { scheduler: shared.scheduler, ...(githubToken !== undefined ? { githubToken } : {}) };
  return {
    core: CORE_API,
    ports: createNodePorts(base),
    scanPorts: (git) => createNodePorts({ ...base, git }),
    createGit: (root) => createGit(root),
    shared,
    roots,
    busy: new Busy(),
  };
}
