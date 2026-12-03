/**
 * Live smoke test: real network. Runs only with NECRO_LIVE=1 and is never
 * part of CI.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/create-server.js";

describe.skipIf(process.env.NECRO_LIVE !== "1")("live smoke", () => {
  it("checks a public page with the production ports", async () => {
    const server = createServer({ log: (line) => process.stderr.write(`${line}\n`) });
    const client = new Client({ name: "live-smoke", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    await client.listTools();
    const result = (await client.callTool({
      name: "check_link",
      arguments: { url: "https://kiro.dev/" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ link: { canonicalUrl: "https://kiro.dev/" } });
    await client.close();
    await server.close();
  }, 120_000);
});
