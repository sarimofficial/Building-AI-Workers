import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ROOT, stop } from "./files.ts";
import { identityFor, type WorkerIdentity } from "./identity.ts";

// connector/'s worker:create writes the keys here. They stay on this computer: the hosted worker only ever gets a token.
export function identityOf(company: string, connectorOrigin: string): WorkerIdentity {
  const file = join(ROOT, "..", "worker", ".env");
  let identity: WorkerIdentity;
  try {
    identity = identityFor(company, existsSync(file) ? readFileSync(file, "utf8") : "");
  } catch (error) {
    return stop(error instanceof Error ? error.message : String(error));
  }
  if (identity.url !== connectorOrigin) stop(`The key of ${company} is for ${identity.url}, and agent.yaml's connector is ${connectorOrigin}. Make a key there, or use --local for the connector on this computer.`);
  return identity;
}

// Trades the key for a token that lasts 15 minutes. The connector writes the company into it.
export async function newToken({ url, clientId, clientSecret, company }: WorkerIdentity): Promise<string> {
  // The connector takes the key only in this header (client_secret_basic), so it is never in a body or an address.
  const basic = Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64");
  let response: Response;
  try {
    response = await fetch(`${url}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: "payables:read", resource: `${url}/mcp` }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return stop(`The connector at ${url} doesn't answer, so there is no token for ${company}.`);
  }
  if (!response.ok) return stop(`The connector gave no token for ${company} (HTTP ${response.status}). Its key may be old, or the worker switched off.`);
  return z.object({ access_token: z.string() }).parse(await response.json()).access_token;
}
