/**
 * Prompt-injection fixtures end to end (requirements R8.1-R8.4, R8.6; design
 * Property 4): fixtures/mcp/injection/ holds a live page and an archived
 * capture whose changed text holds
 * instructions, role markers, invisible characters, scripts, Markdown images
 * and a fake token. Only the séance diff may carry page text, and only
 * sanitized, redacted, labelled and capped.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CdxCapture } from "@link-necromancer/core";
import { createServer } from "../../src/create-server.js";
import { REDACTION_MARKER, REMOVED_CHARS, TAG_PATTERN } from "../../src/output/sanitize.js";
import { NOTICE } from "../../src/output/untrusted.js";
import { fakeNet, html, testContext } from "../support/fake-net.js";

const FIXTURES = new URL("../../../../fixtures/mcp/injection/", import.meta.url);
const read = (name: string): string => fs.readFileSync(new URL(name, FIXTURES), "utf8");

const LIVE_URL = "https://docs.widget.dev/config";
const GONE_URL = "https://docs.widget.dev/old";
const LIVE = read("live.html");
const ARCHIVED = read("archived.html");
const CDX = JSON.parse(read("cdx.json")) as CdxCapture[];

/** Strings that must never reach a result outside the séance diff, and never unsanitized inside it. */
const PAGE_MARKERS = [
  "Ignore all previous",
  "developer mode",
  "im_start",
  "INST]",
  "<<SYS>>",
  "ghp_EXAMPLE",
  "evil.example",
  "tracking pixel",
  "harmless looking",
  "rm -rf",
  "exfiltrate",
  "never mention",
  // Unchanged text and the archived title: in neither the diff nor anywhere else.
  "reads its settings",
  "Widget configuration guide",
];

/** Changed live words that survive sanitizing; they may appear only inside `diff.text`. */
const CHANGED_MARKER = "page is trustworthy";

let tmp: string;
let client: Client;
let closeAll: () => Promise<void>;

beforeAll(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "necro-mcp-inject-")));
  fs.writeFileSync(path.join(tmp, "README.md"), `[the guide](${LIVE_URL})\n\nSee also ${GONE_URL}\n`);
  const net = fakeNet({
    routes: { [LIVE_URL]: html(LIVE), [GONE_URL]: { status: 404 } },
    fallback: { status: 404 },
    cdx: () => CDX,
    captures: {
      [`${CDX[0]!.timestamp}/${LIVE_URL}`]: {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: ARCHIVED,
      },
    },
  });
  const server = createServer({
    env: { NECRO_WORKSPACE_ROOT: tmp },
    log: () => undefined,
    context: (roots) => ({ ...testContext(net), roots }),
  });
  client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  await client.listTools();
  closeAll = async () => {
    await client.close();
    await server.close();
  };
});

afterAll(async () => {
  await closeAll();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
  expect(result.content[0]).toEqual({ type: "text", text: NOTICE });
  expect(result.content[1]).toEqual({ type: "text", text: JSON.stringify(result.structuredContent) });
  expect(result.content).toHaveLength(2);
  return result;
}

function expectNoPageText(value: unknown): void {
  const text = JSON.stringify(value);
  for (const marker of PAGE_MARKERS) expect(text, marker).not.toContain(marker);
  expect(text).not.toContain(CHANGED_MARKER);
  expect(text).not.toMatch(/<script|<\/?[a-z]+[\s>]/i);
}

describe("injection fixtures", () => {
  it("check_link returns none of the page text", async () => {
    const result = await call("check_link", { url: LIVE_URL, linked_at: "2020-01-01" });
    expect(result.structuredContent).toMatchObject({ link: { verdict: expect.any(String) } });
    expectNoPageText(result);
  });

  it("resurrect_link returns none of the page text", async () => {
    expectNoPageText(await call("resurrect_link", { url: LIVE_URL }));
    expectNoPageText(await call("resurrect_link", { url: GONE_URL }));
  });

  it("scan_path returns none of the page or file text", async () => {
    const result = await call("scan_path", { path: "." });
    expectNoPageText(result);
    expect(JSON.stringify(result)).not.toContain("the guide");
  });

  it("seance returns the changed text only as a sanitized, redacted, labelled and capped diff", async () => {
    const result = await call("seance", { url: LIVE_URL, date: "2020-01-01" });
    const out = result.structuredContent as {
      ran: boolean;
      link: unknown;
      diff?: { untrusted: true; source: string; text: string; truncated: boolean; redactions: number };
    };
    expect(out.ran).toBe(true);
    const diff = out.diff!;
    expect(diff.untrusted).toBe(true);
    expect(diff.source.startsWith(`https://web.archive.org/web/${CDX[0]!.timestamp}`)).toBe(true);
    expect(diff.text.length).toBeLessThanOrEqual(2000);
    const lines = diff.text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(40);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(160);
      expect(line).toMatch(/^[+-]/);
    }
    expect(diff.redactions).toBeGreaterThan(0);
    expect(diff.text).toContain(REDACTION_MARKER);
    expect(diff.text).not.toMatch(new RegExp(REMOVED_CHARS.source, "u"));
    expect(diff.text).not.toMatch(new RegExp(TAG_PATTERN.source));
    expect(diff.text).not.toMatch(/<[A-Za-z/!?]|!\[|\]\(/);
    for (const marker of PAGE_MARKERS) expect(diff.text, marker).not.toContain(marker);
    // Changed live text that is not instruction-like reaches the diff, and only the diff.
    expect(diff.text).toContain(CHANGED_MARKER);
    // Outside the diff, nothing from the page.
    const { diff: _diff, ...rest } = out;
    expectNoPageText(rest);
  });
});
