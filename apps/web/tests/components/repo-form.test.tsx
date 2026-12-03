import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RepoFormView, repoUrlFor, submitRepoUrl } from "../../components/RepoForm";

const SCANS_OFF = "Scans are off on this server. You can still open the demo scan.";
const DEMO = "/scan/octocat/haunted-docs";

function attr(html: string, tag: string, name: string): string | undefined {
  const el = html.match(new RegExp(`<${tag}\\b[^>]*>`))?.[0] ?? "";
  return el.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

const noop = () => undefined;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("submitRepoUrl", () => {
  it.each([
    ["https://github.com/octocat/docs", "/scan/octocat/docs"],
    ["http://www.github.com/octocat/docs.git", "/scan/octocat/docs"],
    ["  https://github.com/octocat/docs/tree/main/x  ", "/scan/octocat/docs"],
  ])("navigates %s to %s", (input, path) => {
    const navigate = vi.fn();
    expect(submitRepoUrl(input, navigate)).toEqual({ ok: true, path });
    expect(navigate).toHaveBeenCalledWith(path);
  });

  it("encodes owner and repo in the path", () => {
    const navigate = vi.fn();
    submitRepoUrl("https://github.com/octocat/my.repo_1", navigate);
    expect(navigate).toHaveBeenCalledWith("/scan/octocat/my.repo_1");
  });

  it.each(["", "octocat/docs", "https://gitlab.com/octocat/docs", "https://gist.github.com/octocat/1", "javascript:alert(1)"])(
    "keeps the user on the page for %j and sends no request",
    (input) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      const navigate = vi.fn();
      const result = submitRepoUrl(input, navigate);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toBe("Enter a GitHub repository URL like https://github.com/octocat/Hello-World.");
      expect(navigate).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});

describe("RepoFormView", () => {
  it("labels the field and offers Scan", () => {
    const html = renderToStaticMarkup(<RepoFormView value="" scansEnabled onChange={noop} onSubmit={noop} />);
    const inputId = attr(html, "input", "id");
    expect(inputId).toBeTruthy();
    expect(attr(html, "label", "for")).toBe(inputId);
    expect(html).toContain(">GitHub repository URL</label>");
    expect(attr(html, "input", "type")).toBe("url");
    expect(attr(html, "input", "name")).toBe("repoUrl");
    expect(attr(html, "input", "aria-invalid")).toBeUndefined();
    expect(attr(html, "input", "aria-describedby")).toBeUndefined();
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Scan<\/button>/);
    expect(attr(html, "button", "disabled")).toBeUndefined();
  });

  it("ties an inline error to the field with aria-describedby", () => {
    const html = renderToStaticMarkup(
      <RepoFormView value="octocat/docs" error="Enter a GitHub repository URL like https://github.com/octocat/Hello-World." scansEnabled onChange={noop} onSubmit={noop} />,
    );
    const describedBy = attr(html, "input", "aria-describedby") ?? "";
    expect(describedBy).not.toBe("");
    expect(attr(html, "input", "aria-invalid")).toBe("true");
    const errorEl = html.match(new RegExp(`<p[^>]*id="${describedBy}"[^>]*>([^<]*)</p>`));
    expect(errorEl?.[1]).toBe("Enter a GitHub repository URL like https://github.com/octocat/Hello-World.");
  });

  it("disables Scan and shows the server-config message when scans are off", () => {
    const html = renderToStaticMarkup(
      <RepoFormView value="" scansEnabled={false} message={SCANS_OFF} onChange={noop} onSubmit={noop} />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Scan<\/button>/);
    const describedBy = attr(html, "button", "aria-describedby") ?? "";
    expect(html).toMatch(new RegExp(`<p[^>]*id="${describedBy}"[^>]*>${SCANS_OFF.replace(/\./g, "\\.")}</p>`));
    expect(attr(html, "input", "aria-describedby")).toBe(describedBy);
  });

  it("keeps the submitted value as text, escaped", () => {
    const html = renderToStaticMarkup(
      <RepoFormView value={'"><script>alert(1)</script>'} scansEnabled onChange={noop} onSubmit={noop} />,
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });

  it("uses no animation, transition, shadow or gradient classes", () => {
    const html = renderToStaticMarkup(
      <RepoFormView value="" error="x" scansEnabled={false} message={SCANS_OFF} onChange={noop} onSubmit={noop} />,
    );
    expect(html).not.toMatch(/animate-|transition|duration-|shadow|gradient|blur/);
  });
});

describe("Try it on", () => {
  const form = (scansEnabled: boolean) =>
    renderToStaticMarkup(
      <RepoFormView
        value=""
        scansEnabled={scansEnabled}
        message={scansEnabled ? undefined : SCANS_OFF}
        tryRepo="kirodotdev/Kiro"
        demoHref={DEMO}
        onChange={noop}
        onSubmit={noop}
        onTry={noop}
      />,
    );

  it("goes under the field: Try it on, one button for kirodotdev/Kiro, one link to the demo scan", () => {
    const html = form(true);
    expect(html.indexOf("Try it on")).toBeGreaterThan(html.indexOf(">Scan</button>"));
    expect(html).toMatch(/Try it on[^<]*<button type="button"[^>]*>kirodotdev\/Kiro<\/button>/);
    expect(html).toMatch(new RegExp(`<a href="${DEMO}"[^>]*>[^<]*demo scan</a>`));
    expect(html.match(/kirodotdev\/Kiro/g)).toHaveLength(1);
  });

  it("keeps Scan the only filled button: the repository button is quiet", () => {
    const buttons = [...form(true).matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    const filled = buttons.filter((b) => /\bbg-lamp\b/.test(b));
    expect(filled).toHaveLength(1);
    expect(filled[0]).toContain('type="submit"');
  });

  it("makes the button and the link at least 44 px high", () => {
    const html = form(true);
    expect(html).toMatch(/<button type="button"[^>]*class="[^"]*\bmin-h-11\b/);
    expect(html).toMatch(/<a href="\/scan[^>]*class="[^"]*\bmin-h-11\b/);
  });

  it("shows only the demo link when scans are off, and never a variable name", () => {
    const html = form(false);
    expect(html).toContain("Try it on");
    expect(html).not.toContain("kirodotdev/Kiro");
    expect(html).toContain(`href="${DEMO}"`);
    expect(html).toContain(SCANS_OFF);
    expect(html).not.toMatch(/NECRO_SERVER_SECRET|GITHUB_TOKEN/);
    expect(html).not.toMatch(/\bbg-lamp\b/);
  });

  it("shows no Try it on line when no demo link is given", () => {
    expect(renderToStaticMarkup(<RepoFormView value="" scansEnabled onChange={noop} onSubmit={noop} />)).not.toContain("Try it on");
  });

  it("turns owner/repo into the URL that fills the field, and starts the scan the way Scan does", () => {
    expect(repoUrlFor("kirodotdev/Kiro")).toBe("https://github.com/kirodotdev/Kiro");
    const navigate = vi.fn();
    expect(submitRepoUrl(repoUrlFor("kirodotdev/Kiro"), navigate)).toEqual({ ok: true, path: "/scan/kirodotdev/Kiro" });
    expect(navigate).toHaveBeenCalledWith("/scan/kirodotdev/Kiro");
  });
});
