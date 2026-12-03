/**
 * Test helper: parses GitHub-flavoured Markdown to an mdast tree with
 * `unified` + `remark-parse` + `remark-gfm`.
 *
 * The Action package does not list these as dev dependencies yet, so the
 * modules are resolved from `packages/core`, which depends on them.
 */

import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

interface Processor {
  use(plugin: unknown): Processor;
  parse(text: string): MdNode;
}

const coreRequire = createRequire(fileURLToPath(new URL("../../../core/package.json", import.meta.url)));

async function load(name: string): Promise<Record<string, unknown>> {
  const mod: unknown = await import(pathToFileURL(coreRequire.resolve(name)).href);
  if (typeof mod !== "object" || mod === null) throw new Error(`could not load ${name}`);
  return { ...mod };
}

function isProcessorFactory(v: unknown): v is () => Processor {
  return typeof v === "function";
}

let processor: Processor | undefined;

export async function gfmParser(): Promise<(text: string) => MdNode> {
  if (!processor) {
    const [{ unified }, parse, gfm] = await Promise.all([load("unified"), load("remark-parse"), load("remark-gfm")]);
    if (!isProcessorFactory(unified)) throw new Error("unified() not found");
    processor = unified().use(parse.default).use(gfm.default);
  }
  const p = processor;
  return (text) => p.parse(text);
}

export function walk(node: MdNode, visit: (n: MdNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

export function nodeTypes(node: MdNode): Set<string> {
  const types = new Set<string>();
  walk(node, (n) => types.add(n.type));
  return types;
}
