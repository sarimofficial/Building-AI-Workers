import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { z } from "zod";
import { ConnectorError } from "./connector.ts";
import type { Fetch } from "./door.ts";

// The one permission a session needs. offline_access only says that the token may be renewed.
const PERMISSION = "payables:read";
const ALLOWED = new Set([PERMISSION, "offline_access"]);
const Id = z.string().regex(/^[\w-]{1,80}$/);
const Claims = z.object({ org_id: Id, sub: Id, azp: z.string(), scope: z.string(), exp: z.number() });

export class TokenRefused extends Error {
  constructor() {
    super("The connector's token is missing, too old, or not a person's token for reading bills.");
    this.name = "TokenRefused";
  }
}

export interface Holder {
  company: string;
  person: string;
  // When the token ends, in milliseconds.
  until: number;
}

// Who a token speaks for. It comes from the connector's own signature and from nowhere else.
export async function holderOf(token: string, server: URL, fetch: Fetch, now: number): Promise<Holder> {
  const issuer = `${server.origin}/api/auth`;
  let keys: JSONWebKeySet;
  try {
    const response = await fetch(`${issuer}/jwks`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    keys = await response.json();
  } catch {
    throw new ConnectorError("unreachable", "the connector didn't give the keys that its tokens are checked with");
  }
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(keys), { issuer, audience: server.href, currentDate: new Date(now) });
    const { org_id: company, sub: person, azp, scope, exp } = Claims.parse(payload);
    const scopes = scope.split(" ");
    // sub is the app itself when no person is behind the token. A token that can do more than read bills isn't taken either.
    if (person === azp || !scopes.includes(PERMISSION) || scopes.some((one) => !ALLOWED.has(one))) throw new TokenRefused();
    return { company, person, until: exp * 1000 };
  } catch {
    throw new TokenRefused();
  }
}
