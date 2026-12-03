/**
 * GitHubClient port interface.
 */

export interface BlameRange {
  startLine: number;
  endLine: number;
  commit: {
    authoredDate: Date;
  };
}

export interface TreeEntry {
  path: string;
  type: "blob" | "tree";
  url: string;
}

/**
 * Whether a GitHub user or organisation name is taken:
 * `exists` (200), `missing` (404), `unknown` (anything else, or a failed call).
 */
export type GitHubOwnerStatus = "exists" | "missing" | "unknown";

export interface GitHubClient {
  /** Returns blame ranges for a file using the GitHub GraphQL API. */
  graphqlBlame(
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<BlameRange[]>;

  /** Lists all entries in a repository tree at the given ref. */
  repoTree(owner: string, repo: string, ref: string): Promise<TreeEntry[]>;

  /**
   * Follows the GitHub REST redirect to resolve the current owner and repo name
   * after a rename or transfer.
   */
  resolveRename(
    owner: string,
    repo: string,
  ): Promise<{ owner: string; repo: string }>;

  /**
   * REST `GET /users/{owner}`: 200 → `exists`, 404 → `missing`, anything else
   * (403, 429, 5xx, network failure, a name GitHub cannot have) → `unknown`.
   * Never throws.
   */
  ownerStatus(owner: string): Promise<GitHubOwnerStatus>;
}
