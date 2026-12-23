// What the first deploy made at Cloudflare. None of it is secret: names, IDs and the public address.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
// An ID of zeros means "not made yet". This step runs on this computer only, and Cloudflare's CLI refuses a database ID
// of zeros even for the local copy, so the d1 ID is made up. A first deploy puts the real one here.
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-04-connector.set-at-first-deploy.workers.dev",
  d1: "c2415cd5-3a84-41c2-9059-36078ac82b86",
  kv: "00000000000000000000000000000000",
  hyperdrive: {
    HYPERDRIVE: "00000000000000000000000000000000",
    HYPERDRIVE_ENTERPRISE: "00000000000000000000000000000000",
  },
};
