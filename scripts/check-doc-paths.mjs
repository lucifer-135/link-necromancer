#!/usr/bin/env node
// Exits 1 when README.md or docs/AI_USAGE.md names a repository path that git
// does not track, or an Evidence commit that does not exist. Prints each as
// `file:line: path`. Offline: it only reads files and asks the local git.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DOCUMENTS = ["README.md", "docs/AI_USAGE.md"];

const EXTENSIONS = new Set([
  ".md", ".mdx", ".json", ".jsonc", ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs",
  ".yml", ".yaml", ".toml", ".lock", ".txt", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp",
  ".html", ".css", ".sh", ".ps1",
]);

const VERDICTS = new Set(["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"]);

function trackedEntries(cwd) {
  const out = execFileSync("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd, encoding: "utf8" });
  const files = new Set();
  const dirs = new Set();
  for (const file of out.split("\0")) {
    if (file === "") continue;
    files.add(file);
    let dir = path.posix.dirname(file);
    while (dir !== "." && !dirs.has(dir)) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  return { files, dirs };
}

function commitExists(cwd, sha) {
  const result = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd, stdio: "ignore" });
  return result.status === 0;
}

/**
 * Turns a candidate into a repository path, or null when it is not one.
 * `relativeTo` is the folder the candidate is relative to ("" for the root).
 */
export function toRepoPath(candidate, relativeTo) {
  let text = candidate.trim();
  if (text === "" || /[\s<>*${}]/.test(text)) return null;
  if (text.startsWith("#")) return null;
  text = text.replace(/#.*$/, "");
  text = text.replace(/:\d+(?:-\d+)?(?::\d+)?$/, "");
  // A scheme (https:, mailto:) or a protocol-relative URL.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("//")) return null;
  // Web routes (`/api/plan`) and package names (`@scope/name`) are not repository paths.
  if (text.startsWith("/") || text.startsWith("@")) return null;
  // `ghost/http-404`: a verdict and reason code.
  const first = text.split("/")[0];
  if (VERDICTS.has(first) && /^[a-z]+\/[a-z0-9-]+$/.test(text)) return null;
  const looksLikePath = text.includes("/") || EXTENSIONS.has(path.posix.extname(text).toLowerCase());
  if (!looksLikePath) return null;
  const joined = path.posix.normalize(path.posix.join(relativeTo, text));
  return joined.replace(/\/+$/, "");
}

function inlineCodeSpans(line) {
  const spans = [];
  const pattern = /(`+)(.+?)\1(?!`)/g;
  for (const match of line.matchAll(pattern)) spans.push(match[2].trim());
  return spans;
}

function linkTargets(line) {
  const targets = [];
  const withoutCode = line.replace(/(`+)(.+?)\1(?!`)/g, "");
  for (const match of withoutCode.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'(][^)]*)?\)/g)) {
    targets.push(match[1]);
  }
  const definition = /^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/.exec(withoutCode);
  if (definition) targets.push(definition[1]);
  return targets;
}

function tableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return null;
  return trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

/** Problems in one document: `{ line, text }` for each missing path or commit. */
export function checkDocument(text, docPath, tracked, hasCommit) {
  const problems = [];
  const docDir = path.posix.dirname(docPath) === "." ? "" : path.posix.dirname(docPath);
  const lines = text.split(/\r?\n/);
  let fence = null;
  let evidenceColumn = -1;
  let inTable = false;

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null;
      return;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      return;
    }

    const seen = new Set();
    const report = (shown) => {
      if (seen.has(shown)) return;
      seen.add(shown);
      problems.push({ line: lineNo, text: shown });
    };
    const checkPath = (candidate, relativeTo) => {
      const repoPath = toRepoPath(candidate, relativeTo);
      if (repoPath === null) return;
      if (repoPath === "" || repoPath === ".") return;
      if (repoPath.startsWith("../") || repoPath === "..") {
        report(candidate);
        return;
      }
      if (!tracked.files.has(repoPath) && !tracked.dirs.has(repoPath)) report(candidate);
    };

    for (const span of inlineCodeSpans(line)) checkPath(span, "");
    for (const target of linkTargets(line)) checkPath(target, docDir);

    const cells = tableCells(line);
    if (cells === null) {
      inTable = false;
      evidenceColumn = -1;
      return;
    }
    if (!inTable) {
      inTable = true;
      evidenceColumn = cells.findIndex((cell) => cell.toLowerCase() === "evidence");
      return;
    }
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) return;
    if (evidenceColumn < 0 || evidenceColumn >= cells.length) return;
    const cell = cells[evidenceColumn].replace(/https?:\/\/\S+/g, "");
    for (const match of cell.matchAll(/(?<![0-9A-Za-z])[0-9a-f]{7,40}(?![0-9A-Za-z])/g)) {
      const sha = match[0];
      // Ordinary words like "defaced" are hex too; a short SHA has a digit.
      if (!/[0-9]/.test(sha)) continue;
      if (!hasCommit(sha)) report(sha);
    }
  });
  return problems;
}

function main() {
  const cwd = process.cwd();
  const documents = process.argv.length > 2 ? process.argv.slice(2) : DOCUMENTS;
  const tracked = trackedEntries(cwd);
  const commits = new Map();
  const hasCommit = (sha) => {
    if (!commits.has(sha)) commits.set(sha, commitExists(cwd, sha));
    return commits.get(sha);
  };

  let failures = 0;
  let checked = 0;
  for (const doc of documents) {
    const file = path.join(cwd, doc);
    if (!fs.existsSync(file)) continue;
    checked += 1;
    const docPath = doc.split(path.sep).join("/");
    for (const problem of checkDocument(fs.readFileSync(file, "utf8"), docPath, tracked, hasCommit)) {
      console.log(`${docPath}:${problem.line}: ${problem.text}`);
      failures += 1;
    }
  }
  if (failures > 0) {
    console.log(`${failures} named path(s) or commit(s) not found.`);
    process.exitCode = 1;
    return;
  }
  console.log(`Doc paths OK (${checked} document(s) checked).`);
}

main();
