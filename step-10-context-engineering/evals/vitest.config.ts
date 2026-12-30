import { defineConfig } from "vitest/config";

// matrix/ has a command of its own (vitest.matrix.config.ts).
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
