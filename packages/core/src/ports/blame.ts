/**
 * BlameProvider port interface.
 */

export interface BlameProvider {
  /**
   * Returns the date the given line in the given file was first introduced,
   * or null when blame data is unavailable (file untracked, line out of range, etc.).
   * CLI supplies a git-blame porcelain parser; web supplies a GitHubClient wrapper.
   */
  getLinkedAt(file: string, line: number): Promise<Date | null>;
}
