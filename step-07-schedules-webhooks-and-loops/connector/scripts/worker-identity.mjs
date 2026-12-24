// Creates a company, and creates, lists and switches off the AP worker's identities. Only someone who can write to this
// server's D1 database can do it: there is no web page or endpoint for it.
//
//   npm run company:create -- --name "Karachi Foods" --slug karachi-foods
//   npm run worker:create -- --org <organizationId> --company karachi-foods
//   npm run worker:list
//   npm run worker:disable -- --id <ap-worker-...>
//
// Add --remote for the deployed server; without it they use the local one (npm run dev).
//
// Step 06 uses the company:create part. Its runs work with a person's own token from a vault, so no company there has
// a worker identity: that is for work nobody started.
//
// The key never appears on screen: it goes straight into .env.workers, which Git ignores, with this
// server's address beside it. A new worker for the same company takes the old one's place in that file.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEPLOYED } from "../deployed.ts";
import { query } from "./d1.mjs";
import { disableWorkerSql, LIST_WORKERS_SQL, newCompanySql, newWorkerIdentity } from "./worker-identity-lib.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const ENV_FILE = fileURLToPath(new URL("../.env.workers", import.meta.url));

const [action, ...args] = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const remote = args.includes("--remote");
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

/** This server's address, as its own sign-in knows it. */
function serverUrl() {
  if (!remote) return "http://localhost:8787";
  if (DEPLOYED.url.includes("set-at-first-deploy")) fail("The address in deployed.ts is not the deployed server's address yet, so no key was made.");
  return DEPLOYED.url;
}

/** Runs the statements and returns the rows of the last one. */
function d1(statements) {
  try {
    return query(statements, { remote });
  } catch (error) {
    fail(`D1 refused, nothing was saved in the worker's settings.\n${error.message}`);
  }
}

if (action === "create") {
  const company = option("--company");
  let identity;
  try {
    identity = newWorkerIdentity({ organizationId: option("--org"), company });
  } catch (error) {
    fail(`${error.message}\nUsage: npm run worker:create -- --org <organizationId> --company karachi-foods [--remote]`);
  }
  // Never write a key into a file Git could commit.
  try {
    execFileSync("git", ["check-ignore", "-q", ENV_FILE], { cwd: HERE });
  } catch {
    fail(".env.workers is not ignored by Git, so no key was made.");
  }
  const url = serverUrl();
  const [made] = d1(identity.sql);
  if (!made) fail("No company has that ID on this server, so no worker was made.");
  if (made.servers === 0) fail("The server has not started yet. Open it once, switch this worker off, then create it again.");

  const prefix = `AP_WORKER_${company.toUpperCase().replaceAll("-", "_")}`;
  const values = { [`${prefix}_URL`]: url, [`${prefix}_ID`]: identity.clientId, [`${prefix}_KEY`]: identity.clientSecret };
  const kept = (existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "# The AP workers' keys, written by npm run worker:create. Never commit this file or paste it into a chat.\n")
    .split(/\r?\n/)
    .filter((line) => line !== "" && !Object.keys(values).some((key) => line.startsWith(`${key}=`)));
  writeFileSync(ENV_FILE, `${[...kept, ...Object.entries(values).map(([key, value]) => `${key}=${value}`)].join("\n")}\n`);
  console.log(`Made ${identity.clientId} for ${made.company}. Its key is in connector/.env.workers as ${prefix}_KEY (not shown).`);
} else if (action === "company") {
  let sql;
  try {
    sql = newCompanySql({ name: option("--name"), slug: option("--slug") });
  } catch (error) {
    fail(`${error.message}\nUsage: npm run company:create -- --name "Karachi Foods" --slug karachi-foods [--remote]`);
  }
  const [row] = d1(sql);
  console.log(`${row.made ? "Made" : "Already there:"} ${row.name} (${row.slug}), company ID ${row.id}`);
} else if (action === "disable") {
  let sql;
  try {
    sql = disableWorkerSql(option("--id"));
  } catch (error) {
    fail(`${error.message}\nUsage: npm run worker:disable -- --id <ap-worker-...> [--remote]`);
  }
  const [row] = d1(sql);
  if (!row) fail("No worker has that ID on this server.");
  console.log(`${row.name} is off. Its next call is refused.`);
} else if (action === "list") {
  const rows = d1(LIST_WORKERS_SQL);
  if (rows.length === 0) console.log("No workers yet.");
  else console.table(rows);
} else {
  fail("Use one of: npm run company:create, npm run worker:create, npm run worker:list, npm run worker:disable");
}
