import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

const core = (path: string) => fileURLToPath(new URL(`../../packages/core/${path}`, import.meta.url));

export default defineProject({
  resolve: {
    // Tests run against core source, so no core build is needed first.
    alias: [
      { find: /^@link-necromancer\/core$/, replacement: core("src/index.ts") },
      { find: /^@link-necromancer\/core\/pure$/, replacement: core("src/pure.ts") },
      { find: /^@link-necromancer\/core\/node$/, replacement: core("src/node/index.ts") },
      { find: /^@link-necromancer\/core\/testing$/, replacement: core("src/testing.ts") },
      { find: /^@\//, replacement: fileURLToPath(new URL("./", import.meta.url)) },
    ],
  },
  test: {
    name: "web",
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    // Some suites load all of core on first run, which exceeds the 5 s default on slow machines.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
