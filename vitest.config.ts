import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "src/**/*.test.ts",
      "test/**/*.test.ts",
      "web/src/**/*.test.ts",
      "bench/**/*.test.ts",
      "eval/**/*.test.ts",
    ],
    // test/mutation holds scripts, e2e/ holds Playwright specs: neither belongs to `vitest run`.
    exclude: ["**/node_modules/**", "e2e/**", "test/mutation/**"],
    passWithNoTests: true,
    coverage: {
      provider: "v8",
      // The server, and the reader's pure modules that vitest can run without a browser (the views
      // are covered by the Playwright suite instead).
      include: [
        "src/**/*.ts",
        "web/src/api.ts",
        "web/src/local-store.ts",
        "web/src/trace/graph.ts",
        "web/src/trace/layout.ts",
        "web/src/trace/viewport.ts",
      ],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text", "json-summary"],
      // Floors sit just under the measured values (2026-11-28). The truthfulness core first; then the
      // HTTP adapter, the driven adapters and the reader's store, API client and map arithmetic.
      thresholds: {
        "src/domain/**": { lines: 99, branches: 93 },
        "src/application/**": { lines: 96, branches: 88 },
        "src/adapters/driving/http/**": { lines: 96, branches: 89 },
        "src/adapters/driven/**": { lines: 95, branches: 80 },
        "web/src/{api,local-store}.ts": { lines: 73, branches: 72 },
        "web/src/trace/{graph,layout,viewport}.ts": { lines: 93, branches: 83 },
      },
    },
  },
});
