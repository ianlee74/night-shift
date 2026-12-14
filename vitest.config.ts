import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**"],
    setupFiles: ["test/setup.ts"],
    // Many tests drive the engine, git or child processes for real. A CI runner is several times
    // slower than a dev machine, and vitest's 5 s default fails them there for slowness alone.
    testTimeout: 120_000,
    // The goal is every test under 800 ms; slower ones are marked in the report.
    slowTestThreshold: 800,
  },
});
