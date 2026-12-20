import { defineConfig } from "vitest/config";
import { coverageExclusions } from "../../scripts/coverage-policy";

export default defineConfig({
  test: {
    environment: "node",
    env: { PIT_ALLOW_NO_POLICY: "1" },
    include: [
      "src/**/*.test.ts",
      "test/conformance/**/*.test.ts",
      "test/smoke/**/*.test.ts",
      "test/support/**/*.test.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts"],
      exclude: coverageExclusions("control-plane"),
    },
  },
});
