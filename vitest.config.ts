import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Each order in a test now also runs the gate's checks, which start the built app as processes.
    testTimeout: 20_000,
  },
});
