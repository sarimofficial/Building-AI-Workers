import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { newHostKey } from "./src/host-key.ts";

export default defineConfig({
  test: {
    projects: [
      {
        // The host runs in Cloudflare's own runtime, with real Durable Objects. Only what is outside is pretend: the
        // connector and the model. remoteBindings is off, so no test can ever reach Cloudflare's AI.
        plugins: [cloudflareTest({ config: true, remoteBindings: false, miniflare: { bindings: { HOST_API_KEY: newHostKey(Date.now()), VAULT_KEY: "test-only-key-not-used-anywhere-else" } } })],
        test: { name: "host", include: ["test/host/**/*.test.ts"], testTimeout: 30_000 },
      },
      // The scripts run in Node.js, as they do on my computer.
      { test: { name: "cli", include: ["test/cli/**/*.test.ts"] } },
    ],
  },
});
