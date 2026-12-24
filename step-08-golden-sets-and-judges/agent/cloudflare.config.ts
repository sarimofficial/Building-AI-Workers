import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "lsiw-step-08-agent",
    entrypoint,
    compatibilityDate: "2026-12-06",
    // The connector is a Worker on the same account. With this flag a request to it goes over the public Internet like
    // anybody else's, so the allow list names a real host. Without it Cloudflare answers with error 1042.
    compatibilityFlags: ["global_fetch_strictly_public"],
    observability: { enabled: true },
    env: {
      // The free model. No key: Cloudflare knows that the call comes from this Worker. There is no copy of it for this
      // computer, so `npm run dev` calls the same one, on the same free allowance.
      // The evals ask it through a relay instead (../evals), so that they run where nobody is signed in to Cloudflare.
      AI: bindings.ai({ dev: { remote: !process.env.LSIW_AI_RELAY } }),
      AI_RELAY: bindings.text(process.env.LSIW_AI_RELAY ?? ""),
      // Opens the host to the portal and to the scripts in cli/. Locally it is in .dev.vars. Never here.
      HOST_API_KEY: bindings.secret(),
      // Encrypts what is in the vaults. No script and no person needs it, so nobody keeps a copy.
      VAULT_KEY: bindings.secret(),
    },
    exports: {
      // One object per session, one per person and company, one per company, and one for the agents and environments.
      Session: exports.durableObject({ storage: "sqlite" }),
      Vault: exports.durableObject({ storage: "sqlite" }),
      CompanyDesk: exports.durableObject({ storage: "sqlite" }),
      Registry: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
