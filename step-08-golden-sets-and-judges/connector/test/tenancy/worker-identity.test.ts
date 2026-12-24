// The AP worker's own identity (step 03): one company, four tools that only read, a short token,
// and a switch that works at once. Every token here comes from the real token endpoint, and the
// worker's row from the same SQL as `npm run worker:create`.
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { beforeAll, describe, expect, it } from "vitest";
import { disableWorkerSql, LIST_WORKERS_SQL, newCompanySql, newWorkerIdentity } from "../../scripts/worker-identity-lib.mjs";
import { ORG_CLAIM } from "../../src/auth-options";
import { createServer } from "../../src/server";
import { resolveTenant } from "../../src/tenancy/context";
import { testDatabase, testServices } from "../context";
import { claimsOf, connectAsPerson, mcp, register, tokenRequest } from "../oauth";

const DATABASE_URL = testDatabase("worker_identity").url;
// Seeded with the bootcamp's supplier invoices by test/global-setup.ts.
const KARACHI = "test-karachi-foods";
const LAHORE = "test-lahore-traders";
const FOUR = ["get_goods_receipt", "get_invoice", "get_purchase_order", "list_open_invoices"];

const run = async (statements: string[]) => {
  let rows: Record<string, unknown>[] = [];
  for (const sql of statements) rows = (await env.DB.prepare(sql).all()).results;
  return rows;
};
async function addCompany(id: string) {
  await env.DB.prepare('INSERT OR IGNORE INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)')
    .bind(id, id, id, new Date().toISOString())
    .run();
  return id;
}
async function addWorker(organizationId: string) {
  const worker = newWorkerIdentity({ organizationId, company: "karachi-foods" });
  return { ...worker, rows: await run(worker.sql) };
}
type Worker = { clientId: string; clientSecret: string };
const askToken = (worker: Worker, extra: Record<string, string> = {}, key = worker.clientSecret) =>
  tokenRequest({ grant_type: "client_credentials", ...extra }, { authorization: `Basic ${btoa(`${worker.clientId}:${key}`)}` });
async function tokenFor(worker: Worker): Promise<string> {
  const { status, body } = await askToken(worker);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.access_token as string;
}

/** Calls a tool as src/index.ts does: the caller from the token's claims, the tools from the caller. */
async function toolAs(token: string, name: string, args: Record<string, unknown>) {
  const resolved = await resolveTenant(env.DB, claimsOf(token), ORG_CLAIM);
  if (!resolved.ok) throw new Error(resolved.message);
  const handler = createMcpHandler(() => createServer(env.DB, DATABASE_URL, resolved.context, testServices()), { route: "/mcp" });
  const response = await handler.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  return response.text();
}

let karachi: Worker;
let lahore: Worker;
beforeAll(async () => {
  // The server's first request writes its own address to D1; a new person is one.
  await connectAsPerson();
  karachi = await addWorker(await addCompany(KARACHI));
  lahore = await addWorker(await addCompany(LAHORE));
});

describe("the worker's token", () => {
  it("lasts 15 minutes, names its one company and its one permission, and no person", async () => {
    const { status, body } = await askToken(karachi);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 900, scope: "payables:read" });
    expect(body.refresh_token).toBeUndefined();
    expect(claimsOf(body.access_token)).toMatchObject({ org_id: KARACHI, sub: karachi.clientId, azp: karachi.clientId, scope: "payables:read" });
  });

  it("stays with its own company whatever the request asks for", async () => {
    const { body } = await askToken(karachi, { org_id: LAHORE, organization_id: LAHORE, reference_id: LAHORE, company: LAHORE });
    expect(claimsOf(body.access_token).org_id).toBe(KARACHI);
  });

  it("can't ask for more than its one permission", async () => {
    for (const scope of ["openid", "payables:read offline_access", "payables:write"]) {
      const { status, body } = await askToken(karachi, { scope });
      expect(status, scope).toBe(400);
      expect(body.access_token).toBeUndefined();
    }
  });

  it("is refused with a wrong key, no key, or another worker's key", async () => {
    for (const key of ["wrong-key", "", lahore.clientSecret]) {
      const { status, body } = await askToken(karachi, {}, key);
      expect(status, "status").toBeGreaterThanOrEqual(400);
      expect(body.access_token).toBeUndefined();
    }
  });
});

describe("what the worker may call", () => {
  it("lists the four accounts payable tools and nothing else", async () => {
    const { status, body } = await mcp(await tokenFor(karachi), "tools/list", {});
    expect(status).toBe(200);
    expect(body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(FOUR);
  });

  it("is refused every other tool this server has, even by name", async () => {
    const person = await connectAsPerson();
    const every = (await mcp(person.answer.access_token, "tools/list", {})).body.result.tools.map((tool: { name: string }) => tool.name) as string[];
    const others = every.filter((name) => !FOUR.includes(name));
    expect(others).toHaveLength(12);
    const token = await tokenFor(karachi);
    for (const name of others) {
      const { body } = await mcp(token, "tools/call", { name, arguments: {} });
      expect(JSON.stringify(body), name).toMatch(/not found|unknown tool/i);
      expect(body.result?.structuredContent, name).toBeUndefined();
    }
  });
});

describe("one company only", () => {
  it("reads its own company's invoices, and can't reach the other's by number", async () => {
    const [k, l] = [await tokenFor(karachi), await tokenFor(lahore)];
    expect(await toolAs(k, "list_open_invoices", {})).toContain("IRM-1203");
    expect(await toolAs(l, "list_open_invoices", {})).not.toContain("IRM-1203");
    expect(await toolAs(k, "get_purchase_order", { po_number: "KF-2006" })).not.toContain('"isError":true');
    expect(await toolAs(l, "get_purchase_order", { po_number: "KF-2006" })).toContain('"isError":true');
  });

  it("is refused if the token names a company the worker was not made for", async () => {
    const claims = claimsOf(await tokenFor(karachi));
    expect((await resolveTenant(env.DB, claims, ORG_CLAIM)).ok).toBe(true);
    expect((await resolveTenant(env.DB, { ...claims, org_id: LAHORE }, ORG_CLAIM)).ok).toBe(false);
  });

  it("is refused if it carries any permission but the worker's", async () => {
    const claims = claimsOf(await tokenFor(karachi));
    for (const scope of ["", "openid", "payables:read openid", undefined]) {
      expect((await resolveTenant(env.DB, { ...claims, scope }, ORG_CLAIM)).ok, String(scope)).toBe(false);
    }
  });

  it("is never an admin, even when the company's admins are", async () => {
    const resolved = await resolveTenant(env.DB, claimsOf(await tokenFor(karachi)), ORG_CLAIM);
    expect(resolved).toMatchObject({ ok: true, context: { kind: "worker", role: "member", orgId: KARACHI, userId: karachi.clientId } });
  });
});

describe("switching a worker off", () => {
  it("refuses the token it already has on the next call, and gives it no new one", async () => {
    const worker = await addWorker(KARACHI);
    const token = await tokenFor(worker);
    expect((await mcp(token, "tools/list", {})).status).toBe(200);
    expect(await run(disableWorkerSql(worker.clientId))).toMatchObject([{ disabled: 1 }]);
    const refused = await mcp(token, "tools/list", {});
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain("switched off");
    expect((await askToken(worker)).body.access_token).toBeUndefined();
    // Only that one: the company's other worker still works.
    expect((await mcp(await tokenFor(karachi), "tools/list", {})).status).toBe(200);
  });

  it("stops when its company is deleted", async () => {
    const orgId = await addCompany(`closing-${crypto.randomUUID()}`);
    const token = await tokenFor(await addWorker(orgId));
    await env.DB.prepare('DELETE FROM "organization" WHERE "id" = ?').bind(orgId).run();
    expect((await mcp(token, "tools/list", {})).status).toBe(403);
  });
});

describe("making a worker", () => {
  it("stores the key only as a hash, and never lists it", async () => {
    const stored = await env.DB.prepare('SELECT "clientSecret" AS s FROM "oauthClient" WHERE "clientId" = ?').bind(karachi.clientId).first<{ s: string }>();
    expect(stored?.s).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored?.s).not.toBe(karachi.clientSecret);
    const list = JSON.stringify(await run(LIST_WORKERS_SQL));
    expect(list).toContain(karachi.clientId);
    expect(list).not.toContain(stored!.s);
  });

  it("works for a company made without any people, and a second company can't take its short name", async () => {
    const [company] = await run(newCompanySql({ name: "Quetta Spices", slug: "quetta-spices" }));
    expect(company).toMatchObject({ name: "Quetta Spices", slug: "quetta-spices", made: 1 });
    expect(claimsOf(await tokenFor(await addWorker(company!.id as string)))).toMatchObject({ org_id: company!.id });
    const [again] = await run(newCompanySql({ name: "Somebody Else", slug: "quetta-spices" }));
    expect(again).toMatchObject({ id: company!.id, name: "Quetta Spices", made: 0 });
    for (const name of ["x'); DROP TABLE organization; --", "", "a"]) expect(() => newCompanySql({ name, slug: "ok-name" })).toThrow("Not a valid company name");
    expect(() => newCompanySql({ name: "Fine", slug: "a' OR 1=1" })).toThrow("Not a valid short name");
  });

  it("makes nothing for a company that does not exist, or for text that is not an ID", async () => {
    expect((await addWorker("no-such-company")).rows).toEqual([]);
    for (const organizationId of ["", "x' OR '1'='1", "a b"]) {
      expect(() => newWorkerIdentity({ organizationId, company: "karachi-foods" })).toThrow(/company ID/);
    }
    expect(() => disableWorkerSql("x' OR '1'='1")).toThrow(/worker ID/);
  });

  it("is not a permission a new app gets, whether it asks or not", async () => {
    const app = { client_name: "Some app", redirect_uris: ["https://some.example.com/callback"], token_endpoint_auth_method: "client_secret_basic" };
    const quiet = await register(app);
    expect(quiet.status, JSON.stringify(quiet.body.error)).toBeLessThan(300);
    expect(quiet.body.scope).toBe("openid profile email offline_access");
    expect((await register({ ...app, scope: "openid payables:read" })).status).toBe(400);
  });

  it("is not something a stranger can register for", async () => {
    const wanted = {
      client_name: "Not the worker",
      redirect_uris: ["https://stranger.example.com/callback"],
      token_endpoint_auth_method: "client_secret_basic",
      client_credentials_scopes: ["payables:read"],
      reference_id: KARACHI,
    };
    expect((await register({ ...wanted, grant_types: ["client_credentials"] })).status).toBe(400);
    // As an ordinary app it may register, but it gets neither the permission nor the company.
    const app = await register({ ...wanted, grant_types: ["authorization_code"], scope: "payables:read" });
    if (app.status < 300) {
      const stored = await env.DB.prepare('SELECT "clientCredentialsScopes" AS s, "referenceId" AS r FROM "oauthClient" WHERE "clientId" = ?')
        .bind(app.body.client_id)
        .first<{ s: string | null; r: string | null }>();
      expect(stored?.r ?? null).toBeNull();
      expect(stored?.s ?? "[]").not.toContain("payables:read");
      expect((await askToken({ clientId: app.body.client_id, clientSecret: app.body.client_secret })).body.access_token).toBeUndefined();
    }
  });
});
