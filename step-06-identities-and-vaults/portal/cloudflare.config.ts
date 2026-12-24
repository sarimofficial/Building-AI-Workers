import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const deployed = (part: string) => `https://lsiw-step-06-${part}.jhonehelton11.workers.dev`;

// `cf build` and `cf deploy` use the mode "production". `cf dev` and the tests stay on this computer.
export default defineConfig(({ mode }) => {
  const online = mode === "production";
  return {
    worker: {
      // One Worker per step, so earlier steps stay live while they are graded.
      name: "lsiw-step-06-portal",
      entrypoint,
      compatibilityDate: "2026-12-06",
      // The connector and the host are Workers on the same account. With this flag a request to them goes over the public
      // Internet like anybody else's. Without it Cloudflare answers with error 1042.
      compatibilityFlags: ["global_fetch_strictly_public"],
      observability: { enabled: true },
      env: {
        PORTAL_URL: bindings.text(online ? deployed("portal") : "http://localhost:8789"),
        CONNECTOR_URL: bindings.text(online ? deployed("connector") : "http://localhost:8787"),
        HOST_URL: bindings.text(online ? deployed("agent") : "http://localhost:8790"),
        // The product's key for the host. Locally both secrets are in .dev.vars. Never here.
        HOST_API_KEY: bindings.secret(),
        // Proves to the connector's sign-in server that a request comes from this portal.
        PORTAL_CLIENT_SECRET: bindings.secret(),
      },
      exports: {
        // One object per signed-in browser. It holds who is signed in, and nothing a run could use.
        Visit: exports.durableObject({ storage: "sqlite" }),
      },
    },
  };
});
