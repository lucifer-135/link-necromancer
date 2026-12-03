import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ErrorCode,
  ListRootsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scan as coreScan, checkUrls as coreCheckUrls } from "@link-necromancer/core";
import { createServer } from "../../src/create-server.js";
import { NOTICE } from "../../src/output/untrusted.js";
import type { CoreApi } from "../../src/tools/context.js";
import { fakeNet, html, page, testContext, type FakeNet } from "../support/fake-net.js";
import { seanceEvidence, finding } from "../support/findings.js";

let tmp: string;
let roots: string[];
let rootsRequests: number;
let logs: string[];

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "necro-mcp-int-")));
  fs.mkdirSync(path.join(tmp, "a"));
  fs.mkdirSync(path.join(tmp, "b"));
  fs.writeFileSync(path.join(tmp, "a", "README.md"), "[x](https://acme.dev/gone)\n");
  fs.writeFileSync(path.join(tmp, "b", "README.md"), "[y](https://acme.dev/ok)\n");
  roots = [path.join(tmp, "a")];
  rootsRequests = 0;
  logs = [];
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ROUTES = {
  "https://acme.dev/ok": html(page("ok")),
  "https://acme.dev/gone": { status: 404 },
};

interface Setup {
  client: Client;
  net: FakeNet;
  close(): Promise<void>;
}

async function setup(
  opts: { net?: FakeNet; core?: Partial<CoreApi>; env?: Record<string, string>; withRoots?: boolean } = {},
): Promise<Setup> {
  const net = opts.net ?? fakeNet({ routes: ROUTES, fallback: { status: 404 } });
  const server = createServer({
    env: opts.env ?? {},
    log: (line) => logs.push(line),
    context: (serverRoots) => ({ ...testContext(net, opts.core ? { core: opts.core } : {}), roots: serverRoots }),
  });
  const client = new Client(
    { name: "test", version: "1.0.0" },
    { capabilities: opts.withRoots === false ? {} : { roots: { listChanged: true } } },
  );
  if (opts.withRoots !== false) {
    client.setRequestHandler(ListRootsRequestSchema, () => {
      rootsRequests++;
      return { roots: roots.map((r) => ({ uri: pathToFileURL(r).href, name: "ws" })) };
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  await client.listTools();
  return {
    client,
    net,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function expectShape(result: CallToolResult): void {
  expect(result.content).toHaveLength(2);
  expect(result.content[0]).toEqual({ type: "text", text: NOTICE });
  const second = result.content[1];
  expect(second?.type).toBe("text");
  expect(JSON.parse((second as { text: string }).text)).toEqual(result.structuredContent);
  expect(Buffer.byteLength(JSON.stringify(result.structuredContent))).toBeLessThanOrEqual(24_576);
}

describe("tools/list", () => {
  it("lists exactly four read-only, open-world tools with input and output schemas", async () => {
    const s = await setup();
    const { tools } = await s.client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["check_link", "resurrect_link", "seance", "scan_path"]);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    await s.close();
  });
});

describe("tools/call", () => {
  it("every tool's structuredContent passes the client's output-schema check", async () => {
    const s = await setup({
      net: fakeNet({
        routes: ROUTES,
        fallback: { status: 404 },
        cdx: () => [{ timestamp: "20190101000000", status: 200, url: "https://acme.dev/gone" }],
      }),
    });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["check_link", { url: "https://acme.dev/ok" }],
      ["check_link", { url: "https://acme.dev/gone", linked_at: "2020-01-01" }],
      ["resurrect_link", { url: "https://acme.dev/gone" }],
      ["resurrect_link", { url: "https://acme.dev/ok" }],
      ["seance", { url: "https://acme.dev/gone", date: "2020-01-01" }],
      ["scan_path", { path: "." }],
    ];
    for (const [name, args] of calls) {
      const result = (await s.client.callTool({ name, arguments: args })) as CallToolResult;
      expect(result.isError, `${name} ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      expectShape(result);
    }
    const scanned = (await s.client.callTool({ name: "scan_path", arguments: { path: "." } })) as CallToolResult;
    expect(scanned.structuredContent).toMatchObject({ filesScanned: 1, counts: { ghost: 1 } });
    await s.close();
  }, 60_000);

  it("returns tool errors as isError results that also pass the output-schema check", async () => {
    const s = await setup();
    const result = (await s.client.callTool({ name: "check_link", arguments: { url: "ftp://x" } })) as CallToolResult;
    expect(result.isError).toBe(true);
    expectShape(result);
    expect(result.structuredContent).toEqual({
      error: { code: "INVALID_ARGUMENT", message: "url: scheme must be http or https" },
    });
    await s.close();
  });

  it("maps unexpected failures to INTERNAL and logs them to the log sink with the token masked", async () => {
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const checkUrls: typeof coreCheckUrls = async () => {
      throw new Error(`boom with ${token}`);
    };
    const s = await setup({ core: { checkUrls }, env: { GITHUB_TOKEN: token } });
    const result = (await s.client.callTool({ name: "check_link", arguments: { url: "https://a.dev/" } })) as CallToolResult;
    expect(result.structuredContent).toEqual({ error: { code: "INTERNAL", message: "internal error; see the server log" } });
    expect(logs.join("\n")).toContain("boom with ***");
    expect(logs.join("\n")).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(token);
    await s.close();
  });

  it("answers an unknown tool with JSON-RPC InvalidParams", async () => {
    const s = await setup();
    const err = await s.client.callTool({ name: "delete_everything", arguments: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).code).toBe(ErrorCode.InvalidParams);
    await s.close();
  });
});

describe("Property 9 across all tools: validation before effects", () => {
  it("makes no port call and no roots request for any invalid argument object", async () => {
    const s = await setup();
    const invalid = fc.oneof(
      fc.record({ name: fc.constantFrom("check_link", "resurrect_link"), arguments: fc.constantFrom({}, { url: "x" }, { url: "https://a.dev/", linked_at: "1989-01-01" }, { url: "https://a.dev/", other: 1 }) }),
      fc.record({ name: fc.constant("seance"), arguments: fc.constantFrom({ url: "https://a.dev/" }, { url: "https://a.dev/", date: "2023-02-30" }, { url: "javascript:x", date: "2020-01-01" }) }),
      fc.record({ name: fc.constant("scan_path"), arguments: fc.constantFrom({}, { path: "" }, { path: ".", changed_since: "-p" }, { path: "a\u0000" }, { path: ".", x: 1 }) }),
    );
    await fc.assert(
      fc.asyncProperty(invalid, async (call) => {
        const result = (await s.client.callTool(call)) as CallToolResult;
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });
      }),
      { numRuns: 200 },
    );
    expect(s.net.calls()).toBe(0);
    expect(rootsRequests).toBe(0);
    await s.close();
  }, 60_000);
});

describe("workspace roots", () => {
  it("asks the client for roots and uses the new ones after list_changed", async () => {
    const s = await setup();
    const first = (await s.client.callTool({ name: "scan_path", arguments: { path: "." } })) as CallToolResult;
    expect(first.structuredContent).toMatchObject({ counts: { ghost: 1, alive: 0 } });
    expect(rootsRequests).toBe(1);
    // Cached until the client says the list changed.
    await s.client.callTool({ name: "scan_path", arguments: { path: "." } });
    expect(rootsRequests).toBe(1);
    roots = [path.join(tmp, "b")];
    await s.client.sendRootsListChanged();
    await vi.waitFor(async () => {
      const next = (await s.client.callTool({ name: "scan_path", arguments: { path: "." } })) as CallToolResult;
      expect(next.structuredContent).toMatchObject({ counts: { ghost: 0, alive: 1 } });
    });
    expect(rootsRequests).toBe(2);
    await s.close();
  }, 30_000);

  it("returns WORKSPACE_ROOT_UNKNOWN when the client shares no roots", async () => {
    const s = await setup({ withRoots: false });
    const result = (await s.client.callTool({ name: "scan_path", arguments: { path: "." } })) as CallToolResult;
    expect(result.structuredContent).toMatchObject({ error: { code: "WORKSPACE_ROOT_UNKNOWN" } });
    await s.close();
  });
});

describe("progress and cancellation", () => {
  it("sends a progress notification every 10 s while scan_path runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const scan: typeof coreScan = async (...a) => {
      await gate;
      return coreScan(...a);
    };
    const s = await setup({ core: { scan } });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const progress: number[] = [];
    const call = s.client.callTool({ name: "scan_path", arguments: { path: "." } }, undefined, {
      onprogress: (p) => progress.push(p.progress),
    });
    // vi.waitFor would advance the fake clock, so poll with the real setTimeout.
    await until(() => rootsRequests === 1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(progress).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => progress.length === 1);
    await vi.advanceTimersByTimeAsync(10_000);
    await until(() => progress.length === 2);
    expect(progress).toEqual([10, 20]);
    vi.useRealTimers();
    release();
    const result = (await call) as CallToolResult;
    expect(result.isError).toBeFalsy();
    await s.close();
  }, 30_000);

  it("aborts core work when the client cancels", async () => {
    let seen: AbortSignal | undefined;
    const checkUrls: typeof coreCheckUrls = (_t, _o, _p, runtime) => {
      seen = runtime?.signal;
      return new Promise(() => undefined);
    };
    const s = await setup({ core: { checkUrls } });
    const controller = new AbortController();
    const call = s.client
      .callTool({ name: "check_link", arguments: { url: "https://a.dev/" } }, undefined, { signal: controller.signal })
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(seen).toBeDefined());
    controller.abort("user cancelled");
    await call;
    await vi.waitFor(() => expect(seen!.aborted).toBe(true));
    await s.close();
  });

  it("returns séance numbers and a labelled diff through the server", async () => {
    const checkUrls: typeof coreCheckUrls = async () => [
      finding("content-drift", { evidence: { httpStatus: 200, seance: seanceEvidence() } }),
    ];
    const s = await setup({ core: { checkUrls } });
    const result = (await s.client.callTool({
      name: "seance",
      arguments: { url: "https://acme.dev/page", date: "2020-01-01" },
    })) as CallToolResult;
    expect(result.structuredContent).toMatchObject({ ran: true, drifted: true, diff: { untrusted: true } });
    await s.close();
  });
});
