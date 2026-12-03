/**
 * Occurrences that run code (core change C2): shell code in Markdown,
 * `<script src>` in HTML, and `uses:` in workflow files.
 */

import { describe, expect, it } from "vitest";
import { extractUrls } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import type { Occurrence } from "../src/types.js";

const noBlame = makeMockBlameProvider(null);

async function extract(text: string, file: string): Promise<{ buf: Buffer; occs: Occurrence[] }> {
  const buf = Buffer.from(text, "utf8");
  const occs = await extractUrls(buf, file, noBlame, {});
  for (const o of occs) {
    expect(buf.subarray(o.byteRange.start, o.byteRange.end).toString("utf8")).toBe(o.rawUrl);
    expect(o.nodeRange.start).toBeLessThanOrEqual(o.byteRange.start);
    expect(o.nodeRange.end).toBeGreaterThanOrEqual(o.byteRange.end);
  }
  return { buf, occs };
}

const view = (o: Occurrence): string =>
  `${o.kind} ${o.execution ?? "-"} ${o.rawUrl} -> ${o.canonicalUrl}`;

describe("Markdown code that runs code", () => {
  it("marks curl piped to a shell in a fenced shell block", async () => {
    const { occs } = await extract(
      "# Install\n\n```bash\ncurl -fsSL https://get.acme.dev/install.sh | sh\n```\n",
      "README.md",
    );
    expect(occs.map(view)).toEqual([
      "code-command pipe-to-shell https://get.acme.dev/install.sh -> https://get.acme.dev/install.sh",
    ]);
    expect(occs[0]!.line).toBe(4);
    expect(occs[0]!.linkText).toBe("");
  });

  it("reads fences with an empty or shell info string, not other languages", async () => {
    const text = [
      "```",
      "git clone https://github.com/acme/tool.git",
      "```",
      "```console",
      "$ npm install https://acme.dev/pkg.tgz",
      "```",
      "```python",
      "curl https://get.acme.dev/py | sh",
      "```",
      "",
    ].join("\n");
    const { occs } = await extract(text, "doc.md");
    expect(occs.map((o) => `${o.execution} ${o.rawUrl}`)).toEqual([
      "git-clone https://github.com/acme/tool.git",
      "package-install https://acme.dev/pkg.tgz",
    ]);
  });

  it("marks inline code and leaves code that runs nothing unextracted", async () => {
    const text =
      "Run `git clone https://github.com/acme/tool` or read `https://docs.acme.dev/x` and `curl https://acme.dev/data.json`.\n";
    const { occs } = await extract(text, "doc.md");
    expect(occs.map(view)).toEqual([
      "code-command git-clone https://github.com/acme/tool -> https://github.com/acme/tool",
    ]);
  });

  it("maps offsets inside block quotes, list items, CRLF files and after non-ASCII text", async () => {
    const text = [
      "Überblick ✓",
      "",
      "> ```sh",
      "> curl https://get.acme.dev/q.sh \\",
      ">   | bash",
      "> ```",
      "",
      "- Step:",
      "  ```powershell",
      "  iwr https://get.acme.dev/w.ps1 | iex",
      "  ```",
      "",
    ].join("\r\n");
    const { occs } = await extract(text, "doc.md");
    expect(occs.map((o) => `${o.execution} ${o.rawUrl} ${o.line}`)).toEqual([
      "pipe-to-shell https://get.acme.dev/q.sh 4",
      "pipe-to-shell https://get.acme.dev/w.ps1 10",
    ]);
  });

  it("does not report a URL twice and keeps ordinary links ordinary", async () => {
    const text = "[site](https://acme.dev/) and\n\n```sh\ncurl https://acme.dev/i.sh | sh\n```\n";
    const { occs } = await extract(text, "doc.md");
    expect(occs.map((o) => `${o.kind} ${o.execution ?? "-"}`)).toEqual([
      "inline-link -",
      "code-command pipe-to-shell",
    ]);
  });

  it("marks <script src> in raw HTML inside Markdown", async () => {
    const { occs } = await extract(
      '<script src="https://cdn.acme.dev/widget.js"></script>\n',
      "doc.md",
    );
    expect(occs.map(view)).toEqual([
      "html-src script-src https://cdn.acme.dev/widget.js -> https://cdn.acme.dev/widget.js",
    ]);
  });
});

describe("HTML <script src>", () => {
  it("marks scripts and leaves images and anchors alone", async () => {
    const text =
      '<a href="https://acme.dev/">a</a><img src="https://acme.dev/i.png"><script src="https://cdn.acme.dev/x.js"></script>';
    const { occs } = await extract(text, "index.html");
    expect(occs.map((o) => `${o.kind} ${o.execution ?? "-"}`)).toEqual([
      "html-href -",
      "html-src -",
      "html-src script-src",
    ]);
  });
});

describe("workflow uses:", () => {
  const workflow = [
    "name: ci",
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: 'acme/setup-tool/sub@main' # pinned",
    "      - uses: ./local-action",
    "      - uses: docker://alpine:3",
    "      - run: echo see https://docs.acme.dev/ci",
    "",
  ].join("\n");

  it("records the repository URL for each uses: line in .github/workflows", async () => {
    const { occs } = await extract(workflow, ".github/workflows/ci.yml");
    expect(occs.map(view)).toEqual([
      "workflow-uses workflow-uses actions/checkout@v4 -> https://github.com/actions/checkout",
      "workflow-uses workflow-uses acme/setup-tool/sub@main -> https://github.com/acme/setup-tool",
      "bare-url - https://docs.acme.dev/ci -> https://docs.acme.dev/ci",
    ]);
    expect(occs[0]!.line).toBe(7);
  });

  it("reads .yaml too, and treats other YAML files as plain text", async () => {
    expect(
      (await extract(workflow, ".github/workflows/release.yaml")).occs.filter((o) => o.execution),
    ).toHaveLength(2);
    expect((await extract(workflow, "config/ci.yml")).occs.filter((o) => o.execution)).toHaveLength(
      0,
    );
  });
});
