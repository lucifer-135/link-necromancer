/**
 * @link-necromancer/core/node: Node-only helpers shared by the CLI, the
 * GitHub Action and the MCP server (cli-and-action design item C10).
 */

export { RepoError, type RepoErrorCode } from "./errors.js";
export {
  COMMIT_SHA,
  GIT_MAX_BUFFER,
  GIT_MAX_PROCESSES,
  GIT_PREFIX,
  GIT_TIMEOUT_MS,
  createGit,
  findGitOnPath,
  isSafeRef,
  isWorkTree,
  resolveCommit,
  workTreeStatus,
  type CreateGitOptions,
  type FindGitOptions,
  type ExecFileCallback,
  type ExecFileLike,
  type Git,
  type GitResult,
  type GitRunOptions,
  type WorkTreeStatus,
} from "./git.js";
export { GLOB_LIMITS, compileGlob, matchesAny, type GlobMatcher } from "./glob.js";
export { compileWildcard, matchesWildcard, type WildcardMatcher } from "../wildcard.js";
export { changedLines, parseUnifiedDiff, toLineFilter, type ChangedLinesOptions } from "./diff.js";
export { BLAME_CONCURRENCY, createGitBlameProvider, nullBlameProvider, parseBlamePorcelain } from "./blame.js";
export {
  BASELINE_PATH,
  applyBaseline,
  baselineFrom,
  fingerprint,
  parseBaseline,
  serializeBaseline,
} from "./baseline.js";
export {
  CONFIG_FILE_NAME,
  DEFAULT_EXCLUDE,
  DEFAULT_INCLUDE,
  MAX_CONFIG_BYTES,
  parseConfigText,
  type SurfaceConfig,
} from "./config-file.js";
export {
  BINARY_SNIFF_BYTES,
  MAX_FILE_BYTES,
  MAX_PATH_INPUT,
  WALK_SKIPPED_DIRS,
  checkPathInput,
  isInside,
  readContained,
  resolveInside,
  resolveTarget,
  selectFiles,
  type ContainedRead,
  type ReadContainedOptions,
  type ResolvedTarget,
  type Selection,
  type SelectFilesOptions,
  type SkipReason,
} from "./files.js";
export { createNodePorts, type NodePortsOptions } from "./ports.js";
