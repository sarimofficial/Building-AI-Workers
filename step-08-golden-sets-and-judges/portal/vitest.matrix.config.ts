import { defineConfig } from "vitest/config";

// `npm run test:matrix`: the three real Workers together (matrix/world.ts), and not the pretend ones of `npm test`.
export default defineConfig({
  test: { include: ["matrix/**/*.test.ts"], environment: "node", testTimeout: 400_000, hookTimeout: 480_000, fileParallelism: false },
});
