import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{packages/*,apps/server,scripts}/test/**/*.test.ts"],
    // Some tests start real server processes, which is slow on Windows.
    testTimeout: 60_000,
  },
});
