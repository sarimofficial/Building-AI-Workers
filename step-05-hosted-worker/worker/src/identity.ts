import { parseEnv } from "node:util";
import { z } from "zod";

// The company as the command line names it, for example karachi-foods.
export const CompanyName = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, "Write the company like this: karachi-foods");

// Who this worker is for one run: one company's worker, its key, and the connector that gave it out.
export interface WorkerIdentity {
  company: string;
  // The connector's address, without a path.
  url: string;
  clientId: string;
  clientSecret: string;
}

// Picks one company's identity out of worker/.env. The other companies' keys stay in the file: they never reach the run.
export function identityFor(company: string, envFile: string): WorkerIdentity {
  const name = CompanyName.parse(company);
  const settings = parseEnv(envFile);
  const prefix = `AP_WORKER_${name.toUpperCase().replaceAll("-", "_")}`;
  const { [`${prefix}_URL`]: url, [`${prefix}_ID`]: clientId, [`${prefix}_KEY`]: clientSecret } = settings;
  if (!url || !clientId || !clientSecret) {
    const known = Object.keys(settings).flatMap((key) => /^AP_WORKER_(.+)_KEY$/.exec(key)?.[1]?.toLowerCase().replaceAll("_", "-") ?? []);
    throw new Error(`worker/.env has no complete identity for ${name}. It has: ${known.join(", ") || "none"}. Make one in connector/ with npm run worker:create.`);
  }
  const address = new URL(url);
  const thisComputer = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  if (address.protocol !== "https:" && !(address.protocol === "http:" && thisComputer)) {
    throw new Error(`${prefix}_URL must start with https://, or the key would travel in the open.`);
  }
  return { company: name, url: address.origin, clientId, clientSecret };
}
