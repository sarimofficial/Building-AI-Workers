import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The portal runs in Cloudflare's own runtime, with real Durable Objects. The connector and the host are pretend here
  // (test/pretend.ts). All three together are tested by ../session-matrix.
  plugins: [cloudflareTest({ config: true, miniflare: { bindings: { HOST_API_KEY: "test-only-host-key-not-used-anywhere-else", PORTAL_CLIENT_SECRET: "test-only-portal-key-not-used-anywhere-else", WEBHOOK_SIGNING_SECRET: "test-only-webhook-key-not-used-anywhere-else" } } })],
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 },
});
