import { bindings, defineConfig } from "cf/config";
import { DEPLOYED } from "./deployed.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// `cf build` and `cf deploy` use the mode "production". `cf dev` uses "development" and the tests use "test":
// both of them stay on this computer.
export default defineConfig(({ mode }) => ({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "lsiw-step-10-connector",
    entrypoint,
    // Node.js compatibility needs no flag: it is on by default for dates from 2026-08-04.
    compatibilityDate: "2026-12-06",
    observability: { enabled: true },
    env: {
      BETTER_AUTH_URL: bindings.text(mode === "production" ? DEPLOYED.url : `http://localhost:${process.env.LSIW_CONNECTOR_PORT ?? 8787}`),
      // The learner sets the deployed one with `cf workers secrets update`. Locally it is in .dev.vars. Never here.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Better Auth's data: users, sessions, companies, members, OAuth clients and tokens. Business data is in Neon.
      // The tables are in migrations/ (npm run db:migrate:local and db:migrate:remote).
      DB: bindings.d1({ name: "lsiw-step-10-connector-auth", id: DEPLOYED.d1 }),
      // The sales and payables database (Neon's branch step-10), reached only through Hyperdrive: it pools
      // connections near Neon and holds the password, so the Worker has no connection string of its own.
      // Query caching is off (see scripts/hyperdrive.mjs, which creates both configs and prints their IDs).
      // `npm run dev` uses the development branch instead, through .env.dev (git-ignored).
      HYPERDRIVE: bindings.hyperdrive({ id: DEPLOYED.hyperdrive.HYPERDRIVE }),
      // The enterprise tier: one company's own database (stockroom_enterprise on the same branch), with its own
      // role. The tenant registry in D1 names this binding for that company; src/tenancy/router.ts picks it.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: DEPLOYED.hyperdrive.HYPERDRIVE_ENTERPRISE }),
      // A cache of per-company settings (src/settings.ts). Every key starts with the company
      // (org:<orgId>:settings), built by src/tenancy/names.ts. Neon stays the source of truth.
      CACHE: bindings.kv({ id: DEPLOYED.kv }),
    },
  },
}));
