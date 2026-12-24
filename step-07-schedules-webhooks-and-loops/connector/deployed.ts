// What the first deploy made at Cloudflare. None of it is secret: names, IDs and the public address.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-07-connector.jhonehelton11.workers.dev",
  d1: "fbb4f1ff-86f5-4914-b9cf-e65d7157f90d",
  kv: "596ef7e0a5674927a089c1ea2a103b32",
  hyperdrive: {
    HYPERDRIVE: "2d618584fd60435aad945206731eed13",
    HYPERDRIVE_ENTERPRISE: "529d4a8d1d02431284f04ce40dca6ee9",
  },
};
