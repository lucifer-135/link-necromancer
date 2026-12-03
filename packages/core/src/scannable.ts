/**
 * The scannable-file rule shared by the CLI, the MCP server and the web app
 * (web-graveyard core change 6). Browser-safe: no Node built-ins.
 */

const SCANNABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".md",
  ".mdx",
  ".markdown",
  ".html",
  ".htm",
  ".txt",
  ".rst",
  ".adoc",
]);

/** GitHub Actions workflow files, whose `uses:` lines run code (unbreakable-links R7.1). */
const WORKFLOW = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;

/**
 * True when core extracts links from a file with this path: extension `.md`,
 * `.mdx`, `.markdown`, `.html`, `.htm`, `.txt`, `.rst` or `.adoc` (any
 * case), a file named `package.json`, or a workflow file under
 * `.github/workflows/`. Paths inside `node_modules/` are never scannable.
 * `\` is read as a path separator.
 */
export function isScannableFile(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  const segments = p.split("/");
  if (segments.includes("node_modules")) return false;
  const base = (segments[segments.length - 1] ?? "").toLowerCase();
  if (base === "") return false;
  if (base === "package.json") return true;
  if (WORKFLOW.test(p)) return true;
  const dot = base.lastIndexOf(".");
  return dot > 0 && SCANNABLE_EXTENSIONS.has(base.slice(dot));
}
