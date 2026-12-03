/** In-memory GitHubApi for unit tests of comment upsert and the modes. */

import { PermissionError, type GitHubApi, type IssueComment, type TreeEntry } from "../../src/github/api.js";

export interface FakeApiOptions {
  identity?: string;
  comments?: IssueComment[];
  defaultBranch?: string;
  /** Existing branches by name → sha. */
  branches?: Record<string, string>;
  /** Commits ahead of the default branch, per head branch. */
  ahead?: Record<string, Array<{ sha: string; message: string }>>;
  openPulls?: Array<{ number: number; url: string; head: string; base: string; title: string; body: string }>;
  /** Method names that throw PermissionError(403). */
  deny?: ReadonlyArray<keyof GitHubApi>;
}

export interface FakeApi extends GitHubApi {
  calls: Array<{ method: keyof GitHubApi; args: unknown[] }>;
  comments: IssueComment[];
  pulls: NonNullable<FakeApiOptions["openPulls"]>;
  branches: Record<string, string>;
  writes(): Array<keyof GitHubApi>;
}

const WRITE_METHODS: ReadonlyArray<keyof GitHubApi> = [
  "createIssueComment",
  "updateIssueComment",
  "createBlob",
  "createTree",
  "createCommit",
  "setBranch",
  "createPull",
  "updatePull",
];

export function fakeApi(o: FakeApiOptions = {}): FakeApi {
  const calls: FakeApi["calls"] = [];
  const comments = [...(o.comments ?? [])];
  const pulls = [...(o.openPulls ?? [])];
  const branches = { ...(o.branches ?? {}) };
  let nextId = 1000;
  let nextSha = 1;
  const sha = (): string => (nextSha++).toString(16).padStart(40, "0");

  const record = (method: keyof GitHubApi, args: unknown[]): void => {
    calls.push({ method, args });
    if (o.deny?.includes(method)) {
      const permission = method.includes("Pull") || method.includes("Comment") ? "pull-requests: write" : "contents: write";
      throw new PermissionError(`denied ${method}`, 403, permission);
    }
  };

  return {
    calls,
    comments,
    pulls,
    branches,
    writes: () => calls.map((c) => c.method).filter((m) => WRITE_METHODS.includes(m)),
    async identity() {
      record("identity", []);
      return o.identity ?? "necro-bot";
    },
    async *listIssueComments(issue) {
      record("listIssueComments", [issue]);
      for (const c of [...comments]) yield c;
    },
    async createIssueComment(issue, body) {
      record("createIssueComment", [issue, body]);
      comments.push({ id: nextId++, body, author: o.identity ?? "necro-bot" });
    },
    async updateIssueComment(id, body) {
      record("updateIssueComment", [id, body]);
      const c = comments.find((x) => x.id === id);
      if (c) c.body = body;
    },
    async getDefaultBranch() {
      record("getDefaultBranch", []);
      return o.defaultBranch ?? "main";
    },
    async getBranchSha(branch) {
      record("getBranchSha", [branch]);
      return branches[branch] ?? null;
    },
    async commitsAhead(base, head) {
      record("commitsAhead", [base, head]);
      return o.ahead?.[head] ?? [];
    },
    async createBlob(content) {
      record("createBlob", [content]);
      return sha();
    },
    async createTree(baseTree, entries: TreeEntry[]) {
      record("createTree", [baseTree, entries]);
      return sha();
    },
    async createCommit(message, tree, parents) {
      record("createCommit", [message, tree, parents]);
      return sha();
    },
    async setBranch(branch, s, exists) {
      record("setBranch", [branch, s, exists]);
      branches[branch] = s;
    },
    async findOpenPull(head, base) {
      record("findOpenPull", [head, base]);
      const p = pulls.find((x) => x.head === head && x.base === base);
      return p ? { number: p.number, url: p.url } : null;
    },
    async createPull(head, base, title, body) {
      record("createPull", [head, base, title, body]);
      const n = pulls.length + 1;
      const url = `https://github.com/octo/repo/pull/${n}`;
      pulls.push({ number: n, url, head, base, title, body });
      return url;
    },
    async updatePull(n, title, body) {
      record("updatePull", [n, title, body]);
      const p = pulls.find((x) => x.number === n);
      if (p) Object.assign(p, { title, body });
    },
  };
}
