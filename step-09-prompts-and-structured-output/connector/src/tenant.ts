import { Client } from "pg";
import type { TenantContext } from "./tenancy/context";

// The ONLY way the tools reach the sales database. Each call:
// 1. opens a connection (through Hyperdrive in production; a Worker may not keep a
//    connection between requests, and Hyperdrive makes a new one cheap),
// 2. starts a transaction (READ ONLY for the read tools),
// 3. sets the company and the person for THIS transaction only, from the verified token:
//    set_config('app.tenant_id', $1, true). The `true` means "local to the
//    transaction", so when Hyperdrive hands the connection to someone else both
//    settings are already gone (book lesson 19.9),
// 4. runs the tool's queries, commits (or rolls back on any error) and closes.
//
// Row-level security (db/migrations/0007) then shows each query only the rows whose
// org_id equals app.tenant_id, and refuses to write any other. With no company set,
// current_setting returns NULL and every query sees nothing: it fails closed. The vaults and
// runs (0010) belong to one person, so their rows must match app.user_id too.
export async function forTenant<T>(
  connectionString: string,
  caller: Pick<TenantContext, "orgId"> & { userId?: string },
  work: (db: Client) => Promise<T>,
  { readOnly }: { readOnly: boolean },
): Promise<T> {
  const client = new Client({ connectionString });
  let closing = false;
  // Without a listener, a connection dropped by the server becomes an unhandled
  // error that crashes the request. Once we close it ourselves, the Workers runtime
  // reports "socket has been closed": expected, so not logged.
  client.on("error", (error) => {
    if (!closing) console.error("Postgres connection error:", error.message);
  });
  await client.connect();
  try {
    await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [caller.orgId, caller.userId ?? ""]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } finally {
    closing = true;
    await client.end().catch(() => undefined);
  }
}
