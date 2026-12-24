// The four accounts payable tools, the tables behind them (db/migrations/0009), and proof that a
// Karachi Foods token can't read any Lahore Traders row through any of them, or the other way round.
//
// Both companies are on the shared tier, the harder case: their rows sit in the same tables, so only
// row-level security and the queries' own filters keep them apart. Each is reached the way production
// reaches it: token claims -> resolveTenant (membership from D1) -> the tenant router -> the tools.
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth-options";
import { encodeCursor } from "../src/orders";
import {
  FIND_INVOICES_SQL,
  INVOICE_LINES_SQL,
  LIST_OPEN_INVOICES_SQL,
  ORDER_PROGRESS_SQL,
  PURCHASE_ORDER_LINES_SQL,
  PURCHASE_ORDER_SQL,
  RECEIPTS_SQL,
} from "../src/payables";
import { createServer } from "../src/server";
import { resolveTenant } from "../src/tenancy/context";
import { salesDatabaseFor } from "../src/tenancy/router";
import { forTenant } from "../src/tenant";
import { testDatabase, testServices } from "./context";

const APP_URL = testDatabase("payables").url; // stockroom_app, as the Worker connects
const OWNER_URL = testDatabase("payables").ownerUrl; // the owner, who sees past the policies
const KARACHI = "test-karachi-foods";
const LAHORE = "test-lahore-traders";
const TOOLS = ["list_open_invoices", "get_invoice", "get_purchase_order", "get_goods_receipt"];
const TABLES = [
  "suppliers",
  "purchase_orders",
  "purchase_order_lines",
  "goods_receipts",
  "goods_receipt_lines",
  "supplier_invoices",
  "supplier_invoice_lines",
  "supplier_credits",
];

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: { text: string }[];
}
type Tool = (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;
interface ToolInfo {
  name: string;
  annotations?: { readOnlyHint?: boolean };
  inputSchema: { properties?: Record<string, unknown>; additionalProperties?: unknown };
}

async function connect(userId: string, orgId: string) {
  const resolved = await resolveTenant(env.DB, { sub: userId, [ORG_CLAIM]: orgId }, ORG_CLAIM);
  if (!resolved.ok) throw new Error(resolved.message);
  const route = salesDatabaseFor({ HYPERDRIVE: { connectionString: APP_URL } }, resolved.context);
  if (!route.ok) throw new Error(route.message);
  const handler = createMcpHandler(() => createServer(env.DB, route.connectionString, resolved.context, testServices()), { route: "/mcp" });
  async function rpc<T>(method: string, params: unknown): Promise<T> {
    const response = await handler.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const body = await response.text();
    const json = body.startsWith("{") ? body : body.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
    return (JSON.parse(json) as { result: T }).result;
  }
  const tool: Tool = (name, args = {}) => rpc<ToolResult>("tools/call", { name, arguments: args });
  return { rpc, tool };
}

// Runs work as the owner inside one company's transaction, then undoes it all, so no test changes another's data.
async function undone<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: OWNER_URL });
  db.on("error", () => undefined);
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await work(db);
  } finally {
    await db.query("ROLLBACK").catch(() => undefined);
    await db.end();
  }
}

const ok = (result: ToolResult) => {
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent!;
};
const numbersOf = (page: Record<string, unknown>) => (page.invoices as { invoice_number: string }[]).map((invoice) => invoice.invoice_number);

let karachi: Awaited<ReturnType<typeof connect>>;
let lahore: Awaited<ReturnType<typeof connect>>;

beforeAll(async () => {
  const now = new Date().toISOString();
  const member = async (orgId: string, name: string) => {
    const userId = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').bind(orgId, name, orgId, now).run();
    await env.DB.prepare('INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, ?, ?)')
      .bind(userId, name, `${userId}@payables.example`, now, now)
      .run();
    await env.DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), orgId, userId, "member", now)
      .run();
    return connect(userId, orgId);
  };
  karachi = await member(KARACHI, "Karachi Foods");
  lahore = await member(LAHORE, "Lahore Traders");
});

describe("the four accounts payable tools", () => {
  it("only read, and have no field for a company or a user", async () => {
    const { tools } = await karachi.rpc<{ tools: ToolInfo[] }>("tools/list", {});
    const payables = tools.filter((tool) => TOOLS.includes(tool.name));
    expect(payables.map((tool) => tool.name).sort()).toEqual([...TOOLS].sort());
    for (const tool of payables) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(field, tool.name).not.toMatch(/org|company|tenant|user|member/i);
      }
    }
  });

  it("refuse a call that names a company anyway", async () => {
    for (const [name, args] of [
      ["list_open_invoices", {}],
      ["get_invoice", { invoice_number: "IRM-1203" }],
      ["get_purchase_order", { po_number: "KF-2006" }],
      ["get_goods_receipt", { po_number: "KF-2006" }],
    ] as const) {
      ok(await karachi.tool(name, args)); // works without it, so only the extra field is refused
      for (const field of ["org_id", "company", "tenant_id", "user_id"]) {
        const reply = await karachi.tool(name, { ...args, [field]: LAHORE });
        expect(reply?.isError ?? true, `${name} with ${field}`).toBe(true);
      }
    }
  });

  it("list every open invoice once, oldest first, across pages", async () => {
    const seen: string[] = [];
    const dates: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = ok(await karachi.tool("list_open_invoices", { limit: 4, ...(cursor ? { cursor } : {}) }));
      seen.push(...numbersOf(page));
      dates.push(...(page.invoices as { invoice_date: string }[]).map((invoice) => invoice.invoice_date));
      cursor = page.next_cursor as string | null;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(4); // 4 + 4 + 4 + 3
    expect(seen).toHaveLength(15);
    expect(new Set(seen).size).toBe(15);
    expect(dates).toEqual([...dates].sort());
    expect(seen).toContain("WAPSI-41"); // a credit paper arrives like any invoice
  });

  it("refuse a cursor that was made up, made for another company or made by another list", async () => {
    const position = { d: "2026-12-01", i: 1 };
    ok(await karachi.tool("list_open_invoices", { cursor: await encodeCursor(KARACHI, position, "list_open_invoices") }));
    for (const cursor of ["nonsense", await encodeCursor(LAHORE, position, "list_open_invoices"), await encodeCursor(KARACHI, position)]) {
      expect((await karachi.tool("list_open_invoices", { cursor })).isError).toBe(true);
    }
  });

  it("return an invoice as the supplier wrote it, and say so plainly when there is none", async () => {
    expect(ok(await karachi.tool("get_invoice", { invoice_number: "WAPSI-41" }))).toEqual({
      invoice_number: "WAPSI-41",
      supplier_id: "S-104",
      supplier: expect.any(String),
      po_number: null,
      invoice_date: "2026-12-12",
      total: 19200,
      notes: "WAPSI PARCHI. Hamare bill SSH-219 mein se yeh raqam kam kar dein. Naya bill nahi hai.",
      status: "open",
      lines: [{ sku: null, description: "Lal mirch powder, 1 kg, carton of 12 - wapsi, 2 carton geelay", quantity: 2, unit_price: 9600 }],
    });
    const missing = await karachi.tool("get_invoice", { invoice_number: "NO-SUCH-1" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("No invoice NO-SUCH-1 was found in your company");
  });

  it("return a purchase order with the agreed prices", async () => {
    expect(ok(await karachi.tool("get_purchase_order", { po_number: "KF-2006" }))).toMatchObject({
      po_number: "KF-2006",
      supplier_id: "S-101",
      lines: [{ sku: "RICE-25", quantity: 120, unit_price: 7200 }],
    });
    expect((await karachi.tool("get_purchase_order", { po_number: "KF-9999" })).isError).toBe(true);
  });
});

describe("short shipments: the receipt keeps its day, the order gives the answer", () => {
  it("one short delivery: 104 of 120 arrived, so 16 are short", async () => {
    expect(ok(await karachi.tool("get_goods_receipt", { po_number: "KF-2006" }))).toEqual({
      po_number: "KF-2006",
      order_lines: [{ sku: "RICE-25", ordered: 120, received: 104, short_now: 16 }],
      receipts: [{ receipt_number: "GR-506", received_date: "2026-12-03", lines: [{ sku: "RICE-25", quantity_received: 104, short_that_day: 16 }] }],
      next_page: null,
    });
  });

  it("two deliveries: the first still says 20 short, but nothing is short now", async () => {
    const result = ok(await karachi.tool("get_goods_receipt", { po_number: "KF-2011" }));
    expect(result.order_lines).toEqual([{ sku: "RICE-BR", ordered: 50, received: 50, short_now: 0 }]);
    const receipts = result.receipts as { lines: { quantity_received: number; short_that_day: number }[] }[];
    expect(receipts.map((receipt) => [receipt.lines[0]!.quantity_received, receipt.lines[0]!.short_that_day])).toEqual([[30, 20], [20, 0]]);
  });

  it("nothing delivered yet: no receipts, and everything is short", async () => {
    const result = ok(await karachi.tool("get_goods_receipt", { po_number: "KF-2013" }));
    expect(result.receipts).toEqual([]);
    expect(result.order_lines).toEqual([{ sku: "OIL-5", ordered: 30, received: 0, short_now: 30 }]);
  });

  it("one item short on an order of two", async () => {
    const result = ok(await lahore.tool("get_goods_receipt", { po_number: "LT-7003" }));
    expect((result.order_lines as { sku: string; short_now: number }[]).map((line) => [line.sku, line.short_now]).sort()).toEqual([["JUICE-1", 0], ["WATER-1", 30]]);
  });
});

describe("duplicate invoices", () => {
  const add = (db: Client, invoice: { number: string; date: string; supplier?: string }) =>
    db.query("INSERT INTO supplier_invoices (org_id, supplier_id, invoice_number, invoice_date, po_number, total) VALUES ($1, $2, $3, $4, 'KF-2005', 690000)", [
      KARACHI,
      invoice.supplier ?? "S-105",
      invoice.number,
      invoice.date,
    ]);

  it("the same number, supplier and year is refused, even with another date", async () => {
    await expect(undone(KARACHI, (db) => add(db, { number: "MSD-5510", date: "2026-12-20" }))).rejects.toMatchObject({
      constraint: "supplier_invoices_same_number_same_year",
    });
  });

  it("the same number is saved for the next year, for another supplier, and for another company", async () => {
    await undone(KARACHI, async (db) => {
      await add(db, { number: "MSD-5510", date: "2027-01-05" });
      await add(db, { number: "MSD-5510", date: "2026-12-20", supplier: "S-104" });
    });
    await undone(LAHORE, (db) =>
      db.query("INSERT INTO supplier_invoices (org_id, supplier_id, invoice_number, invoice_date, total) VALUES ($1, 'S-201', 'MSD-5510', '2026-12-20', 1)", [LAHORE]),
    );
  });

  it("the same goods under a new number are saved, for the worker to catch", async () => {
    const numbers = numbersOf(ok(await karachi.tool("list_open_invoices", { limit: 50 })));
    expect(numbers).toEqual(expect.arrayContaining(["MSD-5510", "MSD-5547"]));
  });

  it("get_invoice asks which one when a number was used twice, and then finds it", async () => {
    // Saved for real, because the tool reads through its own connection. Removed again below.
    const owner = new Client({ connectionString: OWNER_URL });
    owner.on("error", () => undefined);
    await owner.connect();
    const asKarachi = async (sql: string) => {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [KARACHI]);
      await owner.query(sql, [KARACHI]);
      await owner.query("COMMIT");
    };
    await asKarachi("INSERT INTO supplier_invoices (org_id, supplier_id, invoice_number, invoice_date, total, status) VALUES ($1, 'S-105', 'MSD-5510', '2027-01-05', 5, 'rejected')");
    try {
      const both = await karachi.tool("get_invoice", { invoice_number: "MSD-5510" });
      expect(both.isError).toBe(true);
      expect(both.content[0]!.text).toContain("supplier_id S-105, year 2027; supplier_id S-105, year 2026");
      expect(ok(await karachi.tool("get_invoice", { invoice_number: "MSD-5510", year: 2026 })).total).toBe(690000);
    } finally {
      await asKarachi("DELETE FROM supplier_invoices WHERE org_id = $1 AND invoice_number = 'MSD-5510' AND invoice_year = 2027");
      await owner.end();
    }
  });
});

describe("what do we owe this supplier after credits?", () => {
  const balance = async (db: Client) =>
    (await db.query("SELECT approved::float8 AS approved, to_check::float8 AS to_check FROM supplier_balances WHERE org_id = $1 AND supplier_id = 'S-104'", [KARACHI])).rows[0] as {
      approved: number;
      to_check: number;
    };
  const idOf = async (db: Client, number: string) =>
    (await db.query<{ invoice_id: number }>("SELECT invoice_id FROM supplier_invoices WHERE org_id = $1 AND invoice_number = $2", [KARACHI, number])).rows[0]!.invoice_id;
  const setStatus = (db: Client, number: string, status: string) =>
    db.query("UPDATE supplier_invoices SET status = $3 WHERE org_id = $1 AND invoice_number = $2", [KARACHI, number, status]);
  const credit = (db: Client, invoice: number, paper: number, supplier = "S-104") =>
    db.query("INSERT INTO supplier_credits (org_id, supplier_id, invoice_id, paper_invoice_id, amount, approved_by) VALUES ($1, $2, $3, $4, 19200, 'finance manager')", [
      KARACHI,
      supplier,
      invoice,
      paper,
    ]);

  it("keeps what is approved apart from what is still to check", async () => {
    await undone(KARACHI, async (db) => {
      const start = await balance(db);
      expect(start.approved).toBe(0); // nobody has approved anything yet
      expect(start.to_check).toBeGreaterThanOrEqual(240000 + 19200);

      await setStatus(db, "SSH-219", "approved");
      expect(await balance(db)).toEqual({ approved: 240000, to_check: start.to_check - 240000 });

      await setStatus(db, "WAPSI-41", "credit");
      await credit(db, await idOf(db, "SSH-219"), await idOf(db, "WAPSI-41"));
      expect(await balance(db)).toEqual({ approved: 220800, to_check: start.to_check - 240000 - 19200 });

      // The supplier's invoice itself never changed.
      expect((await db.query("SELECT total::float8 AS total FROM supplier_invoices WHERE org_id = $1 AND invoice_number = 'SSH-219'", [KARACHI])).rows).toEqual([{ total: 240000 }]);
    });
  });

  it("refuses to credit one paper twice, or against another supplier's invoice", async () => {
    await expect(
      undone(KARACHI, async (db) => {
        const [invoice, paper] = [await idOf(db, "SSH-219"), await idOf(db, "WAPSI-41")];
        await credit(db, invoice, paper);
        await credit(db, invoice, paper);
      }),
    ).rejects.toThrow(/duplicate key/);
    await expect(undone(KARACHI, async (db) => credit(db, await idOf(db, "MSD-5510"), await idOf(db, "WAPSI-41")))).rejects.toThrow(/foreign key/);
  });

  it("shows the Worker only its own company's suppliers", async () => {
    for (const [orgId, first] of [[KARACHI, "S-1"], [LAHORE, "S-2"]] as const) {
      const rows = await forTenant(APP_URL, { orgId }, async (db) => (await db.query<{ org_id: string; supplier_id: string }>("SELECT org_id, supplier_id FROM supplier_balances")).rows, { readOnly: true });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.org_id === orgId && row.supplier_id.startsWith(first))).toBe(true);
    }
  });
});

describe("one company can't reach the other", () => {
  interface Own {
    invoices: string[];
    orders: string[];
    texts: string[];
  }
  // What the owner sees of a company. The other company's answers must hold none of it.
  const ownOf = (orgId: string) =>
    undone(orgId, async (db): Promise<Own> => {
      const column = async (sql: string) => (await db.query<{ v: string }>(sql, [orgId])).rows.map((row) => row.v);
      const invoices = await column("SELECT invoice_number AS v FROM supplier_invoices WHERE org_id = $1");
      const orders = await column("SELECT po_number AS v FROM purchase_orders WHERE org_id = $1");
      const names = await column("SELECT name AS v FROM suppliers WHERE org_id = $1");
      const receipts = await column("SELECT receipt_number AS v FROM goods_receipts WHERE org_id = $1");
      return { invoices, orders, texts: [...invoices, ...orders, ...names, ...receipts, orgId] };
    });

  it("through any of the four tools, with every number the other company has", { timeout: 120_000 }, async () => {
    const own = { karachi: await ownOf(KARACHI), lahore: await ownOf(LAHORE) };
    expect(own.karachi.texts.filter((text) => own.lahore.texts.includes(text))).toEqual([]); // nothing shared, so any match is a leak
    const failures: string[] = [];
    for (const [me, tool, mine, theirs] of [
      ["Karachi", karachi.tool, own.karachi, own.lahore],
      ["Lahore", lahore.tool, own.lahore, own.karachi],
    ] as const) {
      const list = ok(await tool("list_open_invoices", { limit: 50 }));
      expect(numbersOf(list).sort()).toEqual([...mine.invoices].sort());
      for (const text of theirs.texts) if (JSON.stringify(list).includes(text)) failures.push(`${me}'s list shows ${text}`);

      const probes = [
        ...theirs.invoices.map((number) => ["get_invoice", { invoice_number: number }, number] as const),
        ...theirs.orders.flatMap((number) => [["get_purchase_order", { po_number: number }, number] as const, ["get_goods_receipt", { po_number: number }, number] as const]),
      ];
      expect(probes.length).toBeGreaterThan(35);
      const answers = await inBatches(probes, 8, async ([name, args, asked]) => ({ name, asked, result: await tool(name, args) }));
      for (const { name, asked, result } of answers) {
        if (!result.isError || !result.content[0]!.text.includes("was found in your company")) failures.push(`${me}: ${name}(${asked}) answered ${result.content[0]?.text}`);
        // Its own question echoed back is not a leak; anything else of theirs is.
        for (const text of theirs.texts) if (text !== asked && !asked.includes(text) && JSON.stringify(result).includes(text)) failures.push(`${me}: ${name}(${asked}) shows ${text}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("with no WHERE clause at all, and sees nothing when no company is set", async () => {
    const seen = (orgId: string) =>
      forTenant(
        APP_URL,
        { orgId },
        async (db) => {
          const companies: Record<string, string[]> = {};
          for (const table of TABLES) companies[table] = (await db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`)).rows.map((row) => row.org_id);
          return companies;
        },
        { readOnly: true },
      );
    for (const orgId of [KARACHI, LAHORE]) {
      const companies = await seen(orgId);
      // No credits yet: a credits row needs a person's approval.
      for (const table of TABLES) expect(companies[table], table).toEqual(table === "supplier_credits" ? [] : [orgId]);
    }
    for (const companies of Object.values(await seen(""))) expect(companies).toEqual([]);
  });

  it("because each query filters by company itself, even for the owner, who skips the policies", async () => {
    // Row-level security would hide a query that forgot its company filter, so ask as the owner.
    const number = "MSD-5510";
    await undone(LAHORE, async (db) => {
      const id = (await db.query<{ invoice_id: number }>("SELECT invoice_id FROM supplier_invoices WHERE org_id = $1 AND invoice_number = $2", [KARACHI, number])).rows[0]!.invoice_id;
      const checks: [string, unknown[]][] = [
        [FIND_INVOICES_SQL, [LAHORE, number, null, null]],
        [INVOICE_LINES_SQL, [LAHORE, id]],
        [PURCHASE_ORDER_SQL, [LAHORE, "KF-2006"]],
        [PURCHASE_ORDER_LINES_SQL, [LAHORE, "KF-2006"]],
        [ORDER_PROGRESS_SQL, [LAHORE, "KF-2006"]],
        [RECEIPTS_SQL, [LAHORE, "KF-2006", 20, 0]],
      ];
      for (const [sql, params] of checks) {
        expect((await db.query(sql, params)).rows, sql).toEqual([]);
        expect((await db.query(sql, [KARACHI, ...params.slice(1)])).rows.length, sql).toBeGreaterThan(0); // and it does find the owner's row
      }
      const list = (await db.query<{ invoice_number: string }>(LIST_OPEN_INVOICES_SQL, [LAHORE, null, null, 100])).rows;
      expect(list).toHaveLength(15);
    });
  });
});

describe("the Worker's role and the accounts payable tables", () => {
  it("may read them and change nothing", async () => {
    const rights = await undone(KARACHI, async (db) =>
      (
        await db.query<{ t: string; rights: string[] }>(
          `SELECT t, array(SELECT r FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) r
                           WHERE has_table_privilege('stockroom_app', 'public.' || t, r)) AS rights
           FROM unnest($1::text[]) t`,
          [[...TABLES, "supplier_balances"]],
        )
      ).rows,
    );
    expect(rights).toHaveLength(9);
    for (const row of rights) expect(row.rights, row.t).toEqual(["SELECT"]);
  });
});

async function inBatches<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < items.length; at += size) results.push(...(await Promise.all(items.slice(at, at + size).map(work))));
  return results;
}
