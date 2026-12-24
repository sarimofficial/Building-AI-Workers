// This step runs on this computer only, so nothing is deployed and nothing here points at step 7's live resources.
// A first deploy fills these in: names, IDs and the public address, none of them secret.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-08-connector.set-at-first-deploy.workers.dev",
  d1: "00000000-0000-4000-8000-000000000008",
  kv: "00000000000000000000000000000008",
  hyperdrive: {
    HYPERDRIVE: "00000000000000000000000000000081",
    HYPERDRIVE_ENTERPRISE: "00000000000000000000000000000082",
  },
};
