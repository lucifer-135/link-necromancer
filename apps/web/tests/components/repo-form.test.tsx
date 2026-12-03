import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RepoFormView, submitRepoUrl } from "../../components/RepoForm";

const SCANS_OFF = "Scans are off: this server has no NECRO_SERVER_SECRET set. See apps/web/README.md.";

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
