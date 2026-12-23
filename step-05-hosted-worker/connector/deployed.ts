// What the first deploy made at Cloudflare. None of it is secret: names, IDs and the public address.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-05-connector.jhonehelton11.workers.dev",
  d1: "96140077-5390-4f5f-b321-8244ad1beaab",
  kv: "f95e7f97d319413da135807ffcd21e6d",
  hyperdrive: {
    HYPERDRIVE: "32348b58ade548dbb3192d4c1959ea07",
    HYPERDRIVE_ENTERPRISE: "0aaf753547cc4ecbb092bcc5a5cfbe32",
  },
};
