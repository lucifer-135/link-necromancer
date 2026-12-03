/**
 * Shared test helpers: in-memory streams, temporary directories and offline
 * ports that answer from a table of URLs. Nothing here touches the network.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { InMemoryCache, type HttpResponse, type Ports } from "@link-necromancer/core";
import {
  makeMockGitHubClient,
  makeMockRdapClient,
  makeMockWaybackClient,
  type MockWaybackOptions,
} from "@link-necromancer/core/testing";
import type { CliDeps } from "../src/main.js";

export type Sink = Writable & { text: () => string; isTTY?: boolean };

export function sink(isTTY = false): Sink {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  return Object.assign(stream, { text: () => Buffer.concat(chunks).toString("utf8"), isTTY });
}

export interface Page {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface FakePortsOptions {
  /** Exact URL → response. A URL on a known host that is not listed answers 404. */
  pages?: Record<string, Page>;
  /** Hosts that do not resolve (NXDOMAIN). Hosts not in `pages` also do not resolve. */
  nxdomain?: string[];
  wayback?: MockWaybackOptions;
  /** Blame date for every line; default null (no git history). */
  linkedAt?: Date | null;
}

export interface FakePorts extends Ports {
  /** Every HTTP request, as `METHOD url`. */
  requests: string[];
  /** Every Wayback CDX query URL. */
  cdx: string[];
}

export const PUBLIC_IP = "93.184.215.14";

export function html(title: string, text: string): Page {
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`,
  };
}

/** Long enough main text for Readability and the soft-404 probe. */
export const LOREM =
  "Install the toolkit with the package manager of your choice, then run the setup command to create a project. " +
  "The guide explains each option of the configuration file, how to add plugins, and how to deploy the result to a server. " +
  "Read the troubleshooting section when a step fails, and file an issue with the full log attached.";

function response(page: Page): HttpResponse {
  const body = page.body ?? "";
  return {
    status: page.status,
    headers: page.headers ?? {},
    bodyText: async () => body,
    bodyBuffer: async () => Buffer.from(body, "utf8"),
  };
}

export function fakePorts(opts: FakePortsOptions = {}): FakePorts {
  const pages = opts.pages ?? {};
  const hosts = new Set(Object.keys(pages).map((u) => new URL(u).hostname));
  const nx = new Set(opts.nxdomain ?? []);
  const requests: string[] = [];
  const cdx: string[] = [];
  const wayback = makeMockWaybackClient(opts.wayback ?? { captures: [], captureBody: "" });
  return {
    requests,
    cdx,
    http: {
      async fetch(url, options) {
        if (options.approvedIps.length === 0) throw new Error("approvedIps missing");
        requests.push(`${options.method} ${url}`);
        const page = Object.hasOwn(pages, url) ? pages[url] : undefined;
        return response(page ?? { status: 404, headers: { "content-type": "text/html" }, body: "<p>Not here</p>" });
      },
    },
    dns: {
      async resolve(hostname) {
        if (nx.has(hostname) || !hosts.has(hostname)) return { status: "nxdomain" };
        return { status: "ok", addresses: [PUBLIC_IP] };
      },
      async resolveNs() {
        return [];
      },
    },
    rdap: makeMockRdapClient({
      status: "registered",
      registrationDate: new Date("2001-01-01T00:00:00Z"),
      expirationDate: null,
      nameservers: [],
    }),
    wayback: {
      async cdxQuery(url, o) {
        cdx.push(url);
        return wayback.cdxQuery(url, o);
      },
      fetchCapture: (ts, url) => wayback.fetchCapture(ts, url),
    },
    github: makeMockGitHubClient({}),
    blame: { getLinkedAt: async () => opts.linkedAt ?? null },
  };
}

/** Ports that fail the test on any use. */
export function noNetworkPorts(): FakePorts {
  const fail = (what: string) => async (): Promise<never> => {
    throw new Error(`unexpected network call: ${what}`);
  };
  const calls: string[] = [];
  const record = (what: string) => async (): Promise<never> => {
    calls.push(what);
    return fail(what)();
  };
  return {
    requests: calls,
    cdx: calls,
    http: { fetch: record("http") },
    dns: { resolve: record("dns"), resolveNs: record("dns ns") },
    rdap: { lookup: record("rdap") },
    wayback: { cdxQuery: record("cdx"), fetchCapture: record("capture") },
    github: {
      graphqlBlame: record("github"),
      repoTree: record("github"),
      resolveRename: record("github"),
      ownerStatus: record("github"),
    },
    blame: { getLinkedAt: async () => null },
  };
}

export async function tempDir(prefix = "necro-cli-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Every file under `dir` (except .git) with its bytes, for before/after comparisons. */
export async function snapshotTree(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(rel: string): Promise<void> {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) out.set(child, (await readFile(join(dir, child))).toString("base64"));
    }
  }
  await walk("");
  return out;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

export async function initRepo(dir: string): Promise<void> {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
}

export interface Harness {
  deps: CliDeps;
  stdout: Sink;
  stderr: Sink;
}

export function harness(root: string, ports: Ports, extra: Partial<CliDeps> = {}): Harness {
  const stdout = sink();
  const stderr = sink();
  return {
    stdout,
    stderr,
    deps: { cwd: root, env: {}, stdout, stderr, ports, cache: new InMemoryCache(), git: null, ...extra },
  };
}
