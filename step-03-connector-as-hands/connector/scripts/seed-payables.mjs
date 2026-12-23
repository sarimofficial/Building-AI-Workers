// Gives one real company the made-up supplier invoices of Karachi Foods or Lahore Traders.
//
//   npm run db:seed:payables -- --org <organizationId> --company karachi-foods
//
// The organization ID is the company's ID in Better Auth (the D1 "organization" table), and the org_id
// in its tokens. A company that already has supplier invoices is left alone.
import pg from "pg";
import { ownerUrlFromEnv } from "./app-role-lib.mjs";
import { SEED_COMPANIES, seedPayables } from "./seed-payables-lib.mjs";

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const org = option("--org");
const company = option("--company");
if (!org || !/^[A-Za-z0-9_-]{8,64}$/.test(org) || !SEED_COMPANIES.includes(company)) {
  console.error(`Usage: npm run db:seed:payables -- --org <organizationId> --company <${SEED_COMPANIES.join(" | ")}>`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: ownerUrlFromEnv("the environment file") });
client.on("error", (error) => console.error("Postgres connection error:", error.message));
await client.connect();
try {
  const added = await seedPayables(client, org, company);
  console.log(added === 0 ? `Company ${org} already has supplier invoices. Nothing added.` : `Done: ${added} invoices of ${company} now belong to company ${org}.`);
} catch (error) {
  console.error(`Seed failed, nothing was added: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
