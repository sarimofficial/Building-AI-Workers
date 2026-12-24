import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newHostKey } from "../../agent/src/host-key.ts";

// Writes the settings files that Git ignores, for a machine that has none: GitHub's. Every key is made here and lives as
// long as that machine. DATABASE_URL is the owner of an empty Postgres that lives just as long.
//
//   node cli/ci-settings.ts
const database = process.env.DATABASE_URL;
if (!process.env.CI || !database) throw new Error("This is only for CI, with DATABASE_URL set.");
if (!["localhost", "127.0.0.1"].includes(new URL(database).hostname)) throw new Error("DATABASE_URL has to be on this machine.");
const key = () => randomBytes(32).toString("base64url");
const host = newHostKey(Date.now());
// The connector's local door to a database refuses an address without a password. This database asks for none, so any will do.
const withPassword = Object.assign(new URL(database), { password: key() }).href;

const FILES: Record<string, Record<string, string>> = {
  "connector/.dev.vars": { BETTER_AUTH_URL: "http://localhost:8787", BETTER_AUTH_SECRET: key() },
  "connector/.env.migrate": { MIGRATION_DATABASE_URL: database },
  "connector/.env.dev": { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: withPassword, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE: withPassword },
  "agent/.dev.vars": { HOST_API_KEY: host, VAULT_KEY: key() },
  "agent/.env": { AGENT_HOST_LOCAL_KEY: host },
  "portal/.dev.vars": { HOST_API_KEY: host, PORTAL_CLIENT_SECRET: key(), WEBHOOK_SIGNING_SECRET: key() },
};
for (const [file, values] of Object.entries(FILES)) {
  const path = join(import.meta.dirname, "../..", file);
  if (existsSync(path)) throw new Error(`${file} is already there.`);
  writeFileSync(path, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600 });
}
console.log(`Made ${Object.keys(FILES).join(", ")}.`);
