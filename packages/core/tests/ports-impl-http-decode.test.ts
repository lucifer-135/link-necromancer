/**
 * Content-Encoding in the production HttpClient: gzip, x-gzip, br and
 * deflate bodies are decoded, the 2 MB cap applies to the decoded bytes
 * while decoding, and a broken stream is a normal fetch failure. Wayback
 * `id_` captures arrive gzip-compressed even when nothing asked for it.
 * Offline through an undici MockAgent.
 */

import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, createHttpClient } from "../src/ports/http-impl.js";

const PUBLIC_IP = "93.184.216.34";
const PAGE = "<html><head><title>Ünïcode</title></head><body><p>Reserved Top Level DNS Names – 日本語</p></body></html>";

describe("createHttpClient decodes Content-Encoding", () => {
  let agent: MockAgent;

  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    await agent.close();
  });

  async function fetchWith(encoding: string | undefined, body: Buffer) {
    agent
      .get("https://web.archive.org")
      .intercept({ path: "/web/20180115000000id_/http://blog.gainlo.co/", method: "GET" })
      .reply(200, body, {
        headers: encoding === undefined ? { "content-type": "text/html" } : { "content-type": "text/html", "Content-Encoding": encoding },
      });
    const client = createHttpClient({ dispatcher: agent });
    return client.fetch("https://web.archive.org/web/20180115000000id_/http://blog.gainlo.co/", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
  }

  it.each<[string, Buffer]>([
    ["gzip", gzipSync(PAGE)],
    ["x-gzip", gzipSync(PAGE)],
    ["GZIP", gzipSync(PAGE)],
    ["br", brotliCompressSync(PAGE)],
    ["deflate", deflateSync(PAGE)],
    ["deflate", deflateRawSync(PAGE)],
    ["identity", Buffer.from(PAGE)],
  ])("decodes %s", async (encoding, body) => {
    const res = await fetchWith(encoding, body);
    expect(await res.bodyText()).toBe(PAGE);
    expect((await res.bodyBuffer()).toString("utf8")).toBe(PAGE);
    expect(res.headers["content-encoding"]).toBeUndefined();
  });

  it("decodes a list of encodings in reverse order", async () => {
    const res = await fetchWith("gzip, br", brotliCompressSync(gzipSync(PAGE)));
    expect(await res.bodyText()).toBe(PAGE);
  });

  it("leaves an uncompressed body alone", async () => {
    const res = await fetchWith(undefined, Buffer.from(PAGE));
    expect(await res.bodyText()).toBe(PAGE);
  });

  it("caps the decoded size while decoding, so a compression bomb stays within 2 MB", async () => {
    const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(MAX_BODY_BYTES);
    const res = await fetchWith("gzip", bomb);
    const out = await res.bodyBuffer();
    expect(out.length).toBe(MAX_BODY_BYTES);
  });

  it("a broken compressed stream is a normal fetch failure", async () => {
    const broken = Buffer.concat([gzipSync(PAGE).subarray(0, 10), Buffer.from("not gzip at all")]);
    const res = await fetchWith("gzip", broken);
    await expect(res.bodyText()).rejects.toThrow();
  });

  it("an empty body with an encoding header is empty", async () => {
    const res = await fetchWith("gzip", Buffer.alloc(0));
    expect(await res.bodyText()).toBe("");
  });
});
