/**
 * Lexical detector for shell commands that run or install code from a URL
 * (unbreakable-links R7). It never executes, evaluates or expands anything.
 *
 * The input is untrusted and can be large, so the work is done by a small
 * hand-written tokenizer: one pass to join line continuations, one pass to
 * tokenize, one pass to build a bounded-depth command tree, and one walk over
 * that tree. Every pass is linear in the input length. Regexes are used only
 * on single words that are already capped in length.
 *
 * When in doubt the detector reports nothing: a missed match is better than
 * a false one.
 */

import { isOwnerName } from "./github-owner.js";
import type { CodeRunContext, CodeRunMatch, ExecutionKind } from "./types.js";

/** Longest word considered as a URL or package spec. */
const MAX_URL = 2048;
/** Deepest nesting of `$(`, `<(` and `(` that is analysed. */
const MAX_DEPTH = 32;

const SHELL_INFO_STRINGS: ReadonlySet<string> = new Set([
  "",
  "sh",
  "bash",
  "shell",
  "zsh",
  "console",
  "terminal",
  "powershell",
  "pwsh",
  "ps1",
  "bat",
  "cmd",
]);

/** True when a fenced code block with this info string holds shell commands. */
export function isShellInfoString(info: string): boolean {
  const trimmed = info.trim();
  const space = trimmed.search(/\s/);
  const lang = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
  return SHELL_INFO_STRINGS.has(lang);
}

const DOWNLOADERS: ReadonlySet<string> = new Set([
  "curl",
  "wget",
  "iwr",
  "irm",
  "invoke-webrequest",
  "invoke-restmethod",
]);
const SHELLS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
]);
const EVALUATORS: ReadonlySet<string> = new Set(["iex", "invoke-expression"]);
const JS_PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"]);
const JS_INSTALL: ReadonlySet<string> = new Set(["install", "i", "add"]);
const PIP: ReadonlySet<string> = new Set(["pip", "pip3", "pipx"]);
const SUDO_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set(["-u", "-g", "-C", "-h", "-p"]);
const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace"]);

// ── Pass 1: join line continuations ──────────────────────────────────────────

interface Joined {
  /** Text with continuation characters and their line breaks removed. */
  s: string;
  /** `pos[j]` is the index in the original text of `s[j]`. */
  pos: Int32Array;
}

function isContinuationChar(c: number): boolean {
  return c === 92 /* \ */ || c === 96 /* ` */ || c === 94 /* ^ */;
}

/**
 * Remove `\`, `` ` `` or `^` immediately followed by LF or CRLF. A run of an
 * even number of the same character is an escaped character, not a
 * continuation.
 */
function joinContinuations(text: string): Joined {
  const pos = new Int32Array(text.length);
  const pieces: string[] = [];
  let j = 0;
  let segStart = 0;
  let runChar = -1;
  let runLen = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (isContinuationChar(c)) {
      runLen = c === runChar ? runLen + 1 : 1;
      runChar = c;
      const next = text.charCodeAt(i + 1);
      const eol = next === 10 ? 1 : next === 13 && text.charCodeAt(i + 2) === 10 ? 2 : 0;
      if (eol > 0 && runLen % 2 === 1) {
        pieces.push(text.slice(segStart, i));
        segStart = i + 1 + eol;
        i += eol;
        runChar = -1;
        runLen = 0;
        continue;
      }
    } else {
      runChar = -1;
      runLen = 0;
    }
    pos[j++] = i;
  }
  pieces.push(text.slice(segStart));
  return { s: pieces.join(""), pos: pos.subarray(0, j) };
}

// ── Pass 2: tokenize ─────────────────────────────────────────────────────────

interface Word {
  t: "w";
  value: string;
  /** Range of the value in the joined text; meaningful only when `clean`. */
  start: number;
  end: number;
  /** One plain or fully quoted segment, not glued to a substitution. */
  clean: boolean;
}

type GroupKind = "$(" | "<(" | "(";
type Op = { t: "op"; op: "|" | "sep" | ")" } | { t: "open"; kind: GroupKind };
type Token = Word | Op;

const PIPE: Op = { t: "op", op: "|" };
const SEP: Op = { t: "op", op: "sep" };
const CLOSE: Op = { t: "op", op: ")" };
const OPEN_CMD: Op = { t: "open", kind: "$(" };
const OPEN_PROC: Op = { t: "open", kind: "<(" };
const OPEN_PAREN: Op = { t: "open", kind: "(" };

function isBlank(c: number): boolean {
  return c === 32 || c === 9 || c === 13 || c === 11 || c === 12;
}

/** Characters that end an unquoted word. */
function endsWord(s: string, i: number): boolean {
  const c = s.charCodeAt(i);
  if (isBlank(c) || c === 10) return true;
  if (c === 59 /* ; */ || c === 38 /* & */ || c === 124 /* | */) return true;
  if (c === 40 /* ( */ || c === 41 /* ) */) return true;
  if ((c === 36 /* $ */ || c === 60) /* < */ && s.charCodeAt(i + 1) === 40) return true;
  return false;
}

/** Skip a shell prompt (`$ `, `% `, `> `, `>> `, `PS …> `) at `i`. */
function skipPrompt(s: string, i: number): number {
  const c = s.charCodeAt(i);
  const next = s.charCodeAt(i + 1);
  if ((c === 36 || c === 37) && next === 32) return i + 2;
  if (c === 62) {
    if (next === 32) return i + 2;
    if (next === 62 && s.charCodeAt(i + 2) === 32) return i + 3;
    return i;
  }
  if (c === 80 /* P */ && next === 83 /* S */) {
    const after = s.charCodeAt(i + 2);
    if (after !== 32 && after !== 62) return i;
    const limit = Math.min(s.length, i + 258);
    for (let k = i + 2; k < limit; k++) {
      const ck = s.charCodeAt(k);
      if (ck === 10) return i;
      if (ck === 62) {
        const f = s.charCodeAt(k + 1);
        return f === 32 || f === 9 ? k + 2 : i;
      }
    }
  }
  return i;
}

function tokenize(s: string, inline: boolean): Token[] {
  const tokens: Token[] = [];
  /** For each open group: whether it was opened by `"$(` and closes with `)"`. */
  const quoteStack: boolean[] = [];
  const n = s.length;
  let i = 0;
  let atLineStart = true;
  /** Index just after a `)`; a word starting there is glued to it. */
  let closeEnd = -1;

  while (i < n) {
    if (atLineStart) {
      while (i < n && isBlank(s.charCodeAt(i))) i++;
      i = skipPrompt(s, i);
      atLineStart = false;
      continue;
    }
    const c = s.charCodeAt(i);
    if (isBlank(c) || (inline && c === 10)) {
      i++;
      continue;
    }
    if (c === 10) {
      tokens.push(SEP);
      atLineStart = true;
      i++;
      continue;
    }
    if (c === 35 /* # */) {
      const nl = s.indexOf("\n", i);
      i = nl === -1 ? n : nl;
      continue;
    }
    if (c === 59) {
      tokens.push(SEP);
      i++;
      continue;
    }
    if (c === 38) {
      tokens.push(SEP);
      i += s.charCodeAt(i + 1) === 38 ? 2 : 1;
      continue;
    }
    if (c === 124) {
      if (s.charCodeAt(i + 1) === 124) {
        tokens.push(SEP);
        i += 2;
      } else {
        tokens.push(PIPE);
        i++;
      }
      continue;
    }
    if (c === 40) {
      tokens.push(OPEN_PAREN);
      quoteStack.push(false);
      i++;
      continue;
    }
    if (c === 41) {
      tokens.push(CLOSE);
      i++;
      if (quoteStack.length > 0 && quoteStack.pop() === true && s.charCodeAt(i) === 34) i++;
      closeEnd = i;
      continue;
    }
    if (c === 60 && s.charCodeAt(i + 1) === 40) {
      tokens.push(OPEN_PROC);
      quoteStack.push(false);
      i += 2;
      continue;
    }
    if (c === 36 && s.charCodeAt(i + 1) === 40) {
      tokens.push(OPEN_CMD);
      quoteStack.push(false);
      i += 2;
      continue;
    }
    if (c === 34 && s.charCodeAt(i + 1) === 36 && s.charCodeAt(i + 2) === 40) {
      tokens.push(OPEN_CMD);
      quoteStack.push(true);
      i += 3;
      continue;
    }
    const word = readWord(s, i);
    if (i === closeEnd) word.clean = false;
    tokens.push(word);
    i = word.next;
  }
  return tokens;
}

function readWord(s: string, from: number): Word & { next: number } {
  const n = s.length;
  let value = "";
  let segments = 0;
  let clean = true;
  let start = from;
  let end = from;
  let i = from;
  while (i < n && !endsWord(s, i)) {
    const c = s.charCodeAt(i);
    if (c === 39 /* ' */) {
      let close = s.indexOf("'", i + 1);
      if (close === -1) {
        close = n;
        clean = false;
      }
      start = i + 1;
      end = close;
      value += s.slice(start, end);
      i = close + 1;
    } else if (c === 34 /* " */) {
      let k = i + 1;
      while (k < n) {
        const ck = s.charCodeAt(k);
        if (ck === 34) break;
        if (ck === 92) {
          clean = false;
          k += 2;
          continue;
        }
        k++;
      }
      if (k >= n) {
        k = n;
        clean = false;
      }
      start = i + 1;
      end = k;
      value += s.slice(start, end);
      i = k + 1;
    } else {
      let k = i;
      while (k < n && !endsWord(s, k)) {
        const ck = s.charCodeAt(k);
        if (ck === 39 || ck === 34) break;
        k++;
      }
      start = i;
      end = k;
      value += s.slice(start, end);
      i = k;
    }
    segments++;
  }
  if (i > n) i = n;
  // Never return an empty word without progress.
  if (i === from) i = from + 1;
  // Glued to a following `(`, `$(` or `<(`, so the value is built at run time.
  const stop = s.charCodeAt(i);
  if (stop === 40 || ((stop === 36 || stop === 60) && s.charCodeAt(i + 1) === 40)) clean = false;
  return {
    t: "w",
    value,
    start,
    end,
    clean: clean && segments === 1,
    next: i,
  };
}

// ── Pass 3: command tree ─────────────────────────────────────────────────────

type Item = Word | Group;
/** A command is a pipeline: a list of stages, each a list of items. */
type Command = Item[][];

interface Group {
  t: "g";
  kind: GroupKind | "root";
  commands: Command[];
}

function buildTree(tokens: Token[]): Group {
  const root: Group = { t: "g", kind: "root", commands: [] };
  interface Frame {
    group: Group;
    cmd: Command | null;
  }
  const stack: Frame[] = [{ group: root, cmd: null }];
  let suppressed = 0;

  const top = (): Frame => stack[stack.length - 1] as Frame;
  const stage = (): Item[] => {
    const f = top();
    if (f.cmd === null) {
      f.cmd = [[]];
      f.group.commands.push(f.cmd);
    }
    return f.cmd[f.cmd.length - 1] as Item[];
  };

  for (const tok of tokens) {
    if (tok.t === "w") {
      stage().push(tok);
    } else if (tok.t === "open") {
      if (stack.length > MAX_DEPTH) {
        suppressed++;
        continue;
      }
      const group: Group = { t: "g", kind: tok.kind, commands: [] };
      stage().push(group);
      stack.push({ group, cmd: null });
    } else if (tok.op === ")") {
      if (suppressed > 0) suppressed--;
      else if (stack.length > 1) stack.pop();
    } else if (tok.op === "|") {
      const f = top();
      if (f.cmd === null) {
        // A pipe with nothing before it: start a pipeline whose first stage is empty.
        f.cmd = [[]];
        f.group.commands.push(f.cmd);
      }
      f.cmd.push([]);
    } else {
      top().cmd = null;
    }
  }
  return root;
}

// ── Pass 4: match patterns ───────────────────────────────────────────────────

interface Found {
  word: Word;
  /** Offset of the raw text inside `word.value`. */
  offset: number;
  length: number;
  url: string;
  execution: ExecutionKind;
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function isWord(item: Item | undefined): item is Word {
  return item !== undefined && item.t === "w";
}

function commandName(value: string): string {
  let name = value.toLowerCase();
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  if (slash !== -1) name = name.slice(slash + 1);
  if (name.endsWith(".exe")) name = name.slice(0, -4);
  return name;
}

/** The command name of a stage and the items after it. */
function commandOf(items: Item[]): { name: string; args: Item[] } | undefined {
  let idx = 0;
  for (;;) {
    const item = items[idx];
    if (!isWord(item) || item.value.length > 256 || !ENV_ASSIGNMENT.test(item.value)) break;
    idx++;
  }
  const first = items[idx];
  if (isWord(first) && first.value.toLowerCase() === "sudo") {
    idx++;
    for (;;) {
      const item = items[idx];
      if (!isWord(item) || !item.value.startsWith("-")) break;
      idx += SUDO_OPTIONS_WITH_VALUE.has(item.value) ? 2 : 1;
    }
  }
  const head = items[idx];
  if (!isWord(head) || head.value === "") return undefined;
  return { name: commandName(head.value), args: items.slice(idx + 1) };
}

/** Allowed URL characters: printable ASCII without quoting, expansion or shell syntax. */
function isUrlChar(c: number): boolean {
  if (c <= 32 || c >= 127) return false;
  // " $ ' < > \ ^ ` { | }
  return !(
    c === 34 ||
    c === 36 ||
    c === 39 ||
    c === 60 ||
    c === 62 ||
    c === 92 ||
    c === 94 ||
    c === 96 ||
    c === 123 ||
    c === 124 ||
    c === 125
  );
}

/** True when `v` is a plain http(s) URL with a host. */
function isHttpUrl(v: string): boolean {
  if (v.length > MAX_URL) return false;
  const lower = v.slice(0, 8).toLowerCase();
  const rest = lower.startsWith("https://") ? 8 : lower.startsWith("http://") ? 7 : -1;
  if (rest === -1 || rest >= v.length) return false;
  const h = v.charCodeAt(rest);
  const hostStart =
    (h >= 48 && h <= 57) || (h >= 65 && h <= 90) || (h >= 97 && h <= 122) || h === 91;
  if (!hostStart) return false;
  for (let i = rest; i < v.length; i++) if (!isUrlChar(v.charCodeAt(i))) return false;
  return true;
}

function stripFragment(u: string): string {
  const hash = u.indexOf("#");
  return hash === -1 ? u : u.slice(0, hash);
}

/** Remove a pip VCS revision (`…/repo.git@v1`) from the path of an http(s) URL. */
function stripPipRevision(u: string): string {
  const authorityStart = u.indexOf("//") + 2;
  const pathStart = u.indexOf("/", authorityStart);
  if (pathStart === -1) return u;
  const at = u.indexOf("@", pathStart);
  return at === -1 ? u : u.slice(0, at);
}

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;

function githubRepoUrl(owner: string | undefined, repo: string | undefined): string | undefined {
  if (owner === undefined || repo === undefined) return undefined;
  if (!isOwnerName(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") return undefined;
  return `https://github.com/${owner}/${repo}`;
}

/** `github:owner/repo[#ref]` → repository URL. */
function githubSpecUrl(v: string): string | undefined {
  if (v.length > MAX_URL || !v.toLowerCase().startsWith("github:")) return undefined;
  const parts = stripFragment(v.slice(7)).split("/");
  if (parts.length !== 2) return undefined;
  return githubRepoUrl(parts[0], parts[1]);
}

const GO_PATH_RE = /^[A-Za-z0-9_.~/-]+$/;
const GO_VERSION_RE = /^[A-Za-z0-9_.+~/-]+$/;

/** `github.com/owner/repo[/…][@version]` → repository URL. */
function goModuleUrl(v: string): string | undefined {
  if (v.length > MAX_URL || !v.toLowerCase().startsWith("github.com/")) return undefined;
  const rest = v.slice(11);
  const at = rest.indexOf("@");
  const path = at === -1 ? rest : rest.slice(0, at);
  if (at !== -1 && !GO_VERSION_RE.test(rest.slice(at + 1))) return undefined;
  if (!GO_PATH_RE.test(path)) return undefined;
  const parts = path.split("/");
  if (parts.some((p) => p === "")) return undefined;
  return githubRepoUrl(parts[0], parts[1]);
}

function cleanWords(items: Item[]): Word[] {
  const out: Word[] = [];
  for (const item of items) if (isWord(item) && item.clean) out.push(item);
  return out;
}

function urlArgs(args: Item[], execution: ExecutionKind, out: Found[]): void {
  for (const w of cleanWords(args)) {
    if (isHttpUrl(w.value)) {
      out.push({ word: w, offset: 0, length: w.value.length, url: w.value, execution });
    }
  }
}

/** Index of the first argument word that is not an option, starting at `from`. */
function firstOperand(args: Item[], from: number): number {
  for (let i = from; i < args.length; i++) {
    const a = args[i];
    if (!isWord(a)) return -1;
    if (!a.value.startsWith("-")) return i;
  }
  return -1;
}

function wordAt(args: Item[], i: number): string | undefined {
  const a = args[i];
  return isWord(a) ? a.value.toLowerCase() : undefined;
}

/** Downloads in the top-level commands of a substitution group. */
function downloadsIn(group: Group, out: Found[]): void {
  for (const cmd of group.commands) {
    for (const st of cmd) {
      const c = commandOf(st);
      if (c !== undefined && DOWNLOADERS.has(c.name)) urlArgs(c.args, "pipe-to-shell", out);
    }
  }
}

/** True for `-c` and bundled short options ending in `c`, such as `-ec`. */
function isDashC(v: string): boolean {
  if (v.length < 2 || v.length > 10 || v.charCodeAt(0) !== 45 || v.charCodeAt(1) === 45) return false;
  if (!v.endsWith("c")) return false;
  for (let i = 1; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 65 && c <= 90))) return false;
  }
  return true;
}

function matchSubstitution(name: string, args: Item[], out: Found[]): void {
  if (SHELLS.has(name)) {
    let sawC = false;
    for (const a of args) {
      if (isWord(a)) {
        if (isDashC(a.value)) sawC = true;
      } else if (a.kind === "<(" || (a.kind === "$(" && sawC)) {
        downloadsIn(a, out);
      }
    }
  } else if (EVALUATORS.has(name)) {
    for (const a of args) {
      if (!isWord(a) && (a.kind === "(" || a.kind === "$(")) downloadsIn(a, out);
    }
  }
}

function matchGit(args: Item[], out: Found[]): void {
  let i = 0;
  for (;;) {
    const a = args[i];
    if (!isWord(a) || !a.value.startsWith("-")) break;
    i += GIT_OPTIONS_WITH_VALUE.has(a.value) ? 2 : 1;
  }
  const sub = wordAt(args, i);
  if (sub === "clone") {
    urlArgs(args.slice(i + 1), "git-clone", out);
  } else if (sub === "submodule") {
    const op = firstOperand(args, i + 1);
    if (op !== -1 && wordAt(args, op) === "add") urlArgs(args.slice(op + 1), "git-clone", out);
  }
}

function matchJsInstall(args: Item[], out: Found[]): void {
  let sub = firstOperand(args, 0);
  if (sub !== -1 && wordAt(args, sub) === "global") sub = firstOperand(args, sub + 1);
  if (sub === -1 || !JS_INSTALL.has(wordAt(args, sub) ?? "")) return;
  for (const w of cleanWords(args.slice(sub + 1))) {
    const v = w.value;
    const execution = "package-install";
    if (isHttpUrl(v)) {
      out.push({ word: w, offset: 0, length: v.length, url: stripFragment(v), execution });
    } else if (v.toLowerCase().startsWith("git+") && isHttpUrl(v.slice(4))) {
      out.push({ word: w, offset: 0, length: v.length, url: stripFragment(v.slice(4)), execution });
    } else {
      const url = githubSpecUrl(v);
      if (url !== undefined) out.push({ word: w, offset: 0, length: v.length, url, execution });
    }
  }
}

function matchPipInstall(args: Item[], out: Found[]): void {
  const sub = firstOperand(args, 0);
  if (sub === -1 || wordAt(args, sub) !== "install") return;
  for (const w of cleanWords(args.slice(sub + 1))) {
    const v = w.value;
    const execution = "package-install";
    if (isHttpUrl(v)) {
      out.push({ word: w, offset: 0, length: v.length, url: stripFragment(v), execution });
    } else if (v.toLowerCase().startsWith("git+") && isHttpUrl(v.slice(4))) {
      const url = stripPipRevision(stripFragment(v.slice(4)));
      out.push({ word: w, offset: 0, length: v.length, url, execution });
    }
  }
}

function matchCargo(args: Item[], out: Found[]): void {
  const sub = firstOperand(args, 0);
  if (sub === -1 || wordAt(args, sub) !== "install") return;
  for (let i = sub + 1; i < args.length; i++) {
    const a = args[i];
    if (!isWord(a) || !a.clean) continue;
    if (a.value === "--git") {
      const next = args[i + 1];
      if (isWord(next) && next.clean && isHttpUrl(next.value)) {
        out.push({ word: next, offset: 0, length: next.value.length, url: next.value, execution: "package-install" });
      }
    } else if (a.value.startsWith("--git=")) {
      const v = a.value.slice(6);
      if (isHttpUrl(v)) out.push({ word: a, offset: 6, length: v.length, url: v, execution: "package-install" });
    }
  }
}

function matchGo(args: Item[], out: Found[]): void {
  const sub = firstOperand(args, 0);
  const name = wordAt(args, sub);
  if (sub === -1 || (name !== "install" && name !== "get")) return;
  for (const w of cleanWords(args.slice(sub + 1))) {
    const url = goModuleUrl(w.value);
    if (url !== undefined) {
      out.push({ word: w, offset: 0, length: w.value.length, url, execution: "package-install" });
    }
  }
}

const SH_FAMILY: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

/** Option letters that make an interpreter run code given on the command line. */
function codeOptionLetters(name: string): string {
  if (SH_FAMILY.has(name)) return "c";
  if (name === "python" || name === "python3") return "cm";
  if (name === "node") return "ep";
  return "eE"; // perl, ruby
}

const LONG_CODE_OPTIONS: ReadonlySet<string> = new Set(["--command", "--eval", "--print"]);

/**
 * True when a piped-into stage runs its program from stdin: a shell or
 * interpreter with no inline-code option and no script file operand, or an
 * evaluator (`iex`) with no arguments. Anything unclear counts as false.
 */
function runsStdin(name: string, args: Item[]): boolean {
  if (EVALUATORS.has(name)) return args.length === 0;
  if (!SHELLS.has(name)) return false;
  const code = codeOptionLetters(name);
  for (const a of args) {
    if (!isWord(a)) return false;
    const v = a.value;
    if (v === "-") continue;
    if (v === "--") return true;
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      if (LONG_CODE_OPTIONS.has(eq === -1 ? v : v.slice(0, eq))) return false;
      continue;
    }
    if (v.startsWith("-")) {
      for (let i = 1; i < v.length; i++) if (code.includes(v.charAt(i))) return false;
      // `sh -s args`: the script still comes from stdin, the rest are its arguments.
      if (SH_FAMILY.has(name) && v.includes("s")) return true;
      continue;
    }
    // A script file operand: stdin is data for that script.
    return false;
  }
  return true;
}

function matchStage(name: string, args: Item[], out: Found[]): void {
  matchSubstitution(name, args, out);
  if (name === "git") matchGit(args, out);
  else if (JS_PACKAGE_MANAGERS.has(name)) matchJsInstall(args, out);
  else if (PIP.has(name)) matchPipInstall(args, out);
  else if (name === "uv") {
    if (wordAt(args, firstOperand(args, 0)) === "pip") matchPipInstall(args.slice(firstOperand(args, 0) + 1), out);
  } else if (name === "cargo") matchCargo(args, out);
  else if (name === "go") matchGo(args, out);
}

function matchCommand(cmd: Command, out: Found[]): void {
  const parsed = cmd.map((st) => commandOf(st));
  let lastShell = -1;
  parsed.forEach((c, i) => {
    if (c !== undefined && runsStdin(c.name, c.args)) lastShell = i;
  });
  parsed.forEach((c, i) => {
    if (c === undefined) return;
    if (i < lastShell && DOWNLOADERS.has(c.name)) urlArgs(c.args, "pipe-to-shell", out);
    matchStage(c.name, c.args, out);
  });
}

function walk(group: Group, out: Found[]): void {
  for (const cmd of group.commands) {
    matchCommand(cmd, out);
    for (const st of cmd) for (const item of st) if (!isWord(item)) walk(item, out);
  }
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Find URLs that a shell command downloads and runs, clones or installs.
 *
 * `shell-block` is the body of a fenced code block: newlines end commands and
 * each line may start with a prompt. `inline-code` is an inline code span:
 * newlines are soft line breaks and count as spaces.
 */
export function findCodeRuns(text: string, context: CodeRunContext): CodeRunMatch[] {
  const { s, pos } = joinContinuations(text);
  const tree = buildTree(tokenize(s, context === "inline-code"));
  const found: Found[] = [];
  walk(tree, found);

  const seen = new Set<string>();
  const matches: CodeRunMatch[] = [];
  for (const f of found) {
    const jStart = f.word.start + f.offset;
    const jLast = jStart + f.length - 1;
    if (f.length <= 0 || jLast >= pos.length) continue;
    const start = pos[jStart] ?? -1;
    const last = pos[jLast] ?? -1;
    // A continuation inside the URL makes it non-contiguous in the original.
    if (start < 0 || last - start !== f.length - 1) continue;
    const end = last + 1;
    const key = `${start}:${end}:${f.execution}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ url: f.url, rawUrl: text.slice(start, end), start, end, execution: f.execution });
  }
  matches.sort((a, b) => a.start - b.start || (a.execution < b.execution ? -1 : a.execution > b.execution ? 1 : 0));
  return matches;
}
