/**
 * Module resolve hook for running the census from TypeScript source with
 * Node's built-in type transform (no build step, no extra dependency).
 *
 * - `@link-necromancer/core` and its `/node`, `/pure` and `/testing` entries
 *   resolve to core source, as in the census tests.
 * - A relative `./x.js` import from a `.ts` file resolves to `./x.ts` when
 *   that file exists.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CORE_SRC = new URL("../../../packages/core/src/", import.meta.url);
const CORE_ENTRIES = {
  "@link-necromancer/core": "index.ts",
  "@link-necromancer/core/node": "node/index.ts",
  "@link-necromancer/core/pure": "pure.ts",
  "@link-necromancer/core/testing": "testing.ts",
};

export async function resolve(specifier, context, next) {
  if (Object.hasOwn(CORE_ENTRIES, specifier)) {
    return next(new URL(CORE_ENTRIES[specifier], CORE_SRC).href, context);
  }
  const parent = context.parentURL;
  if (parent?.startsWith("file:") && parent.endsWith(".ts") && /^\.\.?\//.test(specifier) && specifier.endsWith(".js")) {
    const ts = new URL(`${specifier.slice(0, -3)}.ts`, parent);
    if (existsSync(fileURLToPath(ts))) return next(ts.href, context);
  }
  return next(specifier, context);
}
