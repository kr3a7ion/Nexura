import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{packages/*,apps/server,scripts}/test/**/*.test.ts"],
    globalSetup: "apps/server/test/readyHotel.ts",
    // Some tests start real server processes, which is slow on Windows.
    testTimeout: 60_000,
    // One file on each processor core. The default leaves one idle.
    maxWorkers: "100%",
  },
});
