// Runs once per `npm test`, in Node.js, before any test file.
//
// The tests need a real Postgres, not a mock: a mock cannot catch a wrong join, a
// missing org_id or a permission the app role should not have. So each run:
// 1. creates its own databases, stockroom_test_<time>_..., on the Neon branch in .env.migrate
//    (my dev branch), as the owner: one for every test file that needs one, so the files run
//    side by side and a bug planted in one is never seen by another;
// 2. runs every migration on it, exactly as `npm run db:migrate` does;
// 3. adds a second company, so the tests can prove one company never sees another's rows;
// 4. hands each file its own addresses (testDatabase in test/context.ts): the Worker's role,
//    and the owner's, for the checks that must bypass the policies. The run logs in to the
//    Worker's role with a login of its own, because the role's password belongs to the Worker
//    that is online;
// 5. drops them all when the run ends (and sweeps any left over from a crashed run).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../scripts/migrate.mjs";
import { seedPayables } from "../scripts/seed-payables-lib.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    testDatabases: Record<string, TestDatabase>;
  }
}

export interface TestDatabase {
  url: string;
  // The owner (BYPASSRLS on Neon) on the same database: only for the checks that must
  // look past the policies, such as the query check and planting bugs.
  ownerUrl: string;
  // The enterprise tier: a second database with one dedicated company, reached as
  // stockroom_enterprise_app, and its owner. Empty for a file that isn't in ENTERPRISE.
  enterpriseUrl: string;
  enterpriseOwnerUrl: string;
}

// The test files that use Postgres, and those of them that use the enterprise tier too.
const FILES = ["data_matrix", "server", "payables", "admin_tools", "context", "cross_tenant", "router", "worker_identity", "runs", "inbox", "changed_bills", "accepted_results", "access_ends"];
const ENTERPRISE = ["admin_tools", "cross_tenant", "router"];

const PREFIX = "stockroom_test_";
const LOGIN_PREFIX = "stockroom_test_login_";
export const OTHER_COMPANY = "test-other-company";
export const WRITER_COMPANY = "test-writer-company";
export const ENTERPRISE_COMPANY = "test-enterprise-company";
// The two companies with supplier invoices (test/payables.test.ts).
export const KARACHI_FOODS = "test-karachi-foods";
export const LAHORE_TRADERS = "test-lahore-traders";

function fromFile(file: string, key: string): string | undefined {
  try {
    return parseEnv(readFileSync(file, "utf8"))[key];
  } catch {
    return undefined;
  }
}

function onDatabase(url: string, database: string): string {
  const copy = new URL(url);
  copy.pathname = `/${database}`;
  return copy.toString();
}

async function asOwner<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function fillShared(testOwnerUrl: string): Promise<void> {
  await migrate(testOwnerUrl, { log: () => undefined });
  // A second company with one sale each in the sheet and the tables. Its names are
  // unmistakable, so a leak into the demo company's answers is easy to spot.
  await asOwner(testOwnerUrl, async (owner) => {
    await owner.query("BEGIN");
    // Row-level security: write as that company, the way every script does.
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [OTHER_COMPANY]);
    await owner.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Secret Category')", [OTHER_COMPANY]);
    await owner.query(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Other Co Secret Customer', 'secret@other.example', 'Gwadar')",
      [OTHER_COMPANY],
    );
    await owner.query(
      `INSERT INTO products (org_id, name, category_id, list_price)
       SELECT $1, 'Secret Product', category_id, 999 FROM categories WHERE org_id = $1`,
      [OTHER_COMPANY],
    );
    await owner.query(
      `INSERT INTO orders (org_id, order_no, order_date, customer_id)
       SELECT $1, 'OTHER-1', DATE '2026-11-15', customer_id FROM customers WHERE org_id = $1`,
      [OTHER_COMPANY],
    );
    await owner.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 3, 999
       FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = $1`,
      [OTHER_COMPANY],
    );
    await owner.query(
      `INSERT INTO staging.flat_sales (org_id, row_no, order_no, order_date, customer_name, customer_email,
         customer_city, product_name, category, quantity, unit_price)
       VALUES ($1, 1, 'OTHER-1', DATE '2026-11-15', 'Other Co Secret Customer', 'secret@other.example',
         'Gwadar', 'Secret Product', 'Secret Category', '3', '999')`,
      [OTHER_COMPANY],
    );
    // Its own settings, unmistakable too, so a leak of settings is easy to spot.
    await owner.query(
      "INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, large_order_threshold, updated_by) VALUES ($1, 'JPY', 4, 777777, 'seed')",
      [OTHER_COMPANY],
    );
    await owner.query("COMMIT");
  });
  // A third company for the write tests: a customer and two products, no orders, so
  // create_order can add some without changing the counts the other tests expect.
  await asOwner(testOwnerUrl, async (owner) => {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [WRITER_COMPANY]);
    await owner.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Hardware')", [WRITER_COMPANY]);
    await owner.query(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Writer Buyer', 'buyer@writer.example', 'Quetta')",
      [WRITER_COMPANY],
    );
    await owner.query(
      `INSERT INTO products (org_id, name, category_id, list_price)
       SELECT $1, p.name, c.category_id, p.price FROM categories c,
         (VALUES ('Widget', 100.00), ('Gadget', 250.50)) AS p(name, price)
       WHERE c.org_id = $1`,
      [WRITER_COMPANY],
    );
    await owner.query("COMMIT");
  });
  // Two companies with the seeded supplier invoices, orders and receipts.
  await asOwner(testOwnerUrl, async (owner) => {
    await seedPayables(owner, KARACHI_FOODS, "karachi-foods");
    await seedPayables(owner, LAHORE_TRADERS, "lahore-traders");
  });
}

async function fillEnterprise(testEnterpriseOwnerUrl: string): Promise<void> {
  // The enterprise tier's own database: the same migrations, then one dedicated
  // company with one unmistakable sale, and a customer and product for create_order.
  // (The migrations also put the demo rows there; RLS hides them from this company.)
  await migrate(testEnterpriseOwnerUrl, { log: () => undefined });
  await asOwner(testEnterpriseOwnerUrl, async (owner) => {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [ENTERPRISE_COMPANY]);
    await owner.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Enterprise Category')", [ENTERPRISE_COMPANY]);
    await owner.query(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Enterprise Secret Customer', 'buyer@enterprise.example', 'Sialkot')",
      [ENTERPRISE_COMPANY],
    );
    await owner.query(
      `INSERT INTO products (org_id, name, category_id, list_price)
       SELECT $1, 'Enterprise Product', category_id, 5000 FROM categories WHERE org_id = $1`,
      [ENTERPRISE_COMPANY],
    );
    await owner.query(
      `INSERT INTO orders (org_id, order_no, order_date, customer_id)
       SELECT $1, 'ENT-1', DATE '2026-11-20', customer_id FROM customers WHERE org_id = $1`,
      [ENTERPRISE_COMPANY],
    );
    await owner.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 2, 5000
       FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = $1`,
      [ENTERPRISE_COMPANY],
    );
    await owner.query("COMMIT");
  });
  }

export default async function setup(project: TestProject) {
  const ownerUrl = process.env.MIGRATION_DATABASE_URL ?? fromFile(".env.migrate", "MIGRATION_DATABASE_URL");
  if (!ownerUrl) {
    throw new Error("The tests need a real Postgres. Fill MIGRATION_DATABASE_URL in .env.migrate, then run `npm run db:migrate` and `npm run db:tenants`.");
  }

  const stamp = Date.now();
  const password = randomBytes(24).toString("base64url");
  const logins = [
    { login: `${LOGIN_PREFIX}${stamp}`, role: "stockroom_app" },
    { login: `${LOGIN_PREFIX}${stamp}_ent`, role: "stockroom_enterprise_app" },
  ];
  const [appUrl, enterpriseAppUrl] = logins.map(({ login }) => Object.assign(new URL(ownerUrl), { username: login, password }).href) as [string, string];
  const sharedName = (file: string) => `${PREFIX}${stamp}_${file}`;
  const enterpriseName = (file: string) => `${PREFIX}${stamp}_${file}_ent`;
  // `npx vitest run test/tenancy/runs.test.ts` needs the databases of that one file. Without a file name: all of them.
  const named = FILES.filter((file) => process.argv.some((word) => word.endsWith(`${file.replaceAll("_", "-")}.test.ts`)));
  const needed = named.length > 0 ? named : FILES;
  const databases = [
    ...needed.map((file) => ({ name: sharedName(file), role: "stockroom_app", fill: fillShared })),
    ...needed.filter((file) => ENTERPRISE.includes(file)).map((file) => ({ name: enterpriseName(file), role: "stockroom_enterprise_app", fill: fillEnterprise })),
  ];
  const dropDatabases = () =>
    asOwner(ownerUrl, async (owner) => {
      for (const { name } of databases) await owner.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      for (const { login } of logins) await owner.query(`DROP ROLE IF EXISTS "${login}"`);
    });
  await asOwner(ownerUrl, async (owner) => {
    // Sweep databases left by a run that crashed more than an hour ago. Only names
    // this setup creates are ever dropped.
    const leftovers = await owner.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname LIKE $1", [`${PREFIX}%`]);
    for (const { datname } of leftovers.rows) {
      const match = /^(\d+)(_[a-z_]+)?$/.exec(datname.slice(PREFIX.length));
      if (match && Date.now() - Number(match[1]) > 60 * 60 * 1000) {
        await owner.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      }
    }
    const oldLogins = await owner.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE rolname ~ $1", [`^${LOGIN_PREFIX}[0-9]+(_ent)?$`]);
    for (const { rolname } of oldLogins.rows) {
      if (Date.now() - Number.parseInt(rolname.slice(LOGIN_PREFIX.length)) > 60 * 60 * 1000) await owner.query(`DROP ROLE IF EXISTS "${rolname}"`);
    }
  });

  try {
    await asOwner(ownerUrl, async (owner) => {
      for (const { login, role } of logins) {
        await owner.query(`CREATE ROLE "${login}" LOGIN PASSWORD '${password}' NOBYPASSRLS IN ROLE ${role}`);
        // From its first query on it is the Worker's role itself, not only a member of it.
        await owner.query(`ALTER ROLE "${login}" SET role = '${role}'`);
      }
      for (const { name, role } of databases) {
        // A database name cannot be a $1 parameter; it is built from fixed parts and a number.
        await owner.query(`CREATE DATABASE "${name}"`);
        // The same CONNECT lock as `npm run db:tenants`: each Worker role opens only its own database.
        await owner.query(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC`);
        await owner.query(`GRANT CONNECT ON DATABASE "${name}" TO ${role}`);
      }
    });
    // All at once: nearly all of this time is waiting for a database on another continent. (Copying a
    // finished one would be quicker still, but Neon keeps a connection of its own on it, so Postgres refuses.)
    const filled = await Promise.allSettled(databases.map(({ name, fill }) => fill(onDatabase(ownerUrl, name))));
    for (const each of filled) if (each.status === "rejected") throw each.reason;
  } catch (error) {
    await dropDatabases();
    throw error;
  }

  project.provide(
    "testDatabases",
    Object.fromEntries(
      needed.map((file) => [
        file,
        {
          url: onDatabase(appUrl, sharedName(file)),
          ownerUrl: onDatabase(ownerUrl, sharedName(file)),
          enterpriseUrl: ENTERPRISE.includes(file) ? onDatabase(enterpriseAppUrl, enterpriseName(file)) : "",
          enterpriseOwnerUrl: ENTERPRISE.includes(file) ? onDatabase(ownerUrl, enterpriseName(file)) : "",
        },
      ]),
    ),
  );
  return async () => {
    await dropDatabases();
  };
}
