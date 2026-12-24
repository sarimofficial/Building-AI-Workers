// What the first deploy made at Cloudflare. None of it is secret: names, IDs and the public address.
// cloudflare.config.ts builds the Worker's settings from it, and the scripts find the database here.
export const DEPLOYED = {
  // Better Auth's issuer, and with /mcp behind it the audience of every token.
  url: "https://lsiw-step-06-connector.jhonehelton11.workers.dev",
  d1: "19bd1673-b550-477f-bcda-e8b40bd80adb",
  kv: "2f4813de05954a52ac91d1b8e60174df",
  hyperdrive: {
    HYPERDRIVE: "ea24ae5ebbd947adb8b576e9f58fa06e",
    HYPERDRIVE_ENTERPRISE: "6b4506e24ecd47248f2a42fa034b1ab6",
  },
};
