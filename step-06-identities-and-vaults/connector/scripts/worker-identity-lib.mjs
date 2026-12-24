// The AP worker's own identity: one per company, with a key instead of a password.
// scripts/worker-identity.mjs runs this SQL on D1; test/tenancy/worker-identity.test.ts runs the same.
import { createHash, randomBytes, randomUUID } from "node:crypto";

// The same name as PAYABLES_SCOPE in src/auth-options.ts.
const WORKER_SCOPE = "payables:read";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NAME = /^[a-z][a-z0-9-]{1,40}$/; // karachi-foods

// All the statements go to D1 in one request, without parameters, so every value is checked against a strict pattern first.
function checked(what, value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Not a valid ${what}.`);
  return value;
}

/** A company with no people in it yet, enough for a worker to belong to. Nothing is made when the short name is taken. */
export function newCompanySql({ name, slug }) {
  const title = checked("company name (letters, digits, spaces, dots, - and &)", name, /^[A-Za-z0-9][A-Za-z0-9 .&-]{1,59}$/);
  const short = checked("short name (use one like karachi-foods)", slug, NAME);
  const id = randomBytes(24).toString("base64url");
  return [
    `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
     SELECT '${id}', '${title}', '${short}', '${new Date().toISOString()}' WHERE NOT EXISTS (SELECT 1 FROM "organization" WHERE "slug" = '${short}')`,
    `SELECT "id", "name", "slug", "id" = '${id}' AS made FROM "organization" WHERE "slug" = '${short}'`,
  ];
}

/** A new worker for one company. The key is returned once; D1 gets only its hash, as Better Auth stores it. */
export function newWorkerIdentity({ organizationId, company }) {
  const org = checked("company ID", organizationId, ID);
  const name = checked("company name (use one like karachi-foods)", company, NAME);
  const clientId = `ap-worker-${randomBytes(12).toString("hex")}`;
  const clientSecret = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(clientSecret).digest("base64url");
  const now = new Date().toISOString();
  return {
    clientId,
    clientSecret,
    sql: [
      // INSERT ... SELECT: a company that doesn't exist gets no worker.
      `INSERT INTO "oauthClient" ("id", "clientId", "clientSecret", "name", "disabled", "redirectUris", "grantTypes", "responseTypes",
         "tokenEndpointAuthMethod", "scopes", "clientCredentialsScopes", "referenceId", "createdAt", "updatedAt")
       SELECT '${randomUUID()}', '${clientId}', '${hash}', 'AP worker, ${name}', 0, '[]', '["client_credentials"]', '[]',
         'client_secret_basic', '["${WORKER_SCOPE}"]', '["${WORKER_SCOPE}"]', o."id", '${now}', '${now}'
       FROM "organization" o WHERE o."id" = '${org}'`,
      // Its tokens are good for this server's /mcp only.
      `INSERT INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
       SELECT lower(hex(randomblob(16))), c."clientId", r."identifier", '${now}'
       FROM "oauthClient" c CROSS JOIN "oauthResource" r WHERE c."clientId" = '${clientId}'`,
      `SELECT o."name" AS company, count(l."id") AS servers FROM "oauthClient" c JOIN "organization" o ON o."id" = c."referenceId"
       LEFT JOIN "oauthClientResource" l ON l."clientId" = c."clientId" WHERE c."clientId" = '${clientId}' GROUP BY o."name"`,
    ],
  };
}

/** Switches a worker off. Its tokens stop working on the next call, and its key gets no new ones. */
export function disableWorkerSql(clientId) {
  const id = checked("worker ID", clientId, /^ap-worker-[0-9a-f]{24}$/);
  return [
    `UPDATE "oauthClient" SET "disabled" = 1, "updatedAt" = '${new Date().toISOString()}' WHERE "clientId" = '${id}'`,
    `SELECT "name", "disabled" FROM "oauthClient" WHERE "clientId" = '${id}'`,
  ];
}

/** Every worker and its company. No key and no hash. */
export const LIST_WORKERS_SQL = [
  `SELECT c."clientId" AS worker, c."name" AS name, o."name" AS company, CASE WHEN coalesce(c."disabled", 0) = 0 THEN 'on' ELSE 'off' END AS state, c."createdAt" AS created
   FROM "oauthClient" c LEFT JOIN "organization" o ON o."id" = c."referenceId" WHERE c."clientId" LIKE 'ap-worker-%' ORDER BY c."createdAt"`,
];
