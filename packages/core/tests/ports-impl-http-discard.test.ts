/**
 * Tests for HttpResponse.discard() in src/ports/http-impl.ts.
 *
 * A loopback server sends headers and part of a body, then holds the
 * response open. Without discard() the socket would stay open until the
 * 10 s timeout; with it the server sees the socket close at once.
 * Nothing here touches the live network.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHttpClient } from "../src/ports/http-impl.js";

const opts = { method: "GET" as const, redirect: "manual" as const, approvedIps: ["127.0.0.1"] };

function closedWithin(socket: Socket, ms: number): Promise<boolean> {
  if (socket.destroyed) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

describe("HttpResponse.discard against a loopback server", () => {
  let server: Server;
  let port: number;
  const sockets = new Set<Socket>();
  let lastSocket: Socket | undefined;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/done") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      // Headers and a first chunk, then never end.
      res.writeHead(req.url === "/redirect" ? 301 : 404, {
        "content-type": "text/plain",
        location: "/elsewhere",
      });
      res.write("partial body that never ends");
    });
    server.on("connection", (s) => {
      lastSocket = s;
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    lastSocket = undefined;
  });

  it("closes the socket at once for an unread 404 body", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-discard.invalid:${port}/hold`, opts);
    expect(res.status).toBe(404);
    expect(lastSocket).toBeDefined();
    res.discard();
    expect(await closedWithin(lastSocket as Socket, 1000)).toBe(true);
  });

  it("closes the socket at once for an unread redirect body", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-discard.invalid:${port}/redirect`, opts);
    expect(res.status).toBe(301);
    res.discard();
    expect(await closedWithin(lastSocket as Socket, 1000)).toBe(true);
  });

  it("keeps the socket open while the body is neither read nor discarded", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-discard.invalid:${port}/hold`, opts);
    expect(res.status).toBe(404);
    expect(await closedWithin(lastSocket as Socket, 300)).toBe(false);
    res.discard();
    expect(await closedWithin(lastSocket as Socket, 1000)).toBe(true);
  });

  it("is safe to call twice and after the body was read", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-discard.invalid:${port}/done`, opts);
    expect(await res.bodyText()).toBe("not found");
    res.discard();
    res.discard();
    expect(await res.bodyText()).toBe("not found");
  });

  it("rejects later body reads after discard", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-discard.invalid:${port}/hold`, opts);
    res.discard();
    await expect(res.bodyText()).rejects.toThrow(/discarded/);
    await expect(res.bodyBuffer()).rejects.toThrow(/discarded/);
  });

  it("never leaves an unhandled stream error behind after discard", async () => {
    const errors: unknown[] = [];
    const onError = (err: unknown): void => {
      errors.push(err);
    };
    process.on("uncaughtException", onError);
    try {
      const client = createHttpClient();
      for (const path of ["/done", "/hold", "/redirect"]) {
        const res = await client.fetch(`http://necro-discard.invalid:${port}${path}`, opts);
        res.discard();
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      process.off("uncaughtException", onError);
    }
    expect(errors).toEqual([]);
  });
});

describe("HttpResponse.discard with MockAgent", () => {
  let agent: MockAgent;

  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    await agent.close();
  });

  it("keeps bodies readable for callers that do not discard", async () => {
    agent.get("https://a.org").intercept({ path: "/", method: "GET" }).reply(404, "gone");
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://a.org/", { ...opts, approvedIps: ["93.184.216.34"] });
    expect(await res.bodyText()).toBe("gone");
    expect(await res.bodyBuffer()).toEqual(Buffer.from("gone"));
  });
});
