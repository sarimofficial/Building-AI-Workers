// What the first deploy made at Cloudflare. None of it is secret: names, IDs and the public address.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
// An ID of zeros means "not made yet".
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-03-connector.jhonehelton11.workers.dev",
  d1: "dfc1442b-9c40-42ec-a3e6-51bcef2a043f",
  kv: "b6fdb7a449a14eb6b986231216b5906f",
  hyperdrive: {
    HYPERDRIVE: "c6c5042884fc4c0a87b717d8afb1f1aa",
    HYPERDRIVE_ENTERPRISE: "802017f832614ab09539e754e0a4233b",
  },
};
