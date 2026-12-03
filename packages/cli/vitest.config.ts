import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

const coreSrc = (file: string): string => fileURLToPath(new URL(`../core/src/${file}`, import.meta.url));

export default defineProject({
  resolve: {
    // Tests run against core source, so no core build is needed first.
    alias: [
      { find: /^@link-necromancer\/core$/, replacement: coreSrc("index.ts") },
      { find: /^@link-necromancer\/core\/node$/, replacement: coreSrc("node/index.ts") },
      { find: /^@link-necromancer\/core\/pure$/, replacement: coreSrc("pure.ts") },
      { find: /^@link-necromancer\/core\/testing$/, replacement: coreSrc("testing.ts") },
    ],
  },
  test: {
    name: "cli",
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
