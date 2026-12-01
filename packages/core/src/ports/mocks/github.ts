/**
 * Mock GitHubClient factory for use in tests.
 */

import type { GitHubClient, BlameRange, TreeEntry } from "../github.js";

export interface MockGitHubOptions {
  blameRanges?: BlameRange[];
  treeEntries?: TreeEntry[];
  resolvedOwner?: string;
  resolvedRepo?: string;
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
  };
}
