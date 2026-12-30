import { defineConfig } from "vitest/config";

// `npm run test:600`: a whole month-end through the three real Workers on this computer. It takes about 1 hour and 40 minutes, so it is no part of `npm test`.
export default defineConfig({
  // The default reporter also inside other programs: it shows each group as it ends, and on such a long run nobody can wait for that.
  test: { reporters: ["default"], include: ["matrix/**/*.test.ts"], environment: "node", testTimeout: 6 * 3_600_000, hookTimeout: 3_600_000, fileParallelism: false },
});
