import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Better Auth tables, read in Node.js and applied to the test D1 database
// by test/apply-migrations.ts before the tests run.
const migrations = await readD1Migrations("./migrations");

// The HYPERDRIVE binding needs a local address before the Workers runtime starts.
// The tests never use it (the sales tests get the per-run database from
// test/global-setup.ts), so it points nowhere, and .env.dev's real one is not read.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = "postgresql://not-used:not-used@invalid.example:5432/none";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
  "postgresql://not-used:not-used@invalid.example:5432/enterprise";

// Tests run inside the Workers runtime (workerd), using this step's cloudflare.config.ts.
// The sales tools run against real Postgres databases that test/global-setup.ts
// creates for each run and drops afterwards.
export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values, so the tests never need .dev.vars or a real secret.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
        },
      },
    }),
  ],
  test: {
    // pg is CommonJS; Vite turns it into an ES module for the Workers runtime in tests
    // (the build for a deploy does the same).
    // Node's built-in modules (net, tls, events...) stay imports: the Workers runtime provides them.
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["pg"],
          rolldownOptions: { platform: "node", external: [...builtinModules, /^node:/] },
        },
      },
    },
    globalSetup: ["./test/global-setup.ts"],
    // Neon is about 200 ms away and every tool call opens its own connection, so the files run
    // side by side. Each has its own copy of the database, so none sees another's planted bugs.
    maxWorkers: 8,
    setupFiles: ["./test/apply-migrations.ts"],
    // Each sales tool call opens a real connection to Neon.
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
