// Runs Cloudflare's CLI on this Worker's own D1 database, the one in deployed.ts.
// Local unless asked for --remote: `cf d1` alone would do the opposite.
//
//   npm run db:migrate:local     the tables in migrations/, on this computer
//   npm run db:migrate:remote    the same, at Cloudflare
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEPLOYED } from "../deployed.ts";

const HERE = fileURLToPath(new URL("..", import.meta.url));
// Run with node and no shell, so every value travels as one argument.
const CF = fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url));

export function cf(args, options = {}) {
  return spawnSync(process.execPath, [CF, ...args], { cwd: HERE, encoding: "utf8", shell: false, ...options });
}

// The session matrix (../portal/matrix) has a local database of its own, so it never touches the one you work with.
const local = () => ["--local", ...(process.env.LSIW_STATE_DIR ? ["--persist-to", process.env.LSIW_STATE_DIR] : [])];

/** Runs the statements and returns the rows of the last one. */
export function query(statements, { remote }) {
  // "raw", because "query" has no local form. It gives columns and rows apart.
  const { status, stdout, stderr } = cf(["d1", "raw", DEPLOYED.d1, "--sql", statements.join(";\n"), ...(remote ? [] : local())]);
  if (status !== 0) throw new Error(`${stdout}${stderr}`.trim() || "The Cloudflare CLI stopped without a reason.");
  const { columns, rows } = JSON.parse(stdout).at(-1).results;
  return rows.map((row) => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "migrate") {
    console.error("Use npm run db:migrate:local or npm run db:migrate:remote.");
    process.exit(1);
  }
  const remote = process.argv.includes("--remote");
  process.exit(cf(["d1", "migrations", "apply", DEPLOYED.d1, ...(remote ? [] : local())], { stdio: "inherit" }).status ?? 1);
}
