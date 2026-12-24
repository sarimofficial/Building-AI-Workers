// Gives Stockroom's portal its identity on this server, or a new key when it already has one. Only someone who can
// write to this server's D1 database can do it.
//
//   npm run portal:create                              the local server and the local portal
//   npm run portal:create -- --remote --portal https://…   the deployed ones
//
// The key never appears on screen. It goes into ../portal/.dev.vars, or ../portal/.env.deploy for the deployed portal,
// where the portal's own deploy picks it up. Git ignores both. The old key stops working at once.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { query } from "./d1.mjs";
import { portalClientSql } from "./portal-client-lib.mjs";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const portal = args.includes("--portal") ? args[args.indexOf("--portal") + 1] : remote ? undefined : "http://localhost:8789";
const FILE = fileURLToPath(new URL(remote ? "../../portal/.env.deploy" : "../../portal/.dev.vars", import.meta.url));

/** Puts the key in the file and leaves its other lines alone. */
function save(name, value) {
  const kept = (existsSync(FILE) ? readFileSync(FILE, "utf8") : "").split(/\r?\n/).filter((line) => line && !line.startsWith(`${name}=`));
  writeFileSync(FILE, `${[...kept, `${name}=${value}`].join("\n")}\n`, { mode: 0o600 });
}

try {
  if (!portal) throw new Error("Add the deployed portal's address: npm run portal:create -- --remote --portal https://…");
  const { clientSecret, sql } = portalClientSql(portal);
  // Never write a key into a file Git could commit.
  execFileSync("git", ["check-ignore", "-q", FILE]);
  const [{ servers }] = query(sql, { remote });
  save("PORTAL_CLIENT_SECRET", clientSecret);
  if (servers === 0) throw new Error("The key is saved, but this server has not started yet. Open its address once, then run this again.");
  console.log(`The portal at ${portal} has a new key, saved in ${remote ? "portal/.env.deploy" : "portal/.dev.vars"} (not shown).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
