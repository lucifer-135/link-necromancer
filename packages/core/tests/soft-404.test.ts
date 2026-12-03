/**
 * Tests for src/check/soft-404.ts: random-path probe + main-text similarity.
 */

import { describe, it, expect } from "vitest";
import {
  CHALLENGE_TEXT_MAX_WORDS,
  checkSoft404,
  documentWall,
  finalPageWall,
  probeUrlFor,
  randomProbeSegment,
  SOFT_404_CONFIDENCE,
  SOFT_404_SIMILARITY_THRESHOLD,
} from "../src/check/soft-404.js";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../src/ports/http.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import { parseDocument } from "../src/seance/readability.js";

interface Canned {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

interface RecordedCall {
  url: string;
  options: HttpRequestOptions;
}

/** HttpClient that answers by matching URL predicates in order. */
function routedHttp(
  routes: Array<[(url: string) => boolean, Canned | Error]>,
): { http: HttpClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const http: HttpClient = {
    async fetch(url, options): Promise<HttpResponse> {
      calls.push({ url, options });
      if (options.approvedIps.length === 0) throw new Error("approvedIps missing");
      const route = routes.find(([match]) => match(url));
      if (!route) throw new Error(`unexpected fetch: ${url}`);
      const answer = route[1];
      if (answer instanceof Error) throw answer;
      const body = answer.body ?? "";
      return {
        status: answer.status,
        headers: answer.headers ?? { "content-type": "text/html" },
        bodyText: async () => body,
        bodyBuffer: async () => Buffer.from(body, "utf8"),
      };
    },
  };
  return { http, calls };
}

function dnsOk(addresses: string[] = ["93.184.216.34"]): DnsResolver {
  return {
    resolve: async (): Promise<DnsResult> => ({ status: "ok", addresses }),
    resolveNs: async () => [],
  };
}

const passthrough = {
  async run<T>(_host: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  },
};

const isProbe = (url: string): boolean => /\/[A-Za-z0-9]{20}$/.test(url);
const FIXED_SEGMENT = "AbCdEfGhIjKlMnOpQrSt";
const fixedRandom = (): string => FIXED_SEGMENT;

const CHROME = `<nav>Home Products Pricing Documentation Blog Careers Contact Support
  Community Forum Status Changelog Security Privacy Terms</nav>`;
const FOOTER = `<footer>Company About us Press kit Partners Investors Legal Cookie settings
  Accessibility statement Sitemap Newsletter signup Follow us on social media</footer>`;

/** A generic catch-all error page that carries no error wording at all. */
const CATCH_ALL = `<html><head><title>Acme</title></head><body>${CHROME}
  <main><h1>Welcome to Acme</h1><p>Browse our catalogue of widgets, gadgets and gizmos
  for every workshop. Our team ships worldwide within two business days and every order
  comes with a lifetime warranty and free returns for thirty days.</p></main>${FOOTER}</body></html>`;

const REAL_DOC = `<html><head><title>Configuring the scheduler</title></head><body>${CHROME}
  <main><article><h1>Configuring the scheduler</h1>
  <p>The scheduler limits global concurrency to sixteen permits and per-host concurrency
  to two permits. Wayback traffic uses a dedicated slot with a two second gap between
  requests and exponential backoff when the archive answers with status 429.</p>
  <p>Set concurrency.global and concurrency.perHost in necromancer.config.json to change
  these limits for your repository. Lower values are friendlier to small hosts.</p>
  </article></main>${FOOTER}</body></html>`;

const SHORT_PAGE = `<html><body><p>Welcome</p></body></html>`;

const JS_SHELL = `<html><head><script src="/static/app.3f2a.js"></script></head>
  <body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;

/** Single-page app: server sends the same shell plus generic chrome for every route. */
const SPA_SHELL = `<html><head><title>Docs</title><script type="module" src="/assets/index.js"></script></head>
  <body><div id="app">${CHROME}<main><p>Loading the documentation viewer. This interactive
  reference covers every command, option, configuration key and environment variable,
  with examples for the CLI, the GitHub Action and the MCP server.</p></main>${FOOTER}</div></body></html>`;

const SHORT_NOT_FOUND = `<html><head><title>404</title></head><body>
  <h1>404 - Page not found</h1><p>The page you requested does not exist.</p></body></html>`;

const SPA_NOT_FOUND = `<html><body><div id="__next">${CHROME}<main><h1>404</h1>
  <p>This page could not be found.</p></main></div></body></html>`;

const PAGE_URL = "https://acme.com/docs/scheduler";

describe("probe URL", () => {
  it("randomProbeSegment returns 20 alphanumeric characters", () => {
    for (let i = 0; i < 50; i++) {
      expect(randomProbeSegment()).toMatch(/^[A-Za-z0-9]{20}$/);
    }
  });

  it("randomProbeSegment is not constant", () => {
    const seen = new Set(Array.from({ length: 20 }, () => randomProbeSegment()));
    expect(seen.size).toBeGreaterThan(1);
  });

  it("probeUrlFor keeps scheme, host and port and drops path, query and fragment", () => {
    expect(probeUrlFor("https://acme.com/a/b?c=d#e", FIXED_SEGMENT)).toBe(
      `https://acme.com/${FIXED_SEGMENT}`,
    );
    expect(probeUrlFor("http://acme.com:8080/x", FIXED_SEGMENT)).toBe(
      `http://acme.com:8080/${FIXED_SEGMENT}`,
    );
  });
});

describe("checkSoft404", () => {
  it("exports the documented threshold and confidence", () => {
    expect(SOFT_404_SIMILARITY_THRESHOLD).toBe(0.9);
    expect(SOFT_404_CONFIDENCE).toBe(0.85);
  });

  it("flags zombie/soft-404 when the probe returns 200 with the same main text", async () => {
    const { http, calls } = routedHttp([[isProbe, { status: 200, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
      { randomSegment: fixedRandom },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://acme.com/${FIXED_SEGMENT}`);
    expect(calls[0]!.options.method).toBe("GET");
    expect(calls[0]!.options.redirect).toBe("manual");
    expect(calls[0]!.options.approvedIps).toEqual(["93.184.216.34"]);
    expect(result.candidate).toEqual({
      verdict: "zombie",
      reasonCode: "soft-404",
      confidence: 0.85,
    });
    expect(result.evidence.softProbeStatus).toBe(200);
    expect(result.evidence.softProbeSimilarity).toBe(1);
  });

  it("does not flag when the probe returns 404", async () => {
    const { http } = routedHttp([[isProbe, { status: 404, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
    expect(result.evidence.softProbeStatus).toBe(404);
  });

  it("does not flag when the probe returns 200 with different content", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: REAL_DOC },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
    expect(result.evidence.softProbeStatus).toBe(200);
    expect(result.evidence.softProbeSimilarity).toBeLessThan(0.9);
  });

  it("does not flag bot-wall probe statuses", async () => {
    for (const status of [403, 429, 999, 500, 503]) {
      const { http } = routedHttp([[isProbe, { status, body: CATCH_ALL }]]);
      const result = await checkSoft404(
        { url: PAGE_URL, body: CATCH_ALL },
        { http, dns: dnsOk() },
        passthrough,
      );
      expect(result.candidate).toBeUndefined();
      expect(result.evidence.softProbeStatus).toBe(status);
    }
  });

  it("forwards the User-Agent header and a timeout signal", async () => {
    const { http, calls } = routedHttp([[isProbe, { status: 404 }]]);
    await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
      { headers: { "User-Agent": "LinkNecromancer/test" }, timeoutMs: 5000 },
    );
    expect(calls[0]!.options.headers?.["User-Agent"]).toBe("LinkNecromancer/test");
    expect(calls[0]!.options.signal).toBeInstanceOf(AbortSignal);
  });

  it("never throws when the probe request fails", async () => {
    const { http } = routedHttp([[isProbe, new Error("ECONNRESET")]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
    expect(result.evidence.softProbeStatus).toBeUndefined();
  });

  it("goes through the SSRF guard: a host resolving to a private IP is never fetched", async () => {
    const { http, calls } = routedHttp([[isProbe, { status: 200, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk(["10.0.0.7"]) },
      passthrough,
    );
    expect(calls).toHaveLength(0);
    expect(result.candidate).toBeUndefined();
  });

  it("re-runs the SSRF guard on probe redirects to internal addresses", async () => {
    const { http, calls } = routedHttp([
      [isProbe, { status: 302, headers: { location: "http://169.254.169.254/latest" } }],
    ]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(calls).toHaveLength(1);
    expect(result.candidate).toBeUndefined();
  });

  it("uses the scheduler for the probe", async () => {
    const hosts: string[] = [];
    const scheduler = {
      async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
        hosts.push(host);
        return fn();
      },
    };
    const { http } = routedHttp([[isProbe, { status: 404 }]]);
    await checkSoft404({ url: PAGE_URL, body: CATCH_ALL }, { http, dns: dnsOk() }, scheduler);
    expect(hosts.length).toBeGreaterThan(0);
  });
});

describe("checkSoft404 false-alarm guards", () => {
  it("does not flag a very short page on similarity alone", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: SHORT_PAGE }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: SHORT_PAGE },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.evidence.softProbeSimilarity).toBe(1);
    expect(result.candidate).toBeUndefined();
  });

  it("does not flag a JavaScript-rendered page whose body and probe are both empty", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: JS_SHELL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: JS_SHELL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.evidence.softProbeSimilarity).toBe(1);
    expect(result.candidate).toBeUndefined();
  });

  it("does not flag a single-page app that serves the same shell for every route", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: SPA_SHELL }]]);
    const result = await checkSoft404(
      { url: "https://docs.acme.com/reference/cli", body: SPA_SHELL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.evidence.softProbeSimilarity).toBe(1);
    expect(result.candidate).toBeUndefined();
  });

  it("does flag a short page that says it is a not-found page", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: SHORT_NOT_FOUND }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: SHORT_NOT_FOUND },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate?.reasonCode).toBe("soft-404");
  });

  it("does flag a single-page app whose page says it could not be found", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: SPA_NOT_FOUND }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: SPA_NOT_FOUND },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate?.reasonCode).toBe("soft-404");
  });

  it("does not flag a not-found wording page when the probe is different", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: SHORT_NOT_FOUND },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
  });

  it("skips the probe for a site root page", async () => {
    const { http, calls } = routedHttp([[isProbe, { status: 200, body: CATCH_ALL }]]);
    const result = await checkSoft404(
      { url: "https://acme.com/", body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(calls).toHaveLength(0);
    expect(result.candidate).toBeUndefined();
  });

  it("does not flag when only the probe was redirected onto a real page", async () => {
    // Unknown paths redirect to /docs/, and the link points at /docs/ directly.
    const { http } = routedHttp([
      [isProbe, { status: 302, headers: { location: "https://acme.com/docs/" } }],
      [(u) => u === "https://acme.com/docs/", { status: 200, body: CATCH_ALL }],
    ]);
    const result = await checkSoft404(
      { url: "https://acme.com/docs/", body: CATCH_ALL },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
  });

  it("flags when both the link and the probe were redirected to the same catch-all", async () => {
    const { http } = routedHttp([
      [isProbe, { status: 302, headers: { location: "https://acme.com/not-here" } }],
      [(u) => u === "https://acme.com/not-here", { status: 200, body: CATCH_ALL }],
    ]);
    const result = await checkSoft404(
      { url: "https://acme.com/not-here", body: CATCH_ALL, redirected: true },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate?.reasonCode).toBe("soft-404");
  });

  describe("walls that every path answers with", () => {
    const wall = (head: string, main: string): string =>
      `<html><head>${head}</head><body>${CHROME}<main>${main}<p>Browse our catalogue of
      widgets, gadgets and gizmos for every workshop. Our team ships worldwide within two
      business days.</p></main>${FOOTER}</body></html>`;

    async function verdictFor(url: string, body: string, probeLocation?: string) {
      const routes: Array<[(u: string) => boolean, Canned]> = probeLocation
        ? [
            [isProbe, { status: 302, headers: { location: probeLocation } }],
            [(u) => u === probeLocation, { status: 200, body }],
          ]
        : [[isProbe, { status: 200, body }]];
      const { http } = routedHttp(routes);
      return checkSoft404({ url, body, redirected: probeLocation !== undefined }, { http, dns: dnsOk() }, passthrough);
    }

    it("control: the same page without a wall marker is flagged", async () => {
      const result = await verdictFor(PAGE_URL, wall("<title>Acme</title>", "<h1>Acme</h1>"));
      expect(result.candidate?.reasonCode).toBe("soft-404");
    });

    it("gives no verdict for a login wall with a password field", async () => {
      const body = wall(
        "<title>Acme</title>",
        `<form action="/session" method="post"><input name="user"><input type="PASSWORD" name="pw"></form>`,
      );
      expect((await verdictFor(PAGE_URL, body)).candidate).toBeUndefined();
    });

    it("gives no verdict when the title says sign in", async () => {
      for (const title of ["Sign in to Acme", "Acme | Log in", "Login - Acme", "Sign-in required"]) {
        const body = wall(`<title>${title}</title>`, "<h1>Acme</h1>");
        expect((await verdictFor(PAGE_URL, body)).candidate, title).toBeUndefined();
      }
    });

    it("gives no verdict when the page or the probe landed on a sign-in path", async () => {
      const body = wall("<title>Acme</title>", "<h1>Acme</h1>");
      expect((await verdictFor("https://acme.com/users/sign_in", body)).candidate).toBeUndefined();
      expect((await verdictFor("https://acme.com/login?next=%2Fdocs", body)).candidate).toBeUndefined();
      const sso = "https://acme.com/sso/start";
      expect((await verdictFor(sso, body, sso)).candidate).toBeUndefined();
    });

    it("gives no verdict for a cookie consent page", async () => {
      const titled = wall("<title>Before you continue to Acme</title>", "<h1>Acme</h1>");
      expect((await verdictFor(PAGE_URL, titled)).candidate).toBeUndefined();
      const headed = wall("<title>Acme</title>", "<h1>We value your privacy: cookie consent</h1>");
      expect((await verdictFor(PAGE_URL, headed)).candidate).toBeUndefined();
      const plain = wall("<title>Acme</title>", "<h1>Acme</h1>");
      expect((await verdictFor("https://consent.acme.com/ml?continue=x", plain)).candidate).toBeUndefined();
    });

    it("gives no verdict for a Cloudflare bot challenge", async () => {
      const byTitle = wall("<title>Just a moment...</title>", "<h1>acme.com</h1>");
      expect((await verdictFor(PAGE_URL, byTitle)).candidate).toBeUndefined();
      const byScript = wall(
        `<title>Acme</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=8a"></script>`,
        "<h1>Acme</h1>",
      );
      expect((await verdictFor(PAGE_URL, byScript)).candidate).toBeUndefined();
      const byInline = wall(
        `<title>Acme</title><script>window._cf_chl_opt={cvId:'3'};</script>`,
        "<h1>Acme</h1>",
      );
      expect((await verdictFor(PAGE_URL, byInline)).candidate).toBeUndefined();
    });

    it("gives no verdict for other bot challenges", async () => {
      for (const marker of [
        "<title>Attention Required! | Cloudflare</title>",
        "<title>Access to this page has been denied</title>",
        "<title>Are you a robot?</title>",
        `<title>Acme</title><script src="https://ct.captcha-delivery.com/c.js"></script>`,
      ]) {
        const body = wall(marker, `<h1>Acme</h1><div id="px-captcha"></div>`);
        expect((await verdictFor(PAGE_URL, body)).candidate, marker).toBeUndefined();
      }
    });
  });

  it("reads the title from the document, not a regex over the body", async () => {
    // The not-found title is the real <title>; a "<title>" inside a script is not.
    const body = `<html><head><script>var t = "<title>404 not found</title>";</script>
      <title>Welcome</title></head><body><p>Welcome</p></body></html>`;
    const { http } = routedHttp([[isProbe, { status: 200, body }]]);
    const result = await checkSoft404({ url: PAGE_URL, body }, { http, dns: dnsOk() }, passthrough);
    expect(result.candidate).toBeUndefined();
  });

  it("does not flag when the page body is empty", async () => {
    const { http } = routedHttp([[isProbe, { status: 200, body: "" }]]);
    const result = await checkSoft404(
      { url: PAGE_URL, body: "" },
      { http, dns: dnsOk() },
      passthrough,
    );
    expect(result.candidate).toBeUndefined();
  });
});

describe("challenge wording on a page with much other text", () => {
  /** An article body of `words` distinct words. */
  const article = (title: string, heading: string, words = 400): string =>
    `<html><head><title>${title}</title></head><body><main><h1>${heading}</h1><h2>${heading}</h2><p>${Array.from(
      { length: words },
      (_, i) => `word${i}`,
    ).join(" ")}</p></main></body></html>`;
  const wallOf = (html: string): string | undefined => documentWall(parseDocument(html), "https://blog.acme.dev/post");

  it.each([
    ["How CAPTCHA works", "How CAPTCHA works"],
    ["One more step towards faster builds", "One more step towards faster builds"],
    ["Security check for your house", "Security check for your house"],
    ["Acme blog", "Client challenge: the case for thin clients"],
  ])("a long article titled %s is not a challenge", (title, heading) => {
    expect(wallOf(article(title, heading))).toBeUndefined();
    expect(finalPageWall(article(title, heading), "https://blog.acme.dev/post", false)).toBeUndefined();
  });

  it("the same wording on a page with little other text is a challenge", () => {
    expect(wallOf(article("How CAPTCHA works", "Acme", 20))).toBe("challenge");
    expect(wallOf(article("Acme", "One more step", 20))).toBe("challenge");
  });

  it(`stays a challenge up to ${CHALLENGE_TEXT_MAX_WORDS} words and not beyond`, () => {
    expect(wallOf(article("Just a moment...", "acme.dev", CHALLENGE_TEXT_MAX_WORDS - 5))).toBe("challenge");
    expect(wallOf(article("Just a moment...", "acme.dev", CHALLENGE_TEXT_MAX_WORDS + 5))).toBeUndefined();
  });

  it("Khan Academy's Client Challenge and Cloudflare's Just a moment are still found", () => {
    const khan = `<!doctype html><html><head><title>Client Challenge</title></head><body><main><p>${"Loading ".repeat(40)}</p></main><script src="/_fs-ch-1T1wmsGaOgGaSxcX/script.js"></script></body></html>`;
    expect(wallOf(khan)).toBe("challenge");
    const cloudflare = `<!doctype html><html><head><title>Just a moment...</title></head><body><div class="main-wrapper"><h1>www.acme.dev</h1><p>Verify you are human by completing the action below.</p><p>www.acme.dev needs to review the security of your connection before proceeding.</p><noscript>Enable JavaScript and cookies to continue</noscript><div class="footer">Ray ID: 8a1b2c3d4e5f6a7b Performance &amp; security by Cloudflare</div></div></body></html>`;
    expect(wallOf(cloudflare)).toBe("challenge");
  });

  it("challenge elements, scripts and inline markers count whatever the amount of text", () => {
    const long = (extra: string): string =>
      article("Acme blog", "Acme blog").replace("</main>", `</main>${extra}`);
    expect(wallOf(long(`<div id="challenge-form"></div>`))).toBe("challenge");
    expect(wallOf(long(`<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/v1"></script>`))).toBe("challenge");
    expect(wallOf(long(`<script>window._cf_chl_opt={cvId:'3'};</script>`))).toBe("challenge");
    expect(wallOf(long(`<iframe src="https://acme.dev/cdn-cgi/challenge-platform/h/b/x"></iframe>`))).toBe("challenge");
  });
});
