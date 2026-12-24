// The portal's own identity on this server: one row with a key. scripts/portal-client.mjs runs this SQL on D1, and the
// tests run the same.
import { createHash, randomBytes, randomUUID } from "node:crypto";

// The same names as in src/auth-options.ts.
export const PORTAL_CLIENT_ID = "stockroom-portal";
const SCOPES = ["runs:own", "payables:read", "offline_access"];
// What it may do in its own name, with nobody there (step 07).
const OWN_SCOPES = ["inbox:work"];

function originOf(address) {
  const url = new URL(address);
  const local = url.protocol === "http:" && url.hostname === "localhost";
  if (url.protocol !== "https:" && !local) throw new Error("The portal's address must start with https, or be on localhost.");
  // The statements carry no parameters, so nothing but a plain origin gets into them.
  if (url.origin !== address.replace(/\/$/, "") || !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(url.origin)) throw new Error("Give only the portal's origin, like https://portal.example.com");
  return url.origin;
}

/** Makes the portal's row, or gives it a new key and address. (The session matrix gives the key its portal already has.) The key is returned once; D1 gets only its hash, as Better Auth stores it. */
export function portalClientSql(portalUrl, clientSecret = randomBytes(32).toString("base64url")) {
  const origin = originOf(portalUrl);
  const hash = createHash("sha256").update(clientSecret).digest("base64url");
  const now = new Date().toISOString();
  const values = {
    clientSecret: `'${hash}'`,
    name: "'Stockroom portal'",
    disabled: 0,
    // Stockroom's own portal, so nobody is asked to allow it: signing in there is the yes.
    skipConsent: 1,
    enableEndSession: 1,
    requirePKCE: 1,
    redirectUris: `'["${origin}/callback"]'`,
    postLogoutRedirectUris: `'["${origin}/"]'`,
    grantTypes: `'["authorization_code","refresh_token","client_credentials"]'`,
    responseTypes: `'["code"]'`,
    tokenEndpointAuthMethod: "'client_secret_basic'",
    scopes: `'${JSON.stringify(SCOPES)}'`,
    clientCredentialsScopes: `'${JSON.stringify(OWN_SCOPES)}'`,
    updatedAt: `'${now}'`,
  };
  const names = Object.keys(values);
  return {
    clientSecret,
    sql: [
      `INSERT INTO "oauthClient" ("id", "clientId", "createdAt", ${names.map((name) => `"${name}"`).join(", ")})
       VALUES ('${randomUUID()}', '${PORTAL_CLIENT_ID}', '${now}', ${Object.values(values).join(", ")})
       ON CONFLICT ("clientId") DO UPDATE SET ${names.map((name) => `"${name}" = excluded."${name}"`).join(", ")}`,
      // Its tokens are good for this server only.
      `INSERT INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
       SELECT lower(hex(randomblob(16))), '${PORTAL_CLIENT_ID}', r."identifier", '${now}' FROM "oauthResource" r
       WHERE NOT EXISTS (SELECT 1 FROM "oauthClientResource" l WHERE l."clientId" = '${PORTAL_CLIENT_ID}' AND l."resourceId" = r."identifier")`,
      `SELECT count(*) AS servers FROM "oauthClientResource" WHERE "clientId" = '${PORTAL_CLIENT_ID}'`,
    ],
  };
}
