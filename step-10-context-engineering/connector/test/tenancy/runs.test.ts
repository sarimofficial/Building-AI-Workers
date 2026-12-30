// The portal's side of this server (step 06): its two narrow permissions, and the lists that say whose vault and whose
// run is whose. Every token comes from the real token endpoint, and the portal's row and the people from the same SQL
// as `npm run portal:create` and `npm run people:create`.
import { env, exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { newCompanySql, newWorkerIdentity } from "../../scripts/worker-identity-lib.mjs";
import { ORG_CLAIM, PORTAL_CLIENT_ID } from "../../src/auth-options";
import { LIST_RUNS_SQL, READ_RUN_SQL, VAULT_SQL } from "../../src/runs";
import { runsApi } from "../../src/runs-api";
import { createServer } from "../../src/server";
import { resolveTenant } from "../../src/tenancy/context";
import { forTenant } from "../../src/tenant";
import { testDatabase, testServices } from "../context";
import { addPortal, authorize, BASE, basic, claimsOf, connectAsPerson, mcp, portalAsks, register, run, signIn, tokenRequest } from "../oauth";

const { url: APP_URL, ownerUrl: OWNER_URL } = testDatabase("runs");
const RUNS = "runs:own";
const LEND = "payables:read offline_access";
const FOUR = ["get_goods_receipt", "get_invoice", "get_purchase_order", "list_open_invoices"];

type Json = Record<string, any>;
type SignedIn = { userId: string; orgId: string; cookie: string };
let portal: { clientId: string; clientSecret: string; redirectUri: string };
// Two people in Karachi Foods, one in Lahore Traders, and one who works for both.
let ayesha: SignedIn, bilal: SignedIn, sana: SignedIn, noorInKarachi: SignedIn, noorInLahore: SignedIn;

beforeAll(async () => {
  await connectAsPerson(); // The server's first request writes its own address to D1.
  portal = await addPortal();
  await run(newCompanySql({ name: "Karachi Foods", slug: "karachi-foods" }));
  await run(newCompanySql({ name: "Lahore Traders", slug: "lahore-traders" }));
  ayesha = await signIn({ name: "Ayesha Khan", email: "ayesha@karachi-foods.example", company: "karachi-foods", role: "member" });
  bilal = await signIn({ name: "Bilal Ahmed", email: "bilal@karachi-foods.example", company: "karachi-foods", role: "admin" });
  sana = await signIn({ name: "Sana Malik", email: "sana@lahore-traders.example", company: "lahore-traders", role: "member" });
  noorInKarachi = await signIn({ name: "Noor Shah", email: "noor@both.example", company: "karachi-foods", role: "member" });
  noorInLahore = await signIn({ name: "Noor Shah", email: "noor@both.example", company: "lahore-traders", role: "member" });
});

async function tokenOf(person: SignedIn, scope: string): Promise<Json> {
  const { status, body } = await portalAsks(person.cookie, portal, scope, person.orgId);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}
const me = (token?: string) => exports.default.fetch(`${BASE}/portal-api/me`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const renew = (refreshToken: string) => tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, basic(portal.clientId, portal.clientSecret));

describe("the portal's two permissions", () => {
  it("runs:own lasts 15 minutes, can't be renewed, and names the person and the company they picked", async () => {
    const { status, body, pages } = await portalAsks(ayesha.cookie, portal, RUNS, ayesha.orgId);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ expires_in: 900, scope: RUNS });
    expect(body.refresh_token).toBeUndefined();
    expect(claimsOf(body.access_token)).toMatchObject({ sub: ayesha.userId, org_id: ayesha.orgId, azp: PORTAL_CLIENT_ID, scope: RUNS });
    // Stockroom's own portal: signing in is the yes, so there is no page to allow it.
    expect(pages).not.toContain("consent");
  });

  it("payables:read lasts 15 minutes, and so does every renewed one", async () => {
    const lent = await tokenOf(ayesha, LEND);
    expect(lent.expires_in).toBe(900);
    const renewed = await renew(lent.refresh_token);
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(renewed.body.expires_in).toBe(900);
    // And nobody can renew one that is older than 24 hours.
    const { results } = await env.DB.prepare('SELECT "createdAt", "expiresAt" FROM "oauthRefreshToken" WHERE "userId" = ?').bind(ayesha.userId).all<{ createdAt: string; expiresAt: string }>();
    expect(results.length).toBeGreaterThanOrEqual(2);
    for (const { createdAt, expiresAt } of results) expect(Date.parse(expiresAt) - Date.parse(createdAt)).toBe(24 * 3_600_000);
    expect(claimsOf(renewed.body.access_token)).toMatchObject({ sub: ayesha.userId, org_id: ayesha.orgId, scope: LEND });
  });

  it("are never in one token, and never beside anything else", async () => {
    for (const scope of [`${RUNS} payables:read`, `${RUNS} offline_access`, "payables:read", `${RUNS} ${LEND}`]) {
      const { status, body } = await portalAsks(ayesha.cookie, portal, scope, ayesha.orgId);
      expect(status, scope).toBe(400);
      expect(body.access_token, scope).toBeUndefined();
    }
    expect(await portalAsks(ayesha.cookie, portal, `openid ${RUNS}`, ayesha.orgId)).toMatchObject({ status: 0, body: { error: "invalid_scope" } });
  });

  it("are refused to an app that registers itself, in every way it could ask", async () => {
    const app = { redirect_uris: ["https://chat.example.com/callback"], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "client_secret_basic" };
    for (const scope of [RUNS, "payables:read", LEND]) expect((await register({ client_name: "Curious", scope, ...app })).status, scope).toBeGreaterThanOrEqual(400);
    const { body } = await register({ client_name: "Curious", ...app });
    const curious = { clientId: body.client_id as string, clientSecret: body.client_secret as string, redirectUri: app.redirect_uris[0]! };
    for (const scope of [RUNS, LEND]) {
      const { next } = await authorize(ayesha.cookie, curious, scope, ayesha.orgId);
      expect(next.searchParams.get("error"), scope).toBe("invalid_scope");
    }
    // Planted bug: its row lost the list of what it may ask, so the sign-in pages let everything through. The token endpoint still says no.
    await env.DB.prepare('UPDATE "oauthClient" SET "scopes" = NULL WHERE "clientId" = ?').bind(curious.clientId).run();
    for (const scope of [RUNS, LEND]) {
      const { status, body: answer } = await portalAsks(ayesha.cookie, curious, scope, ayesha.orgId);
      expect(status, `${scope}: ${JSON.stringify(answer)}`).toBe(400);
      expect(answer.access_token).toBeUndefined();
    }
  });
});

describe("what each kind of token opens", () => {
  it("a lent token opens the four accounts payable tools, also when the person is an admin", async () => {
    const { access_token } = await tokenOf(bilal, LEND);
    const { status, body } = await mcp(access_token, "tools/list", {});
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(FOUR);
    const { body: refused } = await mcp(access_token, "tools/call", { name: "remove_member", arguments: { email: "ayesha@karachi-foods.example" } });
    expect(JSON.stringify(refused)).toMatch(/not found|unknown tool/i);
  });

  it("the portal's token opens no tool", async () => {
    const { access_token } = await tokenOf(ayesha, RUNS);
    const { status, body } = await mcp(access_token, "tools/list", {});
    expect(status).toBe(403);
    expect(body.error.message).toContain("opens no tool");
  });

  it("only the portal's token opens the list of runs", async () => {
    const { access_token } = await tokenOf(ayesha, RUNS);
    const mine = await me(access_token);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({ person: { id: ayesha.userId, name: "Ayesha Khan" }, company: { id: ayesha.orgId, name: "Karachi Foods" }, role: "member" });

    const worker = newWorkerIdentity({ organizationId: ayesha.orgId, company: "karachi-foods" });
    await run(worker.sql);
    const service = await tokenRequest({ grant_type: "client_credentials" }, basic(worker.clientId, worker.clientSecret));
    const chat = await connectAsPerson();
    const others = { "lent to a run": (await tokenOf(ayesha, LEND)).access_token, "a company's worker": service.body.access_token, "a chat app": chat.answer.access_token };
    for (const [whose, token] of Object.entries(others)) {
      expect(token, whose).toEqual(expect.any(String));
      expect((await me(token)).status, whose).toBe(403);
    }
    expect((await me()).status).toBe(401);
    expect((await me("not-a-token")).status).toBe(401);
  });

  it("nothing opens for a person who left the company, from the next call on", async () => {
    const gone = await signIn({ name: "Imran Aziz", email: "imran@karachi-foods.example", company: "karachi-foods", role: "member" });
    const lent = await tokenOf(gone, LEND);
    const asked = await tokenOf(gone, RUNS);
    expect((await mcp(lent.access_token, "tools/list", {})).status).toBe(200);
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(gone.userId).run();
    expect((await mcp(lent.access_token, "tools/list", {})).status).toBe(403);
    expect((await me(asked.access_token)).status).toBe(403);
    const renewed = await renew(lent.refresh_token);
    // A clear no and not a server error, so the host ends the run instead of trying again.
    expect(renewed).toMatchObject({ status: 400, body: { error: "invalid_grant", error_description: "You are no longer a member of that company." } });
    expect(renewed.body.access_token).toBeUndefined();
  });
});

/** Calls the API as src/index.ts does: the company and the person from a real token, never from the request. */
async function asPerson(person: SignedIn) {
  const { access_token } = await tokenOf(person, RUNS);
  const resolved = await resolveTenant(env.DB, claimsOf(access_token), ORG_CLAIM);
  if (!resolved.ok) throw new Error(resolved.message);
  return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const request = new Request(`${BASE}/portal-api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const response = await runsApi(request, { context: resolved.context, productId: PORTAL_CLIENT_ID }, { db: env.DB, salesDb: APP_URL });
    return { status: response.status, body: await response.json<Json>() };
  };
}
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
const NEW_RUN = { agent_id: "ap-desk", agent_version: 1, environment_id: "ap-sandbox", environment_version: 1, batch: 5 };
const newRun = () => ({ ...NEW_RUN, start_key: crypto.randomUUID() });

type Person = { name: string; who: SignedIn; ask: Awaited<ReturnType<typeof asPerson>>; vault: string; run: string; session: string };
let everyone: Person[];

describe("each person's own vault and runs, in each company", () => {
  beforeAll(async () => {
    everyone = await Promise.all(
      Object.entries({ ayesha, bilal, sana, "noor in Karachi": noorInKarachi, "noor in Lahore": noorInLahore }).map(async ([name, who]) => {
        const ask = await asPerson(who);
        expect((await ask("POST", "/runs", newRun())).status, "no vault yet, so no run").toBe(409);
        const vault = id("vlt");
        expect((await ask("PUT", "/vault", { vault_id: vault })).body).toEqual({ vault_id: vault });
        const made = await ask("POST", "/runs", newRun());
        expect(made).toMatchObject({ status: 201, body: { vault_id: vault } });
        const session = id("sess");
        expect((await ask("POST", `/runs/${made.body.id}/start`, { session_id: session })).status).toBe(200);
        return { name, who, ask, vault, run: made.body.id as string, session };
      }),
    );
  });

  it("every person sees their own vault and run, and nobody else's: not a colleague's, and not their own in another company", async () => {
    const look = async (person: Person) => {
      expect((await person.ask("GET", "/vault")).body, person.name).toEqual({ vault_id: person.vault });
      const { body } = await person.ask("GET", "/runs");
      expect(body.runs, person.name).toHaveLength(1);
      expect(body.runs[0], person.name).toMatchObject({ id: person.run, session_id: person.session, failure: null, trigger: "person", status: null, rounds: 0, ...NEW_RUN });
      for (const other of everyone) {
        const { status, body: seen } = await person.ask("GET", `/runs/${other.run}`);
        expect(status, `${person.name} opens ${other.name}'s run`).toBe(person === other ? 200 : 404);
        if (person !== other) expect(seen).toEqual({ error: "Not found." });
      }
    };
    await Promise.all(everyone.map(look));
    expect(new Set(everyone.map((person) => person.vault)).size).toBe(5);
  });

  it("nobody can say how another person's run went, and a run's start is written once", async () => {
    const [first, second] = everyone as [Person, Person];
    const waiting = (await second.ask("POST", "/runs", newRun())).body.id;
    expect((await first.ask("POST", `/runs/${waiting}/start`, { session_id: id("sess") })).status).toBe(404);
    expect((await second.ask("POST", `/runs/${waiting}/start`, { failure: "The host did not answer." })).status).toBe(200);
    expect((await second.ask("POST", `/runs/${waiting}/start`, { session_id: id("sess") })).status).toBe(404);
    expect((await second.ask("GET", `/runs/${waiting}`)).body).toMatchObject({ session_id: null, failure: "The host did not answer." });
  });

  it("pressing start twice gives one run, and the same key means nothing to anybody else", async () => {
    const [first, second] = everyone as [Person, Person];
    const twice = newRun();
    const [one, two] = await Promise.all([first.ask("POST", "/runs", twice), first.ask("POST", "/runs", twice)]);
    expect(one.body.id).toBe(two.body.id);
    expect((await second.ask("POST", "/runs", twice)).body.id).not.toBe(one.body.id);
  });

  it("a vault stays: a second one is ignored, and somebody else's is refused", async () => {
    const [first, second] = everyone as [Person, Person];
    expect((await first.ask("PUT", "/vault", { vault_id: id("vlt") })).body).toEqual({ vault_id: first.vault });
    expect((await first.ask("PUT", "/vault", { vault_id: second.vault })).body).toEqual({ vault_id: first.vault });
    const newcomer = await asPerson(await signIn({ name: "Hina Raza", email: "hina@karachi-foods.example", company: "karachi-foods", role: "member" }));
    const taken = await newcomer("PUT", "/vault", { vault_id: second.vault });
    expect(taken.status).toBe(409);
    expect((await newcomer("GET", "/vault")).body).toEqual({ vault_id: null });
  });

  it("a request that names a company, a person or a vault is refused, never obeyed", async () => {
    const [first, second] = everyone as [Person, Person];
    for (const extra of [{ org_id: sana.orgId }, { user_id: bilal.userId }, { vault_id: second.vault }, { session_id: second.session }, { product_id: "x" }]) {
      expect((await first.ask("POST", "/runs", { ...newRun(), ...extra })).status, JSON.stringify(extra)).toBe(400);
    }
    for (const path of [`/runs?org_id=${sana.orgId}`, `/vault?user_id=${bilal.userId}`, `/me?org_id=${sana.orgId}`]) expect((await first.ask("GET", path)).status, path).toBe(400);
    expect((await first.ask("GET", "/runs")).body.runs).toHaveLength(2);
    for (const [method, path] of [["DELETE", `/runs/${first.run}`], ["POST", "/me"], ["GET", "/runs/1"], ["GET", "/people"]] as const) expect((await first.ask(method, path)).status, `${method} ${path}`).toBe(404);
  });
});

// The database's own check, without the API's care. Whatever a query forgets, a person's rows stay theirs.
describe("Postgres itself keeps the two lists apart", () => {
  const asOwner = async <T>(work: (db: Client) => Promise<T>): Promise<T> => {
    const db = new Client({ connectionString: OWNER_URL });
    db.on("error", () => undefined);
    await db.connect();
    try {
      return await work(db);
    } finally {
      await db.end();
    }
  };
  /** Everything a person's connection can see, with no filter at all. Gives what shouldn't be there. */
  async function seenBy(person: Person): Promise<string[]> {
    return forTenant(APP_URL, person.who, async (db) => {
      const problems: string[] = [];
      for (const table of ["vaults", "runs"]) {
        const { rows } = await db.query<{ org_id: string; user_id: string }>(`SELECT org_id, user_id FROM public.${table}`);
        if (!rows.some((row) => row.org_id === person.who.orgId && row.user_id === person.who.userId)) problems.push(`${table}: own rows are missing`);
        if (rows.some((row) => row.org_id !== person.who.orgId)) problems.push(`${table}: another company's rows`);
        if (rows.some((row) => row.org_id === person.who.orgId && row.user_id !== person.who.userId)) problems.push(`${table}: a colleague's rows`);
      }
      return problems;
    }, { readOnly: true });
  }
  const attempt = (person: Person, sql: string, params: unknown[] = []) =>
    forTenant(APP_URL, person.who, (db) => db.query(sql, params), { readOnly: false }).then(
      ({ rowCount }) => `${rowCount} rows`,
      (error: Error) => error.message,
    );

  it("a query with no filter sees one person's rows in one company", async () => {
    await Promise.all(everyone.map(async (person) => expect(await seenBy(person), person.name).toEqual([])));
    // With only a company set, or nothing at all, it sees nothing.
    const [first] = everyone as [Person];
    expect(await forTenant(APP_URL, { orgId: first.who.orgId }, async (db) => (await db.query("SELECT 1 FROM public.runs")).rowCount, { readOnly: true })).toBe(0);
  });

  it("catches a planted bug: a policy that forgot the person", async () => {
    const [first] = everyone as [Person];
    await asOwner((db) => db.query("ALTER POLICY own_rows ON public.runs USING (org_id = current_setting('app.tenant_id', true))"));
    try {
      expect(await seenBy(first)).toEqual(["runs: a colleague's rows"]);
    } finally {
      await asOwner((db) => db.query("ALTER POLICY own_rows ON public.runs USING (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))"));
    }
    expect(await seenBy(first)).toEqual([]);
  });

  it("the three fixed queries name the person themselves: they answer the same with the policies off", async () => {
    const [first] = everyone as [Person];
    const { orgId, userId } = first.who;
    const queries: [string, unknown[]][] = [[VAULT_SQL, [orgId, userId]], [LIST_RUNS_SQL, [orgId, userId]], [READ_RUN_SQL, [orgId, userId, first.run]]];
    const ask = async (db: Client) => {
      const answers: unknown[] = [];
      for (const [sql, params] of queries) answers.push((await db.query(sql, params)).rows);
      return answers;
    };
    const guarded = await forTenant(APP_URL, first.who, ask, { readOnly: true });
    expect(guarded.every((rows) => (rows as unknown[]).length > 0)).toBe(true);
    expect(await asOwner(ask)).toEqual(guarded);
  });

  it("refuses rows for somebody else, another person's vault, a changed vault, and any delete", async () => {
    const [first, second] = everyone as [Person, Person];
    const { orgId, userId } = first.who;
    const INSERT = `INSERT INTO public.runs (org_id, user_id, vault_id, product_id, agent_id, agent_version, environment_id, environment_version, batch) VALUES ($1, $2, $3, 'p', 'a', 1, 'e', 1, 5)`;
    const tries: [string, unknown[], string][] = [
      [INSERT, [orgId, second.who.userId, second.vault], "row-level security"],
      [INSERT, [sana.orgId, userId, first.vault], "row-level security"],
      [INSERT, [orgId, userId, second.vault], "foreign key"],
      ["INSERT INTO public.vaults (org_id, user_id, vault_id) VALUES ($1, $2, $3)", [orgId, second.who.userId, id("vlt")], "row-level security"],
      ["UPDATE public.vaults SET vault_id = $1", [id("vlt")], "permission denied"],
      ["UPDATE public.runs SET vault_id = $1", [second.vault], "permission denied"],
      // Allowed on the two columns that say how a start went, and it reaches one person's rows only.
      ["UPDATE public.runs SET failure = NULL WHERE run_id = $1", [second.run], "0 rows"],
      ["DELETE FROM public.vaults", [], "permission denied"],
      ["DELETE FROM public.runs", [], "permission denied"],
    ];
    await Promise.all(tries.map(async ([sql, params, answer]) => expect(await attempt(first, sql, params), sql).toContain(answer)));
  });

  it("a run's tools can't reach either list", async () => {
    const { access_token } = await tokenOf(ayesha, LEND);
    const resolved = await resolveTenant(env.DB, claimsOf(access_token), ORG_CLAIM);
    if (!resolved.ok) throw new Error(resolved.message);
    expect(resolved.context.kind).toBe("delegate");
    const handler = createMcpHandler(() => createServer(env.DB, APP_URL, resolved.context, testServices()), { route: "/mcp" });
    const response = await handler.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_open_invoices", arguments: {} } }),
      }),
    );
    expect(await response.text()).not.toMatch(/vlt_|sess_/);
  });
});
