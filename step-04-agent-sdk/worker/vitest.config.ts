import { defineConfig } from "vitest/config";

// Most tests start the real SDK, which takes about a second each. A describe.concurrent runs this many of them at once.
export default defineConfig({ test: { maxConcurrency: 4, execArgv: ["--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED"], testTimeout: 30_000 } });
