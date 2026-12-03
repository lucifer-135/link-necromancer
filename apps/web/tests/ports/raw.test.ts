import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DnsResolver, DnsResult, HttpClient, HttpRequestOptions, HttpResponse } from "@link-necromancer/core/pure";
import type { SchedulerLike } from "@link-necromancer/core";
import { MAX_BODY_BYTES, RAW_HOST, RawReadError, fetchRaw, rawFileUrl, readRawFile, type RawRef } from "../../lib/ports/raw";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/raw");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const REF: RawRef = { owner: "octocat", repo: "haunted-docs", sha: SHA };
const PREFIX = `https://raw.githubusercontent.com/octocat/haunted-docs/${SHA}/`;
const PUBLIC_IP = "185.199.108.133";

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer;
}

function fakeHttp(reply: (url: string) => Reply) {
  const calls: { url: string; options: HttpRequestOptions }[] = [];
  const http: HttpClient = {
    async fetch(url, options): Promise<HttpResponse> {
      calls.push({ url, options });
      const r = reply(url);
      const body = r.body ?? Buffer.alloc(0);
      return {
        status: r.status,
        headers: r.headers ?? {},
        bodyText: async () => body.toString("utf8"),
        bodyBuffer: async () => body,
      };
    },
  };
  return { http, calls };
}

/** Serves files from fixtures/web/raw by path under the pinned prefix. */
function fixtureHttp() {
  return fakeHttp((url) => {
    if (!url.startsWith(PREFIX)) return { status: 404 };
    const path = url.slice(PREFIX.length).split("/").map(decodeURIComponent).join("/");
    try {
      const body = readFileSync(join(FIXTURES, path));
      return { status: 200, headers: { "content-length": String(body.length) }, body };
    } catch {
      return { status: 404 };
    }
  });
}

function fakeDns(result: DnsResult = { status: "ok", addresses: [PUBLIC_IP] }) {
  const names: string[] = [];
  const dns: DnsResolver = {
    async resolve(hostname) {
      names.push(hostname);
      return result;
    },
    async resolveNs() {
      return [];
    },
  };
  return { dns, names };
}

function fakeScheduler() {
  const keys: string[] = [];
  const scheduler: SchedulerLike = {
    run(host, fn) {
      keys.push(host);
      return fn();
    },
  };
  return { scheduler, keys };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RawReadError);
  return (err as RawReadError).code;
}

describe("rawFileUrl", () => {
  it("pins the commit SHA and encodes each path segment", () => {
    expect(RAW_HOST).toBe("raw.githubusercontent.com");
    expect(rawFileUrl(REF, "README.md")).toBe(`${PREFIX}README.md`);
    expect(rawFileUrl(REF, "docs/setup guide.md")).toBe(`${PREFIX}docs/setup%20guide.md`);
    expect(rawFileUrl(REF, "a/#1?x=%.md")).toBe(`${PREFIX}a/%231%3Fx%3D%25.md`);
    expect(rawFileUrl(REF, "docs/café.md")).toBe(`${PREFIX}docs/caf%C3%A9.md`);
  });

  it("accepts a SHA-256 commit id", () => {
    const sha = "a".repeat(64);
    expect(rawFileUrl({ ...REF, sha }, "x.md")).toBe(`https://raw.githubusercontent.com/octocat/haunted-docs/${sha}/x.md`);
  });

  it.each(["main", "HEAD", "0123456", "0123456789ABCDEF0123456789ABCDEF01234567", `${SHA}/../x`, ""])(
    "refuses the ref %j",
    (sha) => {
      expect(() => rawFileUrl({ ...REF, sha }, "README.md")).toThrow(RawReadError);
    },
  );

  it("refuses an invalid owner or repo", () => {
    expect(() => rawFileUrl({ ...REF, owner: "-octocat" }, "README.md")).toThrow(RawReadError);
    expect(() => rawFileUrl({ ...REF, repo: ".." }, "README.md")).toThrow(RawReadError);
    expect(() => rawFileUrl({ ...REF, repo: "a/b" }, "README.md")).toThrow(RawReadError);
  });

  it.each(["", "/README.md", "docs//a.md", "docs/", "../secret", "docs/../../x", "./README.md", "a\u0000b"])(
    "refuses the path %j",
    (path) => {
      expect(() => rawFileUrl(REF, path)).toThrow(RawReadError);
    },
  );
});

describe("readRawFile", () => {
  it("returns the file bytes from the pinned URL", async () => {
    const { http, calls } = fixtureHttp();
    const { dns, names } = fakeDns();
    const { scheduler, keys } = fakeScheduler();
    const bytes = await readRawFile({ http, dns, scheduler }, REF, "docs/setup guide.md", 1_048_576);
    expect(bytes.equals(readFileSync(join(FIXTURES, "docs/setup guide.md")))).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${PREFIX}docs/setup%20guide.md`);
    expect(calls[0].options.method).toBe("GET");
    expect(calls[0].options.redirect).toBe("manual");
    expect(calls[0].options.approvedIps).toEqual([PUBLIC_IP]);
    expect(names).toEqual([RAW_HOST]);
    expect(keys).toEqual(["githubusercontent.com"]);
  });

  it("passes the caller's signal to the request", async () => {
    const { http, calls } = fixtureHttp();
    const controller = new AbortController();
    await readRawFile({ http, ...fakeDns(), ...fakeScheduler() }, REF, "README.md", 1_048_576, controller.signal);
    expect(calls[0].options.signal).toBe(controller.signal);
  });

  it("does not follow a redirect", async () => {
    const { http, calls } = fakeHttp(() => ({ status: 302, headers: { location: "https://evil.example/x" } }));
    expect(await codeOf(readRawFile({ http, ...fakeDns(), ...fakeScheduler() }, REF, "README.md", 1_048_576))).toBe("redirect");
    expect(calls).toHaveLength(1);
  });

  it("refuses a host that resolves to a private address, before connecting", async () => {
    const { http, calls } = fixtureHttp();
    const { dns } = fakeDns({ status: "ok", addresses: ["10.0.0.5"] });
    expect(await codeOf(readRawFile({ http, dns, ...fakeScheduler() }, REF, "README.md", 1_048_576))).toBe("blocked");
    expect(calls).toHaveLength(0);
  });

  it("maps 404 to not-found and other statuses to http-status", async () => {
    const deps = { ...fakeDns(), ...fakeScheduler() };
    expect(await codeOf(readRawFile({ ...deps, http: fixtureHttp().http }, REF, "missing.md", 1_048_576))).toBe("not-found");
    const err = await readRawFile({ ...deps, http: fakeHttp(() => ({ status: 503 })).http }, REF, "README.md", 1_048_576).catch(
      (e: unknown) => e,
    );
    expect((err as RawReadError).code).toBe("http-status");
    expect((err as RawReadError).status).toBe(503);
  });

  describe("size cap", () => {
    const deps = () => ({ ...fakeDns(), ...fakeScheduler() });
    const body = (n: number) => Buffer.alloc(n, 0x61);

    it("accepts a body at the cap", async () => {
      const { http } = fakeHttp(() => ({ status: 200, body: body(100) }));
      expect((await readRawFile({ ...deps(), http }, REF, "README.md", 100)).length).toBe(100);
    });

    it("refuses a Content-Length over the cap without reading the body", async () => {
      let read = false;
      const http: HttpClient = {
        async fetch() {
          return {
            status: 200,
            headers: { "content-length": "101" },
            bodyText: async () => {
              read = true;
              return "";
            },
            bodyBuffer: async () => {
              read = true;
              return Buffer.alloc(0);
            },
          };
        },
      };
      expect(await codeOf(readRawFile({ ...deps(), http }, REF, "README.md", 100))).toBe("too-large");
      expect(read).toBe(false);
    });

    it("refuses a body over the cap when no Content-Length was sent", async () => {
      const { http } = fakeHttp(() => ({ status: 200, body: body(101) }));
      expect(await codeOf(readRawFile({ ...deps(), http }, REF, "README.md", 100))).toBe("too-large");
    });

    it("treats a body cut at the core 2 MB limit as too large unless its length was declared", async () => {
      const full = body(MAX_BODY_BYTES);
      const cut = fakeHttp(() => ({ status: 200, body: full })).http;
      expect(await codeOf(readRawFile({ ...deps(), http: cut }, REF, "links.lock", MAX_BODY_BYTES))).toBe("too-large");
      const declared = fakeHttp(() => ({ status: 200, headers: { "content-length": String(MAX_BODY_BYTES) }, body: full })).http;
      expect((await readRawFile({ ...deps(), http: declared }, REF, "links.lock", MAX_BODY_BYTES)).length).toBe(MAX_BODY_BYTES);
    });

    it("refuses a cap above the core body limit", async () => {
      expect(MAX_BODY_BYTES).toBe(2 * 1024 * 1024);
      const { http } = fixtureHttp();
      await expect(readRawFile({ ...deps(), http }, REF, "README.md", MAX_BODY_BYTES + 1)).rejects.toBeInstanceOf(RangeError);
    });
  });
});

describe("fetchRaw", () => {
  it.each([
    "https://evil.example/octocat/r/sha/README.md",
    "http://raw.githubusercontent.com/octocat/r/sha/README.md",
    "https://raw.githubusercontent.com.evil.example/x",
    "https://user@raw.githubusercontent.com/x",
    "https://raw.githubusercontent.com:8443/x",
    "https://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "not a url",
  ])("refuses %s before any lookup or connection", async (url) => {
    const { http, calls } = fixtureHttp();
    const { dns, names } = fakeDns();
    expect(await codeOf(fetchRaw({ http, dns, ...fakeScheduler() }, url, 1_048_576))).toBe("refused-host");
    expect(calls).toHaveLength(0);
    expect(names).toHaveLength(0);
  });

  it("reads a raw.githubusercontent.com URL", async () => {
    const { http } = fixtureHttp();
    const bytes = await fetchRaw({ http, ...fakeDns(), ...fakeScheduler() }, `${PREFIX}README.md`, 1_048_576);
    expect(bytes.toString("utf8")).toContain("# Fixture: raw files");
  });
});
