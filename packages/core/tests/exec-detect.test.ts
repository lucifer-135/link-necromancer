/**
 * Table tests for the code-run detector (src/exec/): one positive and one
 * near-miss case per pattern, PowerShell forms, line continuations, inline
 * code, prompts, workflow `uses:` lines and GitHub owner rules.
 */

import { describe, it, expect } from "vitest";
import { findCodeRuns, isShellInfoString } from "../src/exec/shell.js";
import { findWorkflowUses } from "../src/exec/workflow.js";
import {
  GITHUB_ROUTE_NAMES,
  githubOwnerOf,
  isValidOwner,
} from "../src/exec/github-owner.js";
import type { CodeRunMatch, ExecutionKind } from "../src/exec/types.js";

type Context = "shell-block" | "inline-code";

interface Expected {
  rawUrl: string;
  url?: string;
  execution: ExecutionKind;
}

/** Every match must point at its own text in the input. */
function checkOffsets(text: string, matches: CodeRunMatch[]): void {
  for (const m of matches) {
    expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
  }
}

function run(text: string, context: Context = "shell-block"): CodeRunMatch[] {
  const matches = findCodeRuns(text, context);
  checkOffsets(text, matches);
  return matches;
}

function simplify(matches: CodeRunMatch[]): Expected[] {
  return matches.map((m) => ({ rawUrl: m.rawUrl, url: m.url, execution: m.execution }));
}

function expectOne(text: string, expected: Expected, context: Context = "shell-block"): void {
  const got = simplify(run(text, context));
  expect(got).toEqual([{ ...expected, url: expected.url ?? expected.rawUrl }]);
}

function expectNone(text: string, context: Context = "shell-block"): void {
  expect(run(text, context)).toEqual([]);
}

describe("pipe-to-shell", () => {
  const P = "pipe-to-shell" as const;

  it.each([
    ["curl -fsSL https://get.example.dev/install.sh | sh", "https://get.example.dev/install.sh"],
    ["curl -sSf https://sh.rustup.rs | sh -s -- -y", "https://sh.rustup.rs"],
    ["wget -qO- https://get.example.dev/i.sh | sudo bash", "https://get.example.dev/i.sh"],
    ["wget -O - https://get.example.dev/i.sh | sudo -E bash -", "https://get.example.dev/i.sh"],
    ['curl "https://get.example.dev/q.sh" | zsh', "https://get.example.dev/q.sh"],
    ["curl -L 'https://get.example.dev/q.sh' | /bin/bash", "https://get.example.dev/q.sh"],
    ["curl https://get.example.dev/setup.py | python3 -", "https://get.example.dev/setup.py"],
    ["curl https://get.example.dev/a.js | node", "https://get.example.dev/a.js"],
    ["curl https://get.example.dev/a | tee log.txt | sh", "https://get.example.dev/a"],
    ["CURL https://get.example.dev/a | SH", "https://get.example.dev/a"],
  ])("matches %s", (text, rawUrl) => {
    expectOne(text, { rawUrl, execution: P });
  });

  it("matches sh -c with command substitution", () => {
    expectOne(
      '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"',
      {
        rawUrl: "https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh",
        execution: P,
      },
    );
    expectOne('sh -c "$(wget -O- https://get.example.dev/w.sh)"', {
      rawUrl: "https://get.example.dev/w.sh",
      execution: P,
    });
  });

  it("matches process substitution", () => {
    expectOne("bash <(curl -s https://get.example.dev/setup)", {
      rawUrl: "https://get.example.dev/setup",
      execution: P,
    });
  });

  it.each([
    ["iwr -useb https://get.scoop.sh | iex", "https://get.scoop.sh"],
    ["irm https://get.example.dev/install.ps1 | iex", "https://get.example.dev/install.ps1"],
    [
      "Invoke-WebRequest -Uri https://get.example.dev/a.ps1 | Invoke-Expression",
      "https://get.example.dev/a.ps1",
    ],
    ["Invoke-RestMethod https://get.example.dev/b.ps1 | iex", "https://get.example.dev/b.ps1"],
    ["iex (iwr https://get.example.dev/c.ps1)", "https://get.example.dev/c.ps1"],
    ["iex (irm 'https://get.example.dev/d.ps1')", "https://get.example.dev/d.ps1"],
    ["PS C:\\> irm https://get.example.dev/e.ps1 | iex", "https://get.example.dev/e.ps1"],
  ])("matches PowerShell form %s", (text, rawUrl) => {
    expectOne(text, { rawUrl, execution: P });
  });

  it.each([
    // Downloaded to a file, not piped.
    "curl -fsSL https://get.example.dev/install.sh -o install.sh",
    // Piped to something that is not a shell or interpreter.
    "curl https://get.example.dev/a | grep version",
    // Not a downloader.
    "echo https://get.example.dev/a | sh",
    // Substitution without -c only passes the output as a file name.
    'bash "$(curl https://get.example.dev/a)"',
    // Substitution of something that does not download.
    'bash -c "$(echo https://get.example.dev/a)"',
    // A comment.
    "# curl https://get.example.dev/a | sh",
    // Prose in a block: the command word is not first.
    "Then run curl https://get.example.dev/a | sh to install.",
    // No scheme.
    "curl example.com/install.sh | sh",
    // The URL is built at run time.
    "curl https://get.example.dev/$(uname)/install.sh | sh",
    "curl https://get.example.dev/${ARCH}.sh | sh",
    // iex of something that does not download.
    "iex (Get-Content https://get.example.dev/a.ps1)",
    // Pipe before the download.
    "sh | curl https://get.example.dev/a",
    // The interpreter runs its own code and reads the download as data.
    "curl https://api.example.dev/data | python3 -m json.tool",
    "curl https://api.example.dev/data | node -e 'process.stdin.pipe(process.stdout)'",
    "curl https://api.example.dev/data | perl -ne 'print'",
    "curl https://api.example.dev/data | bash ./filter.sh",
    "curl https://api.example.dev/data | sh -c 'cat > out.txt'",
  ])("does not match %s", (text) => {
    expectNone(text);
  });
});

describe("git-clone", () => {
  const G = "git-clone" as const;

  it.each([
    ["git clone https://github.com/octo/repo.git", "https://github.com/octo/repo.git"],
    ["git clone --depth 1 https://github.com/octo/repo", "https://github.com/octo/repo"],
    ["git -c core.autocrlf=false clone https://gitlab.com/o/r.git", "https://gitlab.com/o/r.git"],
    ["git submodule add https://github.com/octo/lib vendor/lib", "https://github.com/octo/lib"],
  ])("matches %s", (text, rawUrl) => {
    expectOne(text, { rawUrl, execution: G });
  });

  it.each([
    "git clone git@github.com:octo/repo.git",
    "echo git clone https://github.com/octo/repo",
    "git remote add origin https://github.com/octo/repo",
    "git submodule update https://github.com/octo/repo",
  ])("does not match %s", (text) => {
    expectNone(text);
  });
});

describe("package-install", () => {
  const K = "package-install" as const;

  it.each<[string, Expected]>([
    ["npm install https://cdn.example.dev/pkg-1.0.0.tgz", { rawUrl: "https://cdn.example.dev/pkg-1.0.0.tgz", execution: K }],
    ["npm i -g https://cdn.example.dev/pkg.tgz", { rawUrl: "https://cdn.example.dev/pkg.tgz", execution: K }],
    [
      "pnpm add git+https://github.com/octo/repo.git#v1.2.0",
      { rawUrl: "git+https://github.com/octo/repo.git#v1.2.0", url: "https://github.com/octo/repo.git", execution: K },
    ],
    ["yarn add github:octo/repo", { rawUrl: "github:octo/repo", url: "https://github.com/octo/repo", execution: K }],
    ["yarn global add github:octo/repo#main", { rawUrl: "github:octo/repo#main", url: "https://github.com/octo/repo", execution: K }],
    ["bun i github:octo/repo", { rawUrl: "github:octo/repo", url: "https://github.com/octo/repo", execution: K }],
    [
      "pip install git+https://github.com/octo/repo.git@v1.2#egg=repo",
      { rawUrl: "git+https://github.com/octo/repo.git@v1.2#egg=repo", url: "https://github.com/octo/repo.git", execution: K },
    ],
    ["pip3 install https://cdn.example.dev/p-1.0.tar.gz", { rawUrl: "https://cdn.example.dev/p-1.0.tar.gz", execution: K }],
    ["pipx install https://cdn.example.dev/p.whl", { rawUrl: "https://cdn.example.dev/p.whl", execution: K }],
    ["uv pip install https://cdn.example.dev/p.whl", { rawUrl: "https://cdn.example.dev/p.whl", execution: K }],
    ["cargo install --git https://github.com/octo/tool", { rawUrl: "https://github.com/octo/tool", execution: K }],
    ["cargo install --git=https://github.com/octo/tool", { rawUrl: "https://github.com/octo/tool", execution: K }],
    [
      "go install github.com/octo/tool/cmd/tool@latest",
      { rawUrl: "github.com/octo/tool/cmd/tool@latest", url: "https://github.com/octo/tool", execution: K },
    ],
    ["go get -u github.com/octo/lib", { rawUrl: "github.com/octo/lib", url: "https://github.com/octo/lib", execution: K }],
  ])("matches %s", (text, expected) => {
    expectOne(text, expected);
  });

  it.each([
    "npm install lodash",
    "npm view https://cdn.example.dev/pkg.tgz",
    "yarn add github:-bad/repo",
    "yarn add github:octo/../x",
    "pip download https://cdn.example.dev/p.whl",
    "uv install https://cdn.example.dev/p.whl",
    "cargo install https://github.com/octo/tool",
    "cargo build --git https://github.com/octo/tool",
    "go build github.com/octo/tool",
    "go install golang.org/x/tools/gopls@latest",
    "go install github.com/features/tool@latest",
  ])("does not match %s", (text) => {
    expectNone(text);
  });
});

describe("command structure", () => {
  it("splits commands on ; && || and newlines", () => {
    const text =
      "cd /tmp && curl https://a.example.dev/x | sh; git clone https://github.com/o/r || echo no\nnpm i https://b.example.dev/p.tgz";
    expect(simplify(run(text))).toEqual([
      { rawUrl: "https://a.example.dev/x", url: "https://a.example.dev/x", execution: "pipe-to-shell" },
      { rawUrl: "https://github.com/o/r", url: "https://github.com/o/r", execution: "git-clone" },
      { rawUrl: "https://b.example.dev/p.tgz", url: "https://b.example.dev/p.tgz", execution: "package-install" },
    ]);
  });

  it("does not join a pipe across a newline in a block", () => {
    expectNone("curl https://a.example.dev/x\n| sh");
  });

  it("treats a newline in inline code as a space", () => {
    expectOne("curl https://a.example.dev/x\n| sh", { rawUrl: "https://a.example.dev/x", execution: "pipe-to-shell" }, "inline-code");
  });

  it("matches inline code", () => {
    expectOne("curl -fsSL https://a.example.dev/i.sh | bash", { rawUrl: "https://a.example.dev/i.sh", execution: "pipe-to-shell" }, "inline-code");
    expectNone("curl -fsSL https://a.example.dev/i.sh", "inline-code");
  });

  it("strips shell prompts", () => {
    expectOne("$ curl https://a.example.dev/x | sh", { rawUrl: "https://a.example.dev/x", execution: "pipe-to-shell" });
    expectOne("  % git clone https://github.com/o/r", { rawUrl: "https://github.com/o/r", execution: "git-clone" });
    expectOne("PS> iwr https://a.example.dev/y | iex", { rawUrl: "https://a.example.dev/y", execution: "pipe-to-shell" });
  });

  it("skips environment assignments before the command", () => {
    expectOne("FOO=1 BAR=2 curl https://a.example.dev/x | sh", { rawUrl: "https://a.example.dev/x", execution: "pipe-to-shell" });
  });

  it("reports offsets in the original text after other lines", () => {
    const text = "echo hi\r\n\r\ncurl https://a.example.dev/x | sh\r\n";
    const [m] = run(text);
    expect(m?.start).toBe(text.indexOf("https://"));
  });
});

describe("line continuations", () => {
  it("joins bash backslash continuations", () => {
    const text = "curl -fsSL \\\n  https://a.example.dev/i.sh \\\n  | sh";
    const [m, ...rest] = run(text);
    expect(rest).toEqual([]);
    expect(m?.rawUrl).toBe("https://a.example.dev/i.sh");
    expect(m?.start).toBe(text.indexOf("https://"));
  });

  it("joins CRLF backslash continuations", () => {
    const text = "git clone \\\r\n  https://github.com/o/r";
    expect(run(text).map((m) => m.rawUrl)).toEqual(["https://github.com/o/r"]);
  });

  it("joins PowerShell backtick continuations", () => {
    const text = "Invoke-WebRequest `\n  -Uri https://a.example.dev/i.ps1 `\n  | Invoke-Expression";
    expect(run(text).map((m) => m.execution)).toEqual(["pipe-to-shell"]);
  });

  it("joins cmd caret continuations", () => {
    const text = "curl -L ^\n  https://a.example.dev/i.cmd ^\n  | cmd-not-a-shell\npip install ^\n https://a.example.dev/p.whl";
    expect(simplify(run(text))).toEqual([
      { rawUrl: "https://a.example.dev/p.whl", url: "https://a.example.dev/p.whl", execution: "package-install" },
    ]);
  });

  it("does not treat an escaped backslash as a continuation", () => {
    expectNone("curl https://a.example.dev/x \\\\\n| sh");
  });

  it("drops a URL that is split by a continuation", () => {
    expectNone("curl https://a.example.dev/\\\ni.sh | sh");
  });
});

describe("isShellInfoString", () => {
  it.each(["", "sh", "bash", "shell", "zsh", "console", "terminal", "powershell", "pwsh", "ps1", "bat", "cmd", "Bash", "sh {.copy}"])(
    "accepts %j",
    (info) => {
      expect(isShellInfoString(info)).toBe(true);
    },
  );

  it.each(["js", "python", "yaml", "text", "shellscript-ish"])("rejects %j", (info) => {
    expect(isShellInfoString(info)).toBe(false);
  });
});

describe("findWorkflowUses", () => {
  function uses(text: string): Array<{ url: string; rawUrl: string }> {
    const matches = findWorkflowUses(text);
    checkOffsets(text, matches);
    for (const m of matches) expect(m.execution).toBe("workflow-uses");
    return matches.map((m) => ({ url: m.url, rawUrl: m.rawUrl }));
  }

  it("builds the repository URL from owner/repo@ref", () => {
    expect(uses("steps:\n      - uses: actions/checkout@v4\n")).toEqual([
      { url: "https://github.com/actions/checkout", rawUrl: "actions/checkout@v4" },
    ]);
  });

  it("handles a path, quotes, comments and CRLF", () => {
    const text =
      "jobs:\r\n  call:\r\n    uses: 'octo/repo/.github/workflows/ci.yml@main'\r\n" +
      '      - uses: "octo/tools/setup@v1" # pinned\r\n' +
      "      -   uses:   octo/plain@0123abc   \r\n";
    expect(uses(text)).toEqual([
      { url: "https://github.com/octo/repo", rawUrl: "octo/repo/.github/workflows/ci.yml@main" },
      { url: "https://github.com/octo/tools", rawUrl: "octo/tools/setup@v1" },
      { url: "https://github.com/octo/plain", rawUrl: "octo/plain@0123abc" },
    ]);
  });

  it.each([
    "      - uses: ./.github/actions/local",
    "      - uses: docker://alpine:3.20",
    "      - uses: -bad/repo@v1",
    "      - uses: ${{ matrix.action }}",
    "      # - uses: actions/checkout@v4",
    "        run: echo uses: actions/checkout@v4",
    "      - uses: actions/checkout",
    "      - uses: actions@v4",
    "      - uses: features/thing@v1",
    "      - uses: octo/..@v1",
    "      - uses: octo/repo@",
  ])("skips %s", (line) => {
    expect(uses(line)).toEqual([]);
  });
});

describe("githubOwnerOf", () => {
  it.each([
    ["https://github.com/octo/repo", "octo"],
    ["https://www.github.com/Octo-Cat/repo/blob/main/x.md", "Octo-Cat"],
    ["https://GITHUB.com/octo", "octo"],
    ["https://raw.githubusercontent.com/octo/repo/main/install.sh", "octo"],
  ])("finds the owner of %s", (url, owner) => {
    expect(githubOwnerOf(url)).toBe(owner);
  });

  it.each([
    "https://github.com/",
    "https://github.com/features/actions",
    "https://github.com/Settings/profile",
    "https://github.com/orgs/octo/people",
    "https://github.com/-bad/repo",
    "https://github.com/a%62c/repo",
    "https://gitlab.com/octo/repo",
    "https://github.com.evil.example/octo/repo",
    "https://gist.github.com/octo/123",
    "ftp://github.com/octo/repo",
    "not a url",
  ])("finds no owner in %s", (url) => {
    expect(githubOwnerOf(url)).toBeUndefined();
  });
});

describe("isValidOwner", () => {
  it.each(["a", "octo", "Octo-Cat", "a1-b2-c3", "x".repeat(39)])("accepts %s", (name) => {
    expect(isValidOwner(name)).toBe(true);
  });

  it.each(["", "-a", "a-", "a--b", "a_b", "a.b", "x".repeat(40), "o/r"])("rejects %j", (name) => {
    expect(isValidOwner(name)).toBe(false);
  });

  it("lists GitHub route names in lower case", () => {
    for (const name of ["features", "orgs", "settings", "marketplace", "sponsors"]) {
      expect(GITHUB_ROUTE_NAMES.has(name)).toBe(true);
    }
    for (const name of GITHUB_ROUTE_NAMES) expect(name).toBe(name.toLowerCase());
  });
});
