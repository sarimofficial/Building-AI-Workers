import { defineConfig } from "vitest/config";

// `npm run test:matrix`: the three real Workers together (matrix/world.ts), and not the pretend ones of `npm test`.
export default defineConfig({
  test: { include: ["matrix/**/*.test.ts"], environment: "node", testTimeout: 150_000, hookTimeout: 180_000, fileParallelism: false },
});
