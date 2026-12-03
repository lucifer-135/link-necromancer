/**
 * Mock GitHubClient factory for use in tests.
 */

import type { GitHubClient, GitHubOwnerStatus, BlameRange, TreeEntry } from "../github.js";

export interface MockGitHubOptions {
  blameRanges?: BlameRange[];
  treeEntries?: TreeEntry[];
  resolvedOwner?: string;
  resolvedRepo?: string;
  /** ownerStatus answers by owner name; owners not listed are `exists`. */
  ownerStatuses?: Record<string, GitHubOwnerStatus>;
  /** When given, every owner passed to ownerStatus is appended here. */
  ownerCalls?: string[];
}

export function makeMockGitHubClient(opts: MockGitHubOptions): GitHubClient {
  return {
    async graphqlBlame(
      _owner: string,
      _repo: string,
      _path: string,
      _ref: string,
    ): Promise<BlameRange[]> {
      return opts.blameRanges ?? [];
    },

    async repoTree(
      _owner: string,
      _repo: string,
      _ref: string,
    ): Promise<TreeEntry[]> {
      return opts.treeEntries ?? [];
    },

    async resolveRename(
      owner: string,
      repo: string,
    ): Promise<{ owner: string; repo: string }> {
      return {
        owner: opts.resolvedOwner ?? owner,
        repo: opts.resolvedRepo ?? repo,
      };
    },

    async ownerStatus(owner: string): Promise<GitHubOwnerStatus> {
      opts.ownerCalls?.push(owner);
      const statuses = opts.ownerStatuses;
      if (statuses !== undefined && Object.prototype.hasOwnProperty.call(statuses, owner)) {
        return statuses[owner] ?? "exists";
      }
      return "exists";
    },
  };
}
