/**
 * Thin wrapper over Octokit for the calls the Action makes. Requests go only
 * to GITHUB_API_URL. A 401 or 403 becomes PermissionError naming the
 * permission the call needs, so callers can explain what to grant.
 */

import { Octokit } from "@octokit/rest";
import type { ActionContext } from "../runner/context.js";

export type Permission =
  | "pull-requests: read"
  | "pull-requests: write"
  | "contents: read"
  | "contents: write";

export class PermissionError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403,
    readonly permission: string,
  ) {
    super(message);
    this.name = "PermissionError";
  }
}

export interface IssueComment {
  id: number;
  body: string;
  author: string;
}

export interface TreeEntry {
  path: string;
  mode: "100644" | "100755";
  sha: string;
}

export interface GitHubApi {
  /** GET /user login; on 401/403 'github-actions[bot]'. */
  identity(): Promise<string>;
  listIssueComments(issue: number): AsyncIterable<IssueComment>;
  createIssueComment(issue: number, body: string): Promise<void>;
  updateIssueComment(id: number, body: string): Promise<void>;
  getDefaultBranch(): Promise<string>;
  getBranchSha(branch: string): Promise<string | null>;
  commitsAhead(base: string, head: string): Promise<Array<{ sha: string; message: string }>>;
  createBlob(content: Buffer): Promise<string>;
  createTree(baseTree: string, entries: TreeEntry[]): Promise<string>;
  createCommit(message: string, tree: string, parents: string[]): Promise<string>;
  /** Creates the branch, or force-updates it when `exists`. */
  setBranch(branch: string, sha: string, exists: boolean): Promise<void>;
  findOpenPull(head: string, base: string): Promise<{ number: number; url: string } | null>;
  createPull(head: string, base: string, title: string, body: string): Promise<string>;
  /** `title` undefined leaves the title as it is. */
  updatePull(n: number, title: string | undefined, body: string): Promise<void>;
}

export const FALLBACK_IDENTITY = "github-actions[bot]";

/** GitHub caps compare pagination; this bounds the loop on a hostile or huge branch. */
const MAX_COMPARE_PAGES = 10;
const PER_PAGE = 100;

function statusOf(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
    return err.status;
  }
  return undefined;
}

const silent = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

export function createApi(ctx: ActionContext, opts: { fetch?: typeof fetch } = {}): GitHubApi {
  const octokit = new Octokit({
    auth: ctx.token,
    baseUrl: ctx.apiUrl,
    userAgent: "link-necromancer-action",
    // Octokit logs to the console by default; stdout carries workflow commands.
    log: silent,
    request: opts.fetch ? { fetch: opts.fetch } : {},
  });
  const { owner, repo } = ctx.repository;

  async function call<T>(what: string, permission: Permission, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const status = statusOf(err);
      if (status === 401 || status === 403) {
        throw new PermissionError(
          `GitHub API returned ${status} for ${what}; the token needs ${permission} on ${owner}/${repo}`,
          status,
          permission,
        );
      }
      throw err;
    }
  }

  let identity: Promise<string> | undefined;

  return {
    identity() {
      identity ??= octokit.rest.users.getAuthenticated().then(
        (r) => r.data.login,
        (err: unknown) => {
          const status = statusOf(err);
          if (status === 401 || status === 403) return FALLBACK_IDENTITY;
          throw err;
        },
      );
      return identity;
    },

    async *listIssueComments(issue) {
      const pages = octokit.paginate.iterator(octokit.rest.issues.listComments, {
        owner,
        repo,
        issue_number: issue,
        per_page: PER_PAGE,
      });
      const it = pages[Symbol.asyncIterator]();
      for (;;) {
        const next = await call("listing pull request comments", "pull-requests: read", () => it.next());
        if (next.done) return;
        for (const c of next.value.data) yield { id: c.id, body: c.body ?? "", author: c.user?.login ?? "" };
      }
    },

    async createIssueComment(issue, body) {
      await call("creating the summary comment", "pull-requests: write", () =>
        octokit.rest.issues.createComment({ owner, repo, issue_number: issue, body }),
      );
    },

    async updateIssueComment(id, body) {
      await call("updating the summary comment", "pull-requests: write", () =>
        octokit.rest.issues.updateComment({ owner, repo, comment_id: id, body }),
      );
    },

    async getDefaultBranch() {
      const r = await call("reading the repository", "contents: read", () => octokit.rest.repos.get({ owner, repo }));
      return r.data.default_branch;
    },

    async getBranchSha(branch) {
      try {
        const r = await call("reading a branch", "contents: read", () =>
          octokit.rest.git.getRef({ owner, repo, ref: `heads/${branch}` }),
        );
        return r.data.object.sha;
      } catch (err) {
        if (statusOf(err) === 404) return null;
        throw err;
      }
    },

    async commitsAhead(base, head) {
      const out: Array<{ sha: string; message: string }> = [];
      for (let page = 1; page <= MAX_COMPARE_PAGES; page++) {
        const r = await call("comparing branches", "contents: read", () =>
          octokit.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${base}...${head}`, per_page: PER_PAGE, page }),
        );
        for (const c of r.data.commits) out.push({ sha: c.sha, message: c.commit.message });
        if (r.data.commits.length < PER_PAGE) break;
      }
      return out;
    },

    async createBlob(content) {
      const r = await call("creating a blob", "contents: write", () =>
        octokit.rest.git.createBlob({ owner, repo, content: content.toString("base64"), encoding: "base64" }),
      );
      return r.data.sha;
    },

    async createTree(baseTree, entries) {
      const r = await call("creating a tree", "contents: write", () =>
        octokit.rest.git.createTree({
          owner,
          repo,
          base_tree: baseTree,
          tree: entries.map((e) => ({ path: e.path, mode: e.mode, type: "blob" as const, sha: e.sha })),
        }),
      );
      return r.data.sha;
    },

    async createCommit(message, tree, parents) {
      const r = await call("creating a commit", "contents: write", () =>
        octokit.rest.git.createCommit({ owner, repo, message, tree, parents }),
      );
      return r.data.sha;
    },

    async setBranch(branch, sha, exists) {
      await call("writing the branch", "contents: write", async () => {
        if (exists) await octokit.rest.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha, force: true });
        else await octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha });
      });
    },

    async findOpenPull(head, base) {
      const r = await call("listing pull requests", "pull-requests: read", () =>
        octokit.rest.pulls.list({ owner, repo, state: "open", head: `${owner}:${head}`, base, per_page: 1 }),
      );
      const pr = r.data[0];
      return pr ? { number: pr.number, url: pr.html_url } : null;
    },

    async createPull(head, base, title, body) {
      const r = await call("creating the pull request", "pull-requests: write", () =>
        octokit.rest.pulls.create({ owner, repo, head, base, title, body }),
      );
      return r.data.html_url;
    },

    async updatePull(n, title, body) {
      await call("updating the pull request", "pull-requests: write", () =>
        octokit.rest.pulls.update({ owner, repo, pull_number: n, body, ...(title !== undefined ? { title } : {}) }),
      );
    },
  };
}
