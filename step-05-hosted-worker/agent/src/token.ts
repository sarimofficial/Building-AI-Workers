import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { z } from "zod";
import { ConnectorError } from "./connector.ts";
import type { Fetch } from "./door.ts";
import { connectorOf, type AgentConfig } from "./resources.ts";

// The permission that connector/src/auth-options.ts gives the worker, and nobody else.
const Claims = z.object({ org_id: z.string().regex(/^[\w-]{1,80}$/), scope: z.literal("payables:read"), exp: z.number() });

export class TokenRefused extends Error {
  constructor() {
    super("The connector's token is missing, too old, or not a worker's. Get a new one and try again.");
    this.name = "TokenRefused";
  }
}

// The session's company comes from here and from nowhere else: the connector signed the token, and the company is in it.
export async function companyOf(token: string, agent: AgentConfig, fetch: Fetch, now: Date): Promise<string> {
  const { issuer, audience } = connectorOf(agent);
  let keys: JSONWebKeySet;
  try {
    const response = await fetch(`${issuer}/jwks`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    keys = await response.json();
  } catch {
    throw new ConnectorError("unreachable", "the connector didn't give the keys that its tokens are checked with");
  }
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(keys), { issuer, audience, currentDate: now });
    return Claims.parse(payload).org_id;
  } catch {
    throw new TokenRefused();
  }
}
