import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Integration tests (*.integration.test.ts) share one live Postgres
    // database and TRUNCATE it between cases -- running test files in
    // parallel causes real deadlocks and cross-file data races. The whole
    // suite is small enough that serial execution costs nothing that matters.
    fileParallelism: false,
  },
});
