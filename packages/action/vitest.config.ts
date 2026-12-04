import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

const core = (file: string): string => fileURLToPath(new URL(`../core/src/${file}`, import.meta.url));

export default defineProject({
  resolve: {
    // Tests run against core source, so no core build is needed first.
    alias: [
      { find: /^@link-necromancer\/core$/, replacement: core("index.ts") },
      { find: /^@link-necromancer\/core\/pure$/, replacement: core("pure.ts") },
      { find: /^@link-necromancer\/core\/node$/, replacement: core("node/index.ts") },
      { find: /^@link-necromancer\/core\/testing$/, replacement: core("testing.ts") },
    ],
  },
  test: {
    name: "action",
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Git integration tests spawn real git processes in temp repositories.
    testTimeout: 60_000,
    // Some suites load all of core on first run, which exceeds the 5 s default on slow machines.
    hookTimeout: 30000,
  },
});
