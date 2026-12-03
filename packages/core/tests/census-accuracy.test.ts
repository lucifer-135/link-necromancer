/**
 * Accuracy defects found by a hand check of a real census: GitHub route
 * names, redirects to sign-in walls, pages that moved to their own
 * subdomain, bot challenges answered with 200, the Accept header and the
 * scan root. All offline through the URL-routed fake network.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkUrl, checkUrls } from "../src/check/index.js";
import { GITHUB_ROUTE_NAMES, githubOwnerOf } from "../src/exec/github-owner.js";
import { BROWSER_ACCEPT } from "../src/check/http-check.js";
import { wallUrlKind } from "../src/check/soft-404.js";
import { runSeance } from "../src/seance/index.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";
import { scan } from "../src/scan.js";
import type { Finding } from "../src/types.js";
import type { HttpRequestOptions } from "../src/ports/http.js";
import { fakeNet, html, page, redirect, type Route, type RouteValue } from "./support/fake-net.js";

const NOT_FOUND: Route = { status: 404, body: "" };

function net(routes: Record<string, RouteValue>, extra = {}) {
  return fakeNet({ routes, fallback: NOT_FOUND, ...extra });
}

function verdictOf(f: Finding): string {
  return `${f.verdict}/${f.reasonCode}`;
}

describe("GitHub route names", () => {
  it("user-attachments and other site routes are never owners", () => {
    expect(githubOwnerOf("https://github.com/user-attachments/assets/0c2a1f5e-1d2b-4a7e-9b1a-2c3d4e5f6a7b")).toBeUndefined();
    for (const route of [
      "user-attachments", "username", "sponsors", "advisories", "assets", "raw", "releases", "projects",
      "packages", "downloads", "tree", "blob", "commits", "compare", "help", "terms", "privacy", "pages",
      "codesearch", "issues", "pulls", "marketplace", "features", "settings", "notifications", "login",
    ]) {
      expect(GITHUB_ROUTE_NAMES.has(route), route).toBe(true);
      expect(githubOwnerOf(`https://github.com/${route}/x`), route).toBeUndefined();
    }
  });

  it("real account names are not in the list", () => {
    for (const owner of ["torvalds", "octocat", "microsoft", "facebook", "google", "vuejs", "nodejs", "rust-lang", "apple", "golang"]) {
      expect(GITHUB_ROUTE_NAMES.has(owner), owner).toBe(false);
      expect(githubOwnerOf(`https://github.com/${owner}/repo`)).toBe(owner);
    }
  });

  it("every entry is lower case", () => {
    for (const name of GITHUB_ROUTE_NAMES) expect(name).toBe(name.toLowerCase());
  });

  it("a missing user-attachments asset is a ghost, not namespace-available", async () => {
    const n = fakeNet({ fallback: NOT_FOUND });
    const ports = { ...n.ports, github: makeMockGitHubClient({ ownerStatuses: { "user-attachments": "missing" } }) };
    const f = await checkUrl("https://github.com/user-attachments/assets/0c2a1f5e-1d2b", {}, ports);
    expect(verdictOf(f)).toBe("ghost/http-404");
  });
});

describe("redirects that end on a sign-in, consent or challenge page", () => {
  const signIn = `<!doctype html><html><head><title>Sign in</title></head><body><form><input name="u"><input type="password" name="p"></form></body></html>`;

  it("recognises sign-in host labels", () => {
    for (const host of ["login", "signin", "sign-in", "auth", "accounts", "id", "sso"]) {
      expect(wallUrlKind(`https://${host}.vendor.dev/?next=x`), host).toBe("login");
    }
    expect(wallUrlKind("https://id.dev/")).toBeUndefined();
  });

  it.each([
    ["https://ollama.com/settings", "https://signin.ollama.com/?client_id=abc&redirect_uri=x"],
    ["https://dashboard.ngrok.com/get-started/your-authtoken", "https://login.ngrok.com/?error=login_required"],
  ])("%s is not zombie/redirect-to-root", async (from, to) => {
    const n = net({ [from]: redirect(302, to), [to]: html(signIn) });
    const [f] = await checkUrls([{ url: from, linkedAt: new Date("2024-01-01T00:00:00Z") }], {}, n.ports);
    expect(verdictOf(f!)).not.toMatch(/^zombie/);
    expect(f!.candidates.some((c) => c.reasonCode === "redirect-to-root")).toBe(false);
    // The sign-in page says nothing about the deep link: no séance on it.
    expect(n.cdxQueries).toEqual([]);
  });

  it("a permanent redirect to a sign-in page is not a move either", async () => {
    const from = "https://app.vendor.dev/projects/settings";
    const to = "https://accounts.vendor.dev/";
    const n = net({ [from]: redirect(301, to), [to]: html(signIn) });
    const f = await checkUrl(from, {}, n.ports);
    expect(f.verdict).not.toBe("zombie");
    expect(f.verdict).not.toBe("wanderer");
  });

  it("judges by the page when the sign-in host has no telling name", async () => {
    const from = "https://vendor.dev/account/billing";
    const n = net({ [from]: redirect(302, "https://vendor.dev/"), "https://vendor.dev/": html(signIn) });
    expect((await checkUrl(from, {}, n.ports)).candidates.some((c) => c.reasonCode === "redirect-to-root")).toBe(false);
  });

  it("control: a redirect to an ordinary home page stays zombie/redirect-to-root", async () => {
    const from = "https://vendor.dev/blog/old-post";
    const n = net({ [from]: redirect(302, "https://vendor.dev/"), "https://vendor.dev/": html(page("home")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("zombie/redirect-to-root");
  });
});

describe("pages that moved to their own subdomain", () => {
  it.each([
    ["https://hexdocs.pm/nimble_options", "https://nimble-options.hexdocs.pm/"],
    ["https://e2b.dev/docs", "https://docs.e2b.dev/"],
    ["https://www.cheapshark.com/api", "https://apidocs.cheapshark.com/"],
    ["https://graphql.bitquery.io/ide", "https://ide.bitquery.io/"],
  ])("%s → %s is wanderer/permanent-redirect when permanent", async (from, to) => {
    const n = net({ [from]: redirect(301, to), [to]: html(page("moved")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("wanderer/permanent-redirect");
  });

  it("gives no finding from this rule when the redirect is temporary", async () => {
    const from = "https://e2b.dev/docs";
    const to = "https://docs.e2b.dev/";
    const n = net({ [from]: redirect(302, to), [to]: html(page("moved")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("alive/ok");
  });

  it("https://gitter.im/vuejs/vue → https://app.gitter.im/ stays a zombie", async () => {
    const from = "https://gitter.im/vuejs/vue";
    const to = "https://app.gitter.im/";
    const n = net({ [from]: redirect(301, to), [to]: html(page("app")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("zombie/redirect-to-root");
  });

  it("ignores a last segment shorter than two characters", async () => {
    const from = "https://acme.dev/a";
    const to = "https://a.acme.dev/";
    const n = net({ [from]: redirect(301, to), [to]: html(page("a")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("zombie/redirect-to-root");
  });

  it("does not apply when the host did not change", async () => {
    const from = "https://docs.acme.dev/docs";
    const n = net({ [from]: redirect(301, "https://docs.acme.dev/"), "https://docs.acme.dev/": html(page("home")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("zombie/redirect-to-root");
  });
});

describe("bot challenges answered with 200", () => {
  it("Khan Academy's Client Challenge page is unknown", async () => {
    const challenge = `<!doctype html><html><head><title>Client Challenge</title></head><body><main><p>${"Loading ".repeat(40)}</p></main><script src="/_fs-ch-1T1wmsGaOgGaSxcX/script.js"></script></body></html>`;
    const n = fakeNet({ fallback: html(challenge) });
    const [f] = await checkUrls(
      [{ url: "https://www.khanacademy.org/computing/computer-programming", linkedAt: new Date("2020-01-01T00:00:00Z") }],
      {},
      n.ports,
    );
    expect(f!.verdict).toBe("unknown");
    expect(n.cdxQueries.filter((q) => q.options.nearDate !== undefined)).toEqual([]);
  });

  it.each(["https://archive.is/Ab3dE", "https://archive.today/Ab3dE", "https://archive.ph/Ab3dE"])(
    "the archive.today captcha page at %s is unknown",
    async (url) => {
      const host = new URL(url).hostname;
      const captcha = `<!doctype html><html><head><title>${host}</title></head><body><center><h2>One more step</h2><p>Please complete the security check to access ${host}</p><form id="captcha" action="/submitid" method="post"><div class="g-recaptcha" data-sitekey="6Lc"></div><input type="submit" value="Submit"></form></center></body></html>`;
      const n = fakeNet({ fallback: html(captcha) });
      expect((await checkUrl(url, {}, n.ports)).verdict).toBe("unknown");
    },
  );

  it("control: a page with a newsletter captcha and real content is not a challenge", async () => {
    const body = `<!doctype html><html><head><title>Release notes</title></head><body><main><h1>Release notes</h1><p>${page("notes", 120).replace(/<[^>]+>/g, " ")}</p><form><div class="g-recaptcha" data-sitekey="6Lc"></div></form></main></body></html>`;
    const n = net({ "https://acme.dev/notes": html(body) });
    expect(verdictOf(await checkUrl("https://acme.dev/notes", {}, n.ports))).toBe("alive/ok");
  });

  it.each(["How CAPTCHA works", "One more step towards reproducible builds", "Security check for your house"])(
    "control: a long article titled %s is checked as usual",
    async (title) => {
      const url = "https://blog.acme.dev/posts/article";
      const n = net({ [url]: html(page("article", 400, title)) });
      expect(verdictOf(await checkUrl(url, {}, n.ports))).toBe("alive/ok");
    },
  );
});

describe("Accept header", () => {
  const seen: Array<{ url: string; accept: string | undefined }> = [];
  const record = (route: Route) => (url: string, options: HttpRequestOptions): Route => {
    seen.push({ url, accept: options.headers?.Accept });
    return route;
  };

  it("is browser-like", () => {
    expect(BROWSER_ACCEPT).toMatch(/^text\/html,application\/xhtml\+xml/);
    expect(BROWSER_ACCEPT).toContain("*/*");
  });

  it("is sent with the link check and the soft-404 probe", async () => {
    seen.length = 0;
    const crate = "https://crates.io/crates/serde";
    const n = fakeNet({
      routes: {
        [crate]: (url, options) => {
          seen.push({ url, accept: options.headers?.Accept });
          return options.headers?.Accept?.includes("text/html") ? html(page("serde")) : NOT_FOUND;
        },
      },
      fallback: record(NOT_FOUND),
    });
    expect(verdictOf(await checkUrl(crate, {}, n.ports))).toBe("alive/ok");
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const s of seen) expect(s.accept, s.url).toBe(BROWSER_ACCEPT);
  });

  it("is sent with the séance's own live page fetch", async () => {
    seen.length = 0;
    const url = "https://acme.dev/post";
    const n = fakeNet({ routes: { [url]: record(html(page("post"))) } });
    await runSeance(url, new Date("2021-01-01T00:00:00Z"), n.ports, {});
    expect(seen).toEqual([{ url, accept: BROWSER_ACCEPT }]);
  });
});

describe("scan root", () => {
  it("scan.ts does not hand process.cwd() to a traced path call", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "../src/scan.ts"), "utf8");
    expect(source).not.toMatch(/path\.resolve\(\s*runtime\.rootDir \?\? process\.cwd\(\)\s*\)/);
    for (const m of source.matchAll(/process\.cwd\(\)/g)) {
      expect(source.slice(Math.max(0, m.index - 80), m.index)).toMatch(/path\.resolve\(\/\* turbopackIgnore: true \*\/ /);
    }
  });

  it("without rootDir, files are still read relative to the working directory", async () => {
    const read: string[] = [];
    const n = fakeNet({ fallback: NOT_FOUND });
    const result = await scan(["docs/a.md"], { seance: { enabled: false } }, n.ports, {
      readFile: async (p) => {
        read.push(p);
        return Buffer.from("[x](https://acme.dev/x)\n");
      },
    });
    expect(read).toEqual([path.resolve(process.cwd(), "docs/a.md")]);
    expect(result.findings[0]!.occurrences[0]!.file).toBe("docs/a.md");
  });
});
