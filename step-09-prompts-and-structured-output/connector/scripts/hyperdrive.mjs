// Production: one Hyperdrive config per tenant database on the PRODUCTION branch
// (the one in .env.migrate.deploy), each logged in as that database's own role with
// a new password (scripts/tenant-databases.mjs):
//
//   npm run db:hyperdrive
//
// lsiw-step-09-connector-sales       -> neondb               as stockroom_app             (binding HYPERDRIVE)
// lsiw-step-09-connector-enterprise  -> stockroom_enterprise as stockroom_enterprise_app  (binding HYPERDRIVE_ENTERPRISE)
//
// A config whose binding still has the placeholder ID in deployed.ts is created,
// and its ID printed for that file; one with a real ID is updated with a fresh
// password. Hyperdrive keeps the passwords; the Worker only ever sees
// env.<BINDING>.connectionString.
//
// - Query caching is OFF on every config. Hyperdrive would cache a read by its SQL
//   text and parameters, which do not include the company set by set_config. Company
//   B could then get company A's cached answer to the same query (book lesson 19.9).
// - Neon's DIRECT address (no "-pooler"): Hyperdrive is the pool.
// - Cloudflare's CLI is run with node and no shell, so the password travels in one argument
//   and is never echoed; anything the CLI prints has it blanked out.
import { ownerUrlFromEnv, resetAppRole } from "./app-role-lib.mjs";
import { DEPLOYED } from "../deployed.ts";
import { cf } from "./d1.mjs";
import { ALL, onDatabase } from "./tenant-databases.mjs";

// The placeholders in deployed.ts are nearly all zeros, and no real ID is.
const isPlaceholder = (id) => /^0{24}/.test(id);
const ownerUrl = ownerUrlFromEnv(".env.migrate.deploy");

let failed = false;
for (const tenant of ALL) {
  const existingId = DEPLOYED.hyperdrive[tenant.binding];
  if (existingId === undefined) {
    console.error(`${tenant.binding} is not in deployed.ts. Add it (with the placeholder ID) first.`);
    failed = true;
    continue;
  }
  const updating = !isPlaceholder(existingId);

  const appUrl = onDatabase(await resetAppRole(ownerUrl, tenant.role), tenant.database);
  const { password } = appUrl;
  const body = JSON.stringify({
    name: tenant.config,
    origin: { scheme: "postgres", host: appUrl.hostname, port: 5432, database: tenant.database, user: tenant.role, password },
    caching: { disabled: true },
    // "require" encrypts; "verify-full" would need a CA certificate uploaded to Cloudflare first.
    mtls: { sslmode: "require" },
  });
  const result = cf(["hyperdrive", ...(updating ? ["edit", existingId] : ["create"]), "--body", body]);
  const hide = (text) => (text ?? "").replaceAll(password, "********");
  if (result.status !== 0) {
    console.error(hide(`${result.stdout}${result.stderr}`));
    console.error(`${tenant.config}: ${updating ? "update" : "create"} failed. ${tenant.role}'s new password is already set; run this again.`);
    failed = true;
    continue;
  }
  const made = JSON.parse(result.stdout);
  console.log(`${made.name}: caching disabled: ${made.caching?.disabled === true}, sslmode: ${made.mtls?.sslmode ?? "not said"}`);
  console.log(updating ? `It now uses ${tenant.role}'s new password.` : `Put this ID in deployed.ts for ${tenant.binding} (it is not a secret): ${made.id}`);
}
if (failed) process.exit(1);
