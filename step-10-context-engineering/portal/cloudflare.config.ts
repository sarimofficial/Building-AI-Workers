import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const deployed = (part: string) => `https://lsiw-step-10-${part}.set-at-first-deploy.workers.dev`;

// `cf build` and `cf deploy` use the mode "production". `cf dev` and the tests stay on this computer.
export default defineConfig(({ mode }) => {
  const online = mode === "production";
  return {
    worker: {
      // One Worker per step, so earlier steps stay live while they are graded.
      name: "lsiw-step-10-portal",
      entrypoint,
      compatibilityDate: "2026-12-06",
      // The connector and the host are Workers on the same account. With this flag a request to them goes over the public
      // Internet like anybody else's. Without it Cloudflare answers with error 1042.
      compatibilityFlags: ["global_fetch_strictly_public"],
      observability: { enabled: true },
      env: {
        PORTAL_URL: bindings.text(online ? deployed("portal") : "http://localhost:8789"),
        CONNECTOR_URL: bindings.text(online ? deployed("connector") : `http://localhost:${process.env.LSIW_CONNECTOR_PORT ?? 8787}`),
        HOST_URL: bindings.text(online ? deployed("agent") : "http://localhost:8790"),
        // The product's key for the host. Locally both secrets are in .dev.vars. Never here.
        HOST_API_KEY: bindings.secret(),
        // Proves to the connector's sign-in server that a request comes from this portal.
        PORTAL_CLIENT_SECRET: bindings.secret(),
        // Every supplier's own webhook key is made from this one (src/signature.ts).
        WEBHOOK_SIGNING_SECRET: bindings.secret(),
        // Every reason to start the worker with nobody there goes through here, and so does every look at a run.
        INBOX: bindings.queue({ name: "lsiw-step-10-ap-inbox" }),
      },
      triggers: [
        // 07:00 is at another moment in every time zone, and some are 15 minutes apart. So the timer looks every 15 minutes,
        // and the connector says whose morning it is.
        triggers.scheduled({ schedule: "*/15 * * * *" }),
        // One message at a time, so one that fails never takes others back with it.
        triggers.queue({ name: "lsiw-step-10-ap-inbox", deadLetterQueue: "lsiw-step-10-ap-inbox-dead", maxBatchSize: 1, maxRetries: 5, maxConcurrency: 2 }),
        // What failed 6 times. It is written down as failed, so that the same news counts again when it comes back.
        triggers.queue({ name: "lsiw-step-10-ap-inbox-dead", maxBatchSize: 1, maxRetries: 10, maxConcurrency: 1 }),
      ],
      exports: {
        // One object per signed-in browser. It holds who is signed in, and nothing a run could use.
        Visit: exports.durableObject({ storage: "sqlite" }),
      },
    },
  };
});
