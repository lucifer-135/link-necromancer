/**
 * The sign-in, consent and challenge exceptions of Requirements 5.22 to
 * 5.24: what a redirect onto such a page gives, and the pages that look
 * like walls but are not. All offline through the URL-routed fake network
 * and the recorded scenarios.
 */

import { describe, expect, it } from "vitest";
import { checkUrl } from "../src/check/index.js";
import { documentWall, finalPageWall, wallUrlKind } from "../src/check/soft-404.js";
import { parseDocument } from "../src/seance/readability.js";
import type { Finding } from "../src/types.js";
import { loadScenarios, type Scenario } from "./integration/support/fixture-net.js";
import { runScenario } from "./integration/support/run-scenario.js";
import { fakeNet, html, page, redirect, type Route, type RouteValue } from "./support/fake-net.js";

const NOT_FOUND: Route = { status: 404, body: "" };

function net(routes: Record<string, RouteValue>) {
  return fakeNet({ routes, fallback: NOT_FOUND });
}

function verdictOf(f: Finding): string {
  return `${f.verdict}/${f.reasonCode}`;
}

/** Visible words for page bodies: `count` distinct words built from `seed`. */
function words(seed: string, count: number): string {
  return Array.from({ length: count }, (_, i) => `${seed}${i}`).join(" ");
}

const SIGN_IN = `<!doctype html><html><head><title>Sign in</title></head><body><form><input name="u"><input type="password" name="p"><a href="/recover">Can't find your account?</a></form></body></html>`;

describe("a redirect that ends on a sign-in or consent page is unknown/skipped", () => {
  it("Google Docs sending the link to accounts.google.com", async () => {
    const from = "https://docs.google.com/document/d/1AbCdEfGh/edit";
    const to = "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fdocs.google.com%2Fdocument%2Fd%2F1AbCdEfGh%2Fedit";
    const n = net({ [from]: redirect(302, to), [to]: html(SIGN_IN) });
    const f = await checkUrl(from, {}, n.ports);
    expect(verdictOf(f)).toBe("unknown/skipped");
    expect(f.confidence).toBe(0);
  });

  it.each([
    ["https://ollama.com/settings", "https://signin.ollama.com/?client_id=abc&redirect_uri=x"],
    ["https://dashboard.ngrok.com/get-started/your-authtoken", "https://login.ngrok.com/?error=login_required"],
  ])("%s", async (from, to) => {
    const n = net({ [from]: redirect(302, to), [to]: html(SIGN_IN) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("unknown/skipped");
  });

  it("a sign-in page found by its document only", async () => {
    const from = "https://vendor.dev/account/billing";
    const n = net({ [from]: redirect(302, "https://vendor.dev/"), "https://vendor.dev/": html(SIGN_IN) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("unknown/skipped");
  });

  it("a cookie consent page", async () => {
    const from = "https://www.video.dev/watch?v=abc";
    const to = "https://consent.video.dev/ml?continue=https%3A%2F%2Fwww.video.dev%2Fwatch%3Fv%3Dabc";
    const n = net({ [from]: redirect(302, to), [to]: html(page("consent", 30, "Before you continue")) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("unknown/skipped");
  });

  it("an http → https upgrade on the same host is still wanderer/https-upgrade", async () => {
    const from = "http://vendor.dev/account";
    const to = "https://vendor.dev/account";
    const n = net({ [from]: redirect(301, to), [to]: html(SIGN_IN) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("wanderer/https-upgrade");
  });

  it.each([
    ["https://vendor.dev/login", "https://vendor.dev/login/"],
    ["https://vendor.dev/users/sign_in", "https://vendor.dev/users/sign_in?locale=en"],
  ])("a link to a sign-in page on purpose stays alive: %s", async (from, to) => {
    const n = net({ [from]: redirect(302, to), [to]: html(SIGN_IN) });
    expect(verdictOf(await checkUrl(from, {}, n.ports))).toBe("alive/ok");
  });
});

describe("title wording alone does not make a content page a wall", () => {
  const scenario = (): Scenario => {
    const s = loadScenarios().find((x) => x.name === "vampire-page-hijacked");
    if (s === undefined) throw new Error("missing scenario vampire-page-hijacked");
    return s;
  };

  /** The hijack scenario with the home page body changed by `edit`. */
  function hijacked(edit: (body: string) => string): Scenario {
    const s = scenario();
    return {
      ...s,
      http: (s.http ?? []).map((r) =>
        r.url === "https://blog.vampire-page-hijacked.alt/" && r.body !== undefined ? { ...r, body: edit(r.body) } : r,
      ),
    };
  }

  it.each([
    ["a Login & Daftar title", (b: string) => b.replace(/<title>[^<]*<\/title>/, "<title>Situs Slot Gacor – Login &amp; Daftar</title>")],
    [
      "a login form",
      (b: string) => b.replace("<main>", `<main><form action="/masuk"><input name="user"><input type="password" name="pass"><button>Login</button></form>`),
    ],
  ])("a hijacked spam home page with %s is still vampire/page-hijacked", async (_label, edit) => {
    const run = await runScenario(hijacked(edit));
    try {
      expect(verdictOf(run.finding)).toBe("vampire/page-hijacked");
      expect(run.finding.confidence).toBe(0.9);
      const codes = run.finding.candidates.map((c) => c.reasonCode);
      expect(codes).toContain("redirect-to-root");
      expect(codes).toContain("permanent-redirect");
    } finally {
      await run.net.close();
    }
  });

  it("a same-domain 301 to an article titled Using HTTP cookies is wanderer/permanent-redirect", async () => {
    const from = "https://developer.acme.dev/docs/Web/HTTP/Cookies";
    const to = "https://developer.acme.dev/en-US/docs/Web/HTTP/Guides/Cookies";
    const n = net({ [from]: redirect(301, to), [to]: html(page("cookies", 400, "Using HTTP cookies")) });
    const f = await checkUrl(from, {}, n.ports);
    expect(verdictOf(f)).toBe("wanderer/permanent-redirect");
    expect(f.confidence).toBe(0.9);
  });

  it.each(["Sign in with SSH keys", "Cookie policy", "Log in to the build server"])(
    "documentWall ignores a %s title on a page with much text",
    (title) => {
      expect(documentWall(parseDocument(page("article", 400, title)), "https://docs.acme.dev/a")).toBeUndefined();
    },
  );

  it("control: the same titles on a short page are still walls", () => {
    expect(documentWall(parseDocument(page("x", 20, "Sign in to Acme")), "https://acme.dev/a")).toBe("login");
    expect(documentWall(parseDocument(page("x", 20, "Before you continue")), "https://acme.dev/a")).toBe("consent");
  });
});

describe("Cloudflare Turnstile on an ordinary page is not a bot challenge", () => {
  const TURNSTILE = `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
  const article = (extra: string): string =>
    `<!doctype html><html><head><title>Release notes</title>${extra}</head><body><main><h1 id="intro">Release notes</h1><p>${words("note", 300)}</p><form><div class="cf-turnstile" data-sitekey="0x4AAA"></div><textarea name="comment"></textarea></form></main></body></html>`;

  it("documentWall does not call it a challenge", () => {
    expect(documentWall(parseDocument(article(TURNSTILE)), "https://blog.acme.dev/notes")).toBeUndefined();
  });

  it("control: Cloudflare's challenge platform script still counts on any page", () => {
    const managed = article(`<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=8a"></script>`);
    expect(documentWall(parseDocument(managed), "https://blog.acme.dev/notes")).toBe("challenge");
  });

  it("a missing #fragment on such a page is zombie/fragment-missing", async () => {
    const url = "https://blog.acme.dev/notes";
    const n = net({ [url]: html(article(TURNSTILE)) });
    expect(verdictOf(await checkUrl(`${url}#install`, {}, n.ports))).toBe("zombie/fragment-missing");
  });

  it("control: a Turnstile interstitial with little text is still a challenge", () => {
    const interstitial = `<!doctype html><html><head><title>acme.dev</title>${TURNSTILE}</head><body><p>Please wait while we check your connection.</p><div class="cf-turnstile" data-sitekey="0x4AAA"></div></body></html>`;
    expect(finalPageWall(interstitial, "https://acme.dev/x", false)).toBe("challenge");
  });
});

describe("a sign-in word the redirect did not introduce", () => {
  it.each([
    ["https://github.com/old-org/oauth2", "https://github.com/new-org/oauth2"],
    ["https://github.com/apereo/cas", "https://github.com/apereo-archive/cas"],
    ["https://github.com/acme/login", "https://github.com/acme-labs/login"],
    ["https://github.com/acme/sso", "https://github.com/acme-labs/sso"],
    ["https://auth.acme.dev/docs/old-guide", "https://auth.acme.dev/docs/guide"],
  ])("%s → %s is wanderer/permanent-redirect", async (from, to) => {
    const n = net({ [from]: redirect(301, to), [to]: html(page("repo", 120)) });
    const f = await checkUrl(from, {}, n.ports);
    expect(verdictOf(f)).toBe("wanderer/permanent-redirect");
    expect(f.confidence).toBe(0.9);
  });

  it("wallUrlKind ignores segments and host labels the original URL already had", () => {
    expect(wallUrlKind("https://github.com/new-org/oauth2", "https://github.com/old-org/oauth2")).toBeUndefined();
    expect(wallUrlKind("https://auth.acme.dev/docs/guide", "https://auth.acme.dev/docs/old")).toBeUndefined();
    expect(wallUrlKind("https://github.com/login?return_to=x", "https://github.com/settings/tokens")).toBe("login");
    expect(wallUrlKind("https://accounts.acme.dev/", "https://app.acme.dev/x")).toBe("login");
  });
});

describe("a password field in the page chrome does not hide a soft-404", () => {
  const FORUM = `<!doctype html><html><head><title>Acme Forum</title></head><body><header><nav>Acme Forum Latest Categories Top Users Groups</nav><form action="/session" method="post"><input name="login" placeholder="Username"><input type="password" name="password"><button>Log in</button></form></header><main><h1>Sorry, this topic doesn't exist</h1><p>It may have been deleted, moved or made private. Browse the latest topics or search the forum for what you were looking for.</p></main><footer>Acme Forum Terms of service Privacy policy Contact the moderators</footer></body></html>`;

  it("a deleted forum topic with a header login box is zombie/soft-404", async () => {
    const n = fakeNet({ fallback: html(FORUM) });
    const f = await checkUrl("https://forum.acme.dev/t/old-topic/123", {}, n.ports);
    expect(verdictOf(f)).toBe("zombie/soft-404");
    expect(f.confidence).toBe(0.85);
  });

  it("reads a typographic apostrophe as the plain one", async () => {
    const n = fakeNet({ fallback: html(FORUM.replaceAll("doesn't", "doesn’t")) });
    expect(verdictOf(await checkUrl("https://forum.acme.dev/t/old-topic/123", {}, n.ports))).toBe("zombie/soft-404");
  });

  it("control: a sign-in wall that every path answers with gives no soft-404", async () => {
    const wall = SIGN_IN.replace("</form>", `</form><p>${words("acme", 30)}</p>`);
    const n = fakeNet({ fallback: html(wall) });
    expect(verdictOf(await checkUrl("https://intranet.acme.dev/wiki/page", {}, n.ports))).toBe("alive/ok");
  });
});
