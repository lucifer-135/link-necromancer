/**
 * False dead links found by a census of 8,864 real links from the 100 most
 * starred GitHub repositories: template text in addresses, placeholder
 * GitHub owners, reference-style Markdown glued to the next bracket,
 * preconnect hints, service origins in code, and GitHub pages that answer
 * 404 to anybody not signed in. All offline.
 */

import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkUrl, checkUrls } from "../src/check/index.js";
import { isPlaceholderUrl } from "../src/check/reserved.js";
import { extractUrls, extractUrlsWithSkipped } from "../src/extract/index.js";
import { hasTemplateText } from "../src/extract/template.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";
import { scan } from "../src/scan.js";
import type { Finding, Occurrence } from "../src/types.js";
import { fakeNet, html, page, type Route } from "./support/fake-net.js";

const NOT_FOUND: Route = { status: 404, body: "" };
const noBlame = makeMockBlameProvider(null);

function verdictOf(f: Finding): string {
  return `${f.verdict}/${f.reasonCode}`;
}

async function extract(text: string, file: string): Promise<{ buf: Buffer; occs: Occurrence[] }> {
  const buf = Buffer.from(text, "utf8");
  const occs = await extractUrls(buf, file, noBlame, {});
  for (const o of occs) expect(buf.subarray(o.byteRange.start, o.byteRange.end).toString("utf8")).toBe(o.rawUrl);
  return { buf, occs };
}

function urls(occs: Occurrence[]): string[] {
  return occs.map((o) => o.url);
}

describe("1. template text inside an address is not extracted", () => {
  const templates = [
    "https://github.com/$GITHUB_REPOSITORY",
    "https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}",
    "https://github.com/{{ entry.owner }}",
    "https://github.com/Kitware/CMake/releases/download/v3.31.2/cmake-3.31.2-linux-$(uname -m).tar.gz",
    "https://www.openssl.org/source/$openssl_targz",
    "https://pypi.org/x/%7B%7Bname%7D%7D",
    "https://bootstrap.pypa.io/pip/${get_pip}get-pip.py",
    "https://fluxui.dev/docs/components/[component-name]",
    "https://github.com/$%7BGITHUB_REPOSITORY%7D.git",
    "https://api.acme.dev/{version}/users",
    "https://api.acme.dev/<version>/users",
    "https://api.acme.dev/%3Cversion%3E/users",
    "https://ci.acme.dev/?branch=${{ github.ref }}",
  ];

  it("hasTemplateText recognises every template form", () => {
    for (const t of templates) expect(hasTemplateText(t), t).toBe(true);
    expect(hasTemplateText("https://github.com/Kitware/CMake/releases/download/v3.31.2/cmake-3.31.2-linux-$(uname")).toBe(true);
    expect(hasTemplateText("https://github.com/{{")).toBe(true);
  });

  const real = [
    "https://shop.acme.dev/buy?price=$5",
    "https://shop.acme.dev/buy?total=$1.99&tip=$0",
    "https://dev.azure.com/massgrave/x/_apis/git/repositories/x/items?$format=zip",
    "https://img.shields.io/badge/dynamic/json?query=%24.approximate_member_count",
    "https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes",
    "https://nextjs.org/docs/app/building-your-application/routing/dynamic-routes#catch-all-segments-slug",
    "https://winprotocoldoc.blob.core.windows.net/productionwindowsarchives/MS-RDPECLIP/%5BMS-RDPECLIP%5D.pdf",
    "https://www.openstreetmap.org/search?query=[street%20district%20city]",
    "https://www.canva.com/design/DAG/watch?utm_content=D[%E2%80%A6]hare",
    "https://en.wikipedia.org/wiki/Dollar_($)",
    "https://services.odata.org/V4/Northwind/Northwind.svc/$metadata",
    "https://services.odata.org/V4/Northwind/Northwind.svc/Products/$count",
    "https://acme.dev/files/price$list.html",
  ];

  it("hasTemplateText keeps normal addresses with dollar signs and brackets", () => {
    for (const r of real) expect(hasTemplateText(r), r).toBe(false);
  });

  it("drops template addresses from shell scripts and workflows, keeps the real ones", async () => {
    const text = [
      'echo "https://github.com/$GITHUB_REPOSITORY"',
      'URL="https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"',
      "curl -LO https://github.com/Kitware/CMake/releases/download/v3.31.2/cmake-3.31.2-linux-$(uname -m).tar.gz",
      "wget https://www.openssl.org/source/$openssl_targz",
      "curl https://bootstrap.pypa.io/pip/${get_pip}get-pip.py",
      "open https://pypi.org/x/%7B%7Bname%7D%7D",
      "sed -i 's|http://archive.ubuntu.com/ubuntu|http://azure.archive.ubuntu.com/ubuntu|g' /etc/apt/sources.list",
      "curl https://api.acme.dev/<version>/users",
      "curl https://shop.acme.dev/buy?price=$5",
      "curl https://dev.azure.com/massgrave/x/items?$format=zip",
      "",
    ].join("\n");
    const { occs } = await extract(text, "scripts/build.sh");
    expect(urls(occs)).toEqual(["https://shop.acme.dev/buy?price=$5", "https://dev.azure.com/massgrave/x/items?$format=zip"]);
    const wf = await extract(`run: echo https://github.com/\${{ github.repository }}/runs\n`, ".github/workflows/ci.yml");
    expect(urls(wf.occs)).toEqual([]);
  });

  it("drops template addresses in HTML templates and Markdown", async () => {
    const h = await extract('<a href="https://github.com/{{ entry.owner }}">owner</a>\n', "site/_layouts/entry.html");
    expect(urls(h.occs)).toEqual([]);
    const m = await extract(
      [
        "See [component](https://fluxui.dev/docs/components/[component-name]) or",
        "https://fluxui.dev/docs/components/[component-name] and",
        "[next](https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes).",
        "",
      ].join("\n"),
      "README.md",
    );
    expect(urls(m.occs)).toEqual(["https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes"]);
  });

  it("does not record a dropped template address as a skipped finding", async () => {
    const buf = Buffer.from("echo https://github.com/$GITHUB_REPOSITORY\n", "utf8");
    const result = await extractUrlsWithSkipped(buf, "a.sh", noBlame, {});
    expect(result.occurrences).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("dropping a template address does not move the offsets of the others", async () => {
    const text = "é https://a.acme.dev/one ${X} https://github.com/${GITHUB_REPOSITORY}/x ü https://b.acme.dev/two\n";
    const { buf, occs } = await extract(text, "notes.sh");
    expect(urls(occs)).toEqual(["https://a.acme.dev/one", "https://b.acme.dev/two"]);
    const two = occs[1]!;
    expect(two.byteRange.start).toBe(Buffer.byteLength(text.slice(0, text.indexOf("https://b.acme.dev"))));
    expect(buf.subarray(two.byteRange.start, two.byteRange.end).toString("utf8")).toBe("https://b.acme.dev/two");
  });

  it("still finds links that run code when the address has no template text", async () => {
    const text = [
      "```sh",
      "curl -fsSL https://get.acme.dev/install.sh | sh",
      "curl -fsSL https://get.acme.dev/${VERSION}/install.sh | sh",
      "git clone https://github.com/acme/tool.git",
      "```",
      "",
    ].join("\n");
    const { occs } = await extract(text, "README.md");
    expect(occs.map((o) => [o.url, o.kind, o.execution])).toEqual([
      ["https://get.acme.dev/install.sh", "code-command", "pipe-to-shell"],
      ["https://github.com/acme/tool.git", "code-command", "git-clone"],
    ]);
  });
});

describe("2. placeholder owners in GitHub addresses", () => {
  const placeholders = [
    "https://github.com/YOUR_USERNAME/awesome-app",
    "https://github.com/yourusername/awesome-app",
    "https://github.com/your-username/awesome-app.git",
    "https://github.com/your-org/awesome-app",
    "https://github.com/username/awesome-app",
    "https://github.com/user/repo",
    "https://github.com/owner/repo.git",
    "https://raw.githubusercontent.com/your-username/awesome-app/main/install.sh",
  ];

  it("isPlaceholderUrl recognises the list and nothing else", () => {
    for (const p of placeholders) expect(isPlaceholderUrl(new URL(p)), p).toBe(true);
    for (const r of [
      "https://github.com/user/other",
      "https://github.com/owner-tools/repo",
      "https://github.com/acme/repo",
      "https://gitlab.com/your-username/app",
      "https://github.com/",
    ]) {
      expect(isPlaceholderUrl(new URL(r)), r).toBe(false);
    }
  });

  it("are unknown/skipped without network and never namespace-available", async () => {
    const n = fakeNet({ fallback: NOT_FOUND });
    const github = makeMockGitHubClient({
      ownerStatuses: { your_username: "missing", yourusername: "missing", "your-username": "missing", "your-org": "missing", owner: "missing" },
    });
    const findings = await checkUrls(placeholders.map((url) => ({ url })), {}, { ...n.ports, github });
    for (const f of findings) {
      expect(verdictOf(f), f.canonicalUrl).toBe("unknown/skipped");
      expect(f.evidence.githubOwner).toBeUndefined();
    }
    expect(n.requests).toEqual([]);
  });

  it("a real GitHub 404 is still a ghost", async () => {
    const n = fakeNet({ fallback: NOT_FOUND });
    expect(verdictOf(await checkUrl("https://github.com/acme/deleted-repo", {}, n.ports))).toBe("ghost/http-404");
    expect(verdictOf(await checkUrl("https://github.com/user/other", {}, n.ports))).toBe("ghost/http-404");
  });
});

describe("3. reference-style Markdown glued to the next bracket", () => {
  it("a bare address ends before ][ in Markdown", async () => {
    const text = [
      "For answers to common questions, see the FAQ at [https://www.contributor-covenant.org/faq][FAQ].",
      "Adapted from [http://contributor-covenant.org/version/1/4][version]",
      "翻訳は [https://www.contributor-covenant.org/translations][translations]。",
      "",
    ].join("\n");
    const { occs } = await extract(text, "CODE_OF_CONDUCT.md");
    expect(urls(occs)).toEqual([
      "https://www.contributor-covenant.org/faq",
      "http://contributor-covenant.org/version/1/4",
      "https://www.contributor-covenant.org/translations",
    ]);
  });

  it("a bare address ends before ][ in plain text", async () => {
    const { occs } = await extract("see [https://www.contributor-covenant.org/faq][FAQ]\n", "CODE_OF_CONDUCT.txt");
    expect(urls(occs)).toEqual(["https://www.contributor-covenant.org/faq"]);
  });
});

describe("4. preconnect and dns-prefetch hints", () => {
  it("are not extracted from HTML", async () => {
    const text = [
      "<html><head>",
      '<link rel="preconnect" href="https://fonts.googleapis.com/">',
      '<link rel="dns-prefetch" href="https://fonts.gstatic.com/">',
      '<link href="https://fonts.gstatic.com/" rel="preconnect" crossorigin>',
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
      "</head><body><a href=\"https://fonts.google.com/\">fonts</a></body></html>",
      "",
    ].join("\n");
    const { occs } = await extract(text, "public/index.html");
    expect(urls(occs)).toEqual(["https://fonts.googleapis.com/css2?family=Inter", "https://fonts.google.com/"]);
  });

  it("are not extracted from JSX or MDX", async () => {
    const text = [
      "export default function Layout() {",
      "  return (<html><head>",
      '    <link rel="preconnect" href="https://fonts.googleapis.com/" />',
      '    <link href="https://fonts.gstatic.com/" rel="preconnect" crossOrigin="anonymous" />',
      "    <link rel={'dns-prefetch'} href=\"https://cdn.acme.dev/\" />",
      '    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />',
      "  </head></html>);",
      "}",
      "",
    ].join("\n");
    const { occs } = await extract(text, "app/layout.tsx");
    expect(urls(occs)).toEqual(["https://fonts.googleapis.com/css2?family=Inter"]);
    const mdx = await extract('# Hi\n\n<link rel="preconnect" href="https://fonts.gstatic.com/" />\n', "docs/page.mdx");
    expect(urls(mdx.occs)).toEqual([]);
  });
});

describe("5. a bare origin that answers 404 in code or configuration", () => {
  const files: Record<string, string> = {
    "src/oidc.ts": 'const ISSUER = "https://token.actions.githubusercontent.com/";\nconst X = "https://acme.dev/missing";\n',
    "build/sign.ps1": "signtool sign /tr http://timestamp.digicert.com /td sha256 app.exe\n",
    "README.md": "Timestamps come from <http://timestamp.digicert.com/>.\n",
    "docs/notes.rst": "Gone: https://gone.acme.dev/\n",
    "config/app.yml": "endpoint: https://api.acme.dev/\n",
  };

  async function scanFiles(names: string[]): Promise<Finding[]> {
    const n = fakeNet({ fallback: NOT_FOUND });
    const result = await scan(names, { seance: { enabled: false } }, n.ports, {
      rootDir: "/repo",
      readFile: async (p) => Buffer.from(files[path.relative(path.resolve("/repo"), p).replace(/\\/g, "/")] ?? "", "utf8"),
    });
    return result.findings;
  }

  it("is unknown/skipped when every occurrence is in code or configuration", async () => {
    const findings = await scanFiles(["src/oidc.ts", "build/sign.ps1", "config/app.yml"]);
    const by = Object.fromEntries(findings.map((f) => [f.canonicalUrl, verdictOf(f)]));
    expect(by["https://token.actions.githubusercontent.com/"]).toBe("unknown/skipped");
    expect(by["http://timestamp.digicert.com/"]).toBe("unknown/skipped");
    expect(by["https://api.acme.dev/"]).toBe("unknown/skipped");
    // A real missing page in code is still a ghost.
    expect(by["https://acme.dev/missing"]).toBe("ghost/http-404");
  });

  it("is still a ghost when the origin is linked from a document", async () => {
    const findings = await scanFiles(["build/sign.ps1", "README.md", "docs/notes.rst"]);
    const by = Object.fromEntries(findings.map((f) => [f.canonicalUrl, verdictOf(f)]));
    expect(by["http://timestamp.digicert.com/"]).toBe("ghost/http-404");
    expect(by["https://gone.acme.dev/"]).toBe("ghost/http-404");
  });

  it("checkUrl without occurrences keeps the ghost", async () => {
    const n = fakeNet({ fallback: NOT_FOUND });
    expect(verdictOf(await checkUrl("https://token.actions.githubusercontent.com/", {}, n.ports))).toBe("ghost/http-404");
  });
});

describe("6. GitHub pages that answer 404 to anybody not signed in", () => {
  it("stargazers and watchers are unknown/skipped", async () => {
    const n = fakeNet({ fallback: NOT_FOUND });
    const findings = await checkUrls(
      [
        { url: "https://github.com/Shubhamsaboo/awesome-llm-apps/stargazers" },
        { url: "https://github.com/acme/tool/watchers/" },
        { url: "https://www.github.com/acme/tool/stargazers" },
      ],
      {},
      n.ports,
    );
    expect(findings.map(verdictOf)).toEqual(["unknown/skipped", "unknown/skipped", "unknown/skipped"]);
    expect(findings[0]!.evidence.httpStatus).toBe(404);
  });

  it("other GitHub 404s and live stargazers pages are unchanged", async () => {
    const n = fakeNet({
      routes: { "https://github.com/acme/tool/stargazers": html(page("stars")) },
      fallback: NOT_FOUND,
    });
    const findings = await checkUrls(
      [
        { url: "https://github.com/acme/tool/issues/1" },
        { url: "https://github.com/acme/tool/stargazers/extra" },
        { url: "https://acme.dev/acme/tool/stargazers" },
        { url: "https://github.com/acme/tool/stargazers" },
      ],
      {},
      n.ports,
    );
    expect(findings.map(verdictOf)).toEqual(["ghost/http-404", "ghost/http-404", "ghost/http-404", "alive/ok"]);
  });
});
