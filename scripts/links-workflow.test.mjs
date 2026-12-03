import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = path.join(root, ".github", "workflows", "links.yml");
const CI = path.join(root, ".github", "workflows", "ci.yml");
const ACTION = path.join(root, "packages", "action", "action.yml");

const text = fs.existsSync(WORKFLOW) ? fs.readFileSync(WORKFLOW, "utf8") : "";
const lines = text.split(/\r?\n/);

const indentOf = (line) => line.length - line.trimStart().length;

/**
 * The lines of the block under the first `key:` line found at `indent`
 * after line `from`, as [start, end) line indices.
 */
function block(key, indent, from = 0) {
  const start = lines.findIndex((l, i) => i >= from && indentOf(l) === indent && l.trim().startsWith(`${key}:`));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === "" || indentOf(lines[end]) > indent)) end++;
  return [start, end];
}

function blockText(range) {
  return range ? lines.slice(range[0], range[1]).join("\n") : "";
}

/** Names declared under a top-level `inputs:` or `outputs:` map in action.yml. */
function actionKeys(section) {
  const src = fs.readFileSync(ACTION, "utf8").split(/\r?\n/);
  const start = src.findIndex((l) => l === `${section}:`);
  const out = [];
  for (let i = start + 1; i < src.length && (src[i] === "" || src[i].startsWith(" ")); i++) {
    const m = /^ {2}([A-Za-z0-9_-]+):/.exec(src[i]);
    if (m) out.push(m[1]);
  }
  return out;
}

describe(".github/workflows/links.yml", () => {
  it("exists", () => {
    expect(text.length).toBeGreaterThan(0);
  });

  it("never uses pull_request_target", () => {
    expect(text).not.toContain("pull_request_target");
  });

  it("puts no ${{ expression inside any run: step", () => {
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)(- )?run:/.exec(lines[i]);
      if (!m) continue;
      const indent = m[1].length + (m[2] ? 2 : 0);
      let end = i + 1;
      while (end < lines.length && (lines[end].trim() === "" || indentOf(lines[end]) > indent)) end++;
      expect(lines.slice(i, end).join("\n"), `run: at line ${i + 1}`).not.toContain("${{");
    }
  });

  it("triggers on pull_request and workflow_dispatch only, with no schedule", () => {
    const on = blockText(block("on", 0));
    expect(on).toMatch(/^\s{2}pull_request:/m);
    expect(on).toMatch(/^\s{2}workflow_dispatch:/m);
    expect(on).not.toMatch(/^\s*schedule:/m);
    expect(text).not.toMatch(/^\s*-?\s*cron:/m);
    expect(text).not.toContain("github.event_name == 'schedule'");
  });

  it("grants nothing at the workflow level", () => {
    expect(blockText(block("permissions", 0)).trim()).toBe("permissions: {}");
  });

  it("runs the pr job on pull requests with the fewest permissions, full history, lock-check and SARIF upload", () => {
    const jobs = block("jobs", 0);
    const pr = blockText(block("pr", 2, jobs[0]));
    expect(pr).toContain("if: github.event_name == 'pull_request'");
    const perms = pr.slice(pr.indexOf("permissions:")).split("\n").slice(1, 4).map((l) => l.trim());
    expect(perms.sort()).toEqual(["contents: read", "pull-requests: write", "security-events: write"]);
    expect(pr).toContain("fetch-depth: 0");
    expect(pr).toContain("uses: ./packages/action");
    expect(pr).toMatch(/mode: pr\b/);
    expect(pr).toMatch(/lock-check: "?true"?/);
    expect(pr).toMatch(/uses: github\/codeql-action\/upload-sarif@/);
    expect(pr).toContain("steps.necro.outputs.sarif-file");
    expect(pr).toMatch(/id: necro\b/);
  });

  it("runs the patrol job on manual dispatch only with contents and pull-requests write only", () => {
    const jobs = block("jobs", 0);
    const patrol = blockText(block("patrol", 2, jobs[0]));
    expect(patrol).toContain("if: github.event_name == 'workflow_dispatch'\n");
    const perms = patrol.slice(patrol.indexOf("permissions:")).split("\n").slice(1, 3).map((l) => l.trim());
    expect(perms.sort()).toEqual(["contents: write", "pull-requests: write"]);
    expect(patrol).not.toContain("security-events");
    expect(patrol).toContain("uses: ./packages/action");
    expect(patrol).toMatch(/mode: patrol\b/);
  });

  it("passes only inputs that packages/action/action.yml declares and reads only its outputs", () => {
    const inputs = actionKeys("inputs");
    const outputs = actionKeys("outputs");
    expect(inputs).toContain("mode");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim().endsWith("uses: ./packages/action")) continue;
      const w = block("with", indentOf(lines[i]) + (lines[i].trim().startsWith("- ") ? 2 : 0), i);
      for (const l of lines.slice(w[0] + 1, w[1])) {
        const m = /^\s+([A-Za-z0-9_-]+):/.exec(l);
        if (m) expect(inputs, `input ${m[1]}`).toContain(m[1]);
      }
    }
    for (const m of text.matchAll(/steps\.necro\.outputs\.([A-Za-z0-9_-]+)/g)) {
      expect(outputs, `output ${m[1]}`).toContain(m[1]);
    }
  });

  it("pins third-party actions the same way ci.yml does", () => {
    const ci = fs.readFileSync(CI, "utf8");
    const ref = (src) => [...src.matchAll(/uses: ([\w.-]+\/[\w./-]+)@(\S+)/g)].map((m) => ({ name: m[1], ref: m[2] }));
    const ciPinsSha = ref(ci).every((u) => /^[0-9a-f]{40}$/.test(u.ref));
    const ours = ref(text);
    expect(ours.length).toBeGreaterThan(0);
    for (const u of ours) {
      if (ciPinsSha) expect(u.ref, u.name).toMatch(/^[0-9a-f]{40}$/);
      else expect(u.ref, u.name).toMatch(/^v\d+$/);
    }
    for (const u of ref(ci)) {
      const same = ours.find((o) => o.name === u.name);
      if (same) expect(same.ref, u.name).toBe(u.ref);
    }
  });
});
