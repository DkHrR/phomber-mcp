import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 15_000,
    hookTimeout: 15_000,
    restoreMocks: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts", "src/**/index.ts"],
      reporter: ["text", "lcov", "json-summary"],
      thresholds: {
        lines: 90,
        branches: 85,
        functions: 95,
        statements: 90,
        "src/security/**/*.ts": {
          lines: 95,
          branches: 90,
        },
        "src/workspace/path-containment.ts": {
          lines: 95,
          branches: 90,
        },
        "src/workspace/read-only-fs.ts": {
          lines: 95,
          branches: 90,
        },
      },
    },
  },
});
