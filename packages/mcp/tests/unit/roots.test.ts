import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ToolError } from "../../src/errors.js";
import {
  WorkspaceRoots,
  createWorkspaceRoots,
  getWorkspaceRoots,
  type RootsSource,
} from "../../src/workspace/roots.js";

let tmp: string;
let dirA: string;
let dirB: string;
let file: string;

beforeAll(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "necro-roots-")));
  dirA = path.join(tmp, "a");
  dirB = path.join(tmp, "b");
  file = path.join(tmp, "file.txt");
  fs.mkdirSync(dirA);
  fs.mkdirSync(dirB);
  fs.writeFileSync(file, "x");
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function source(
  uris: string[] | (() => string[]),
  hasRoots = true,
): RootsSource & { listRoots: ReturnType<typeof vi.fn> } {
  const listRoots = vi.fn(async () => ({
    roots: (typeof uris === "function" ? uris() : uris).map((uri) => ({ uri })),
  }));
  return {
    getClientCapabilities: () => (hasRoots ? { roots: { listChanged: true } } : {}),
    listRoots,
  };
}

async function errorOf(p: Promise<unknown>): Promise<ToolError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ToolError) return err;
    throw err;
  }
  throw new Error("expected a ToolError");
}

const url = (p: string): string => pathToFileURL(p).href;

describe("NECRO_WORKSPACE_ROOT", () => {
  it("takes precedence over client roots", async () => {
    const src = source([url(dirB)]);
    expect(await getWorkspaceRoots(src, { NECRO_WORKSPACE_ROOT: dirA })).toEqual([dirA]);
    expect(src.listRoots).not.toHaveBeenCalled();
  });

  it("is canonicalized", async () => {
    const indirect = path.join(dirA, "..", "a");
    expect(await getWorkspaceRoots(source([]), { NECRO_WORKSPACE_ROOT: indirect })).toEqual([dirA]);
  });

  it.each([
    ["a relative path", "relative/dir"],
    ["a missing directory", "missing"],
    ["a file", "file"],
    ["a NUL byte", "nul"],
  ])(
    "rejects %s with WORKSPACE_ROOT_UNKNOWN naming the variable but not the value",
    async (_name, kind) => {
      const value =
        kind === "missing"
          ? path.join(tmp, "missing-secret-dir")
          : kind === "file"
            ? file
            : kind === "nul"
              ? `${dirA}\u0000x`
              : kind;
      const src = source([url(dirB)]);
      const err = await errorOf(getWorkspaceRoots(src, { NECRO_WORKSPACE_ROOT: value }));
      expect(err.code).toBe("WORKSPACE_ROOT_UNKNOWN");
      expect(err.message).toContain("NECRO_WORKSPACE_ROOT");
      expect(err.message).not.toContain(tmp);
      expect(err.message).not.toContain("relative/dir");
      expect(src.listRoots).not.toHaveBeenCalled();
    },
  );

  it("treats an empty value as unset", async () => {
    expect(await getWorkspaceRoots(source([url(dirB)]), { NECRO_WORKSPACE_ROOT: "" })).toEqual([
      dirB,
    ]);
  });
});

describe("client roots", () => {
  it("keeps existing file:// directories only, canonicalized and without duplicates", async () => {
    const src = source([
      "https://example.com/repo",
      "ftp://host/x",
      "not a uri",
      url(path.join(tmp, "missing")),
      url(file),
      url(dirB),
      url(path.join(dirA, "..", "a")),
      url(dirB),
    ]);
    expect(await getWorkspaceRoots(src, {})).toEqual([dirB, dirA]);
  });

  it("drops a file:// URI with a remote host", async () => {
    const src = source(["file://remote-host/share/x", url(dirA)]);
    expect(await getWorkspaceRoots(src, {})).toEqual([dirA]);
  });

  it("returns WORKSPACE_ROOT_UNKNOWN without the roots capability", async () => {
    const src = source([url(dirA)], false);
    expect((await errorOf(getWorkspaceRoots(src, {}))).code).toBe("WORKSPACE_ROOT_UNKNOWN");
    expect(src.listRoots).not.toHaveBeenCalled();
  });

  it("returns WORKSPACE_ROOT_UNKNOWN when no root is usable", async () => {
    expect((await errorOf(getWorkspaceRoots(source([]), {}))).code).toBe("WORKSPACE_ROOT_UNKNOWN");
    expect((await errorOf(getWorkspaceRoots(source(["https://x.example/"]), {}))).code).toBe(
      "WORKSPACE_ROOT_UNKNOWN",
    );
  });

  it("returns WORKSPACE_ROOT_UNKNOWN when roots/list fails", async () => {
    const src: RootsSource = {
      getClientCapabilities: () => ({ roots: {} }),
      listRoots: async () => {
        throw new Error("client went away");
      },
    };
    const err = await errorOf(getWorkspaceRoots(src, {}));
    expect(err.code).toBe("WORKSPACE_ROOT_UNKNOWN");
    expect(err.message).not.toContain("client went away");
  });

  it("returns WORKSPACE_ROOT_UNKNOWN when the client capabilities are unknown", async () => {
    const src: RootsSource = { getClientCapabilities: () => undefined, listRoots: vi.fn() };
    expect((await errorOf(getWorkspaceRoots(src, {}))).code).toBe("WORKSPACE_ROOT_UNKNOWN");
  });
});

describe("WorkspaceRoots cache", () => {
  it("caches the list until invalidated", async () => {
    let current = [url(dirA)];
    const src = source(() => current);
    const roots = new WorkspaceRoots(src, {});
    expect(await roots.get()).toEqual([dirA]);
    current = [url(dirB)];
    expect(await roots.get()).toEqual([dirA]);
    expect(src.listRoots).toHaveBeenCalledTimes(1);
    roots.invalidate();
    expect(await roots.get()).toEqual([dirB]);
    expect(src.listRoots).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    let current: string[] = [];
    const src = source(() => current);
    const roots = new WorkspaceRoots(src, {});
    expect((await errorOf(roots.get())).code).toBe("WORKSPACE_ROOT_UNKNOWN");
    current = [url(dirA)];
    expect(await roots.get()).toEqual([dirA]);
  });

  it("discards a list that was in flight when the roots changed", async () => {
    let release: () => void = () => undefined;
    let first = true;
    const src: RootsSource = {
      getClientCapabilities: () => ({ roots: { listChanged: true } }),
      listRoots: async () => {
        if (first) {
          first = false;
          await new Promise<void>((r) => (release = r));
          return { roots: [{ uri: url(dirA) }] };
        }
        return { roots: [{ uri: url(dirB) }] };
      },
    };
    const roots = new WorkspaceRoots(src, {});
    const pending = roots.get();
    await Promise.resolve();
    roots.invalidate();
    release();
    expect(await pending).toEqual([dirA]);
    expect(await roots.get()).toEqual([dirB]);
  });

  it("does not consult the environment again after the first call", async () => {
    const env: Record<string, string | undefined> = { NECRO_WORKSPACE_ROOT: dirA };
    const roots = new WorkspaceRoots(source([url(dirB)]), env);
    expect(await roots.get()).toEqual([dirA]);
    env.NECRO_WORKSPACE_ROOT = dirB;
    expect(await roots.get()).toEqual([dirA]);
  });
});

describe("with the SDK", () => {
  it("asks the client with roots/list and refreshes on notifications/roots/list_changed", async () => {
    let current = [url(dirA)];
    const server = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });
    const roots = createWorkspaceRoots(server, {});
    const client = new Client(
      { name: "c", version: "0" },
      { capabilities: { roots: { listChanged: true } } },
    );
    const listed = vi.fn(async () => ({ roots: current.map((uri) => ({ uri, name: "ws" })) }));
    client.setRequestHandler(ListRootsRequestSchema, listed);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      expect(await roots.get()).toEqual([dirA]);
      expect(await roots.get()).toEqual([dirA]);
      expect(listed).toHaveBeenCalledTimes(1);

      current = [url(dirB)];
      await client.sendRootsListChanged();
      await vi.waitFor(async () => {
        expect(await roots.get()).toEqual([dirB]);
      });
      expect(listed).toHaveBeenCalledTimes(2);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns WORKSPACE_ROOT_UNKNOWN for a client without the roots capability", async () => {
    const server = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });
    const roots = createWorkspaceRoots(server, {});
    const client = new Client({ name: "c", version: "0" }, { capabilities: {} });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      expect((await errorOf(roots.get())).code).toBe("WORKSPACE_ROOT_UNKNOWN");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
