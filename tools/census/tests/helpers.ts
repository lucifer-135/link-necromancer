/**
 * Test helpers: local bare repositories served through the clone `base`
 * argument, and offline ports that answer by URL.
 */

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { HttpClient, HttpResponse, Ports } from "@link-necromancer/core";
import {
  makeMockBlameProvider,
  makeMockDnsResolver,
  makeMockGitHubClient,
  makeMockRdapClient,
  makeMockWaybackClient,
} from "@link-necromancer/core/testing";
import type { ExecFileFn } from "../src/clone.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
  });
}

/** Creates `<root>/remote/<slug>.git` holding `files`; returns the `file://` base. */
export function makeBareRepo(root: string, slug: string, files: Record<string, string | Buffer>): string {
  const src = join(root, "src", slug);
  rmSync(src, { recursive: true, force: true });
  mkdirSync(src, { recursive: true });
  git(src, "init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    writeFileSync(join(src, path), content);
  }
  git(src, "add", ".");
  git(src, "commit", "-q", "-m", "init");
  const bare = join(root, "remote", `${slug}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(root, "clone", "-q", "--bare", src, bare);
  return `${pathToFileURL(join(root, "remote")).href}/`;
}

export interface CloneLog {
  /** Clone URLs, in the order git was started. */
  urls: string[];
  /** Most clones running at the same time. */
  maxConcurrent: number;
}

/** A real execFile that also records each clone URL and the clone concurrency. */
export function recordingExecFile(): { fn: ExecFileFn; log: CloneLog } {
  const log: CloneLog = { urls: [], maxConcurrent: 0 };
  let running = 0;
  const fn: ExecFileFn = (file, args, options, callback) => {
    log.urls.push(String(args.at(-2)));
    running++;
    log.maxConcurrent = Math.max(log.maxConcurrent, running);
    return execFile(file, [...args], options, (error, stdout, stderr) => {
      running--;
      callback(error, String(stdout), String(stderr));
    });
  };
  return { fn, log };
}

export interface FakeWeb {
  ports: Ports;
  /** Every GET or HEAD request, by URL. */
  requests: string[];
  /** Most requests in flight at once to one hostname. */
  maxPerHost: () => number;
}

/**
 * Offline ports. `pages` maps a URL to its status; 200 pages get a small HTML
 * body, every other URL (including soft-404 probes) answers 404.
 */
export function fakeWeb(pages: Record<string, number>, delayMs = 0): FakeWeb {
  const requests: string[] = [];
  const inFlight = new Map<string, number>();
  let maxPerHost = 0;
  const http: HttpClient = {
    async fetch(url, options): Promise<HttpResponse> {
      if (options.approvedIps.length === 0) throw new Error("fetch without approved IPs");
      requests.push(url);
      const host = new URL(url).hostname;
      const now = (inFlight.get(host) ?? 0) + 1;
      inFlight.set(host, now);
      maxPerHost = Math.max(maxPerHost, now);
      try {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        const status = pages[url] ?? 404;
        const body =
          status === 200
            ? `<html><head><title>Page</title></head><body><main><p>${"Words about the topic at hand. ".repeat(40)}</p></main></body></html>`
            : "<html><body>Not here</body></html>";
        return {
          status,
          headers: { "content-type": "text/html; charset=utf-8" },
          bodyText: async () => body,
          bodyBuffer: async () => Buffer.from(body, "utf8"),
        };
      } finally {
        inFlight.set(host, (inFlight.get(host) ?? 1) - 1);
      }
    },
  };
  return {
    ports: {
      http,
      dns: makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] }),
      rdap: makeMockRdapClient({
        status: "registered",
        registrationDate: new Date("2001-01-01T00:00:00Z"),
        expirationDate: new Date("2099-01-01T00:00:00Z"),
        nameservers: [],
      }),
      wayback: makeMockWaybackClient({ captures: [], captureBody: "" }),
      github: makeMockGitHubClient({}),
      blame: makeMockBlameProvider(new Date("2020-01-01T00:00:00Z")),
    },
    requests,
    maxPerHost: () => maxPerHost,
  };
}
