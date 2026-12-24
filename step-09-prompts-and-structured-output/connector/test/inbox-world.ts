// Two companies with their clerks, a sender of webhooks for each, and the ways into the inbox. For the tests of step 07.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { expect } from "vitest";
import { newSenderSql } from "../scripts/inbox-admin-lib.mjs";
import { ORG_CLAIM, PORTAL_CLIENT_ID } from "../src/auth-options";
import { inboxApi } from "../src/inbox-api";
import { runsApi } from "../src/runs-api";
import { resolveTenant } from "../src/tenancy/context";
import type { TestDatabase } from "./global-setup";
import { addPortal, BASE, claimsOf, connectAsPerson, portalAsks, run, signIn } from "./oauth";

// The two companies that test/global-setup.ts gave their bills.
export const KARACHI = "test-karachi-foods";
export const LAHORE = "test-lahore-traders";
export const DAY = 86_400_000;
export type Json = Record<string, any>;
export type SignedIn = { userId: string; orgId: string; cookie: string };
export const at = (utc: string) => Date.parse(`${utc}Z`);
/** 07:00 in Karachi, so many days from now. */
export const morningIn = (days: number) => at(`${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T02:00:00`);
export const uuid = () => crypto.randomUUID();
export const hex = (prefix: string) => `${prefix}_${uuid().replaceAll("-", "")}`;
export const RUN = { agent_id: "agent_1", agent_version: 1, environment_id: "env_1", environment_version: 1, batch: 1 };
export const envelopeOf = ({ org_id, user_id, request_id }: Json) => ({ org_id, user_id, request_id });

export async function inboxWorld({ url, ownerUrl }: TestDatabase) {
  await connectAsPerson(); // The server's first request writes its own address to D1.
  const portal = await addPortal();
  for (const [id, name, slug] of [[KARACHI, "Karachi Foods", "karachi-foods"], [LAHORE, "Lahore Traders", "lahore-traders"]]) {
    await env.DB.prepare('INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').bind(id, name, slug, new Date().toISOString()).run();
  }
  const ayesha = await signIn({ name: "Ayesha Khan", email: "ayesha@karachi-foods.example", company: "karachi-foods", role: "member" });
  const bilal = await signIn({ name: "Bilal Ahmed", email: "bilal@karachi-foods.example", company: "karachi-foods", role: "admin" });
  const sana = await signIn({ name: "Sana Malik", email: "sana@lahore-traders.example", company: "lahore-traders", role: "member" });
  const packaging = newSenderSql("karachi-foods", "Indus Packaging");
  const paper = newSenderSql("lahore-traders", "Ravi Paper");
  expect(await run(packaging.sql)).toMatchObject([{ company: "Karachi Foods" }]);
  await run(paper.sql);

  /** Asks as src/index.ts does after it has checked the token. */
  async function inbox(path: string, body: unknown = {}, now = Date.now()): Promise<{ status: number; body: Json }> {
    const request = new Request(`${BASE}/inbox-api/${path}`, { method: "POST", body: JSON.stringify(body) });
    const response = await inboxApi(request, { db: env.DB, salesDatabase: () => ({ ok: true, connectionString: url }), productId: PORTAL_CLIENT_ID, now });
    return { status: response.status, body: await response.json<Json>() };
  }
  /** The same for a signed-in person's own requests. */
  async function asPerson(person: SignedIn) {
    const { body: tokens } = await portalAsks(person.cookie, portal, "runs:own", person.orgId);
    const resolved = await resolveTenant(env.DB, claimsOf(tokens.access_token), ORG_CLAIM);
    if (!resolved.ok) throw new Error(resolved.message);
    return async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> => {
      const request = new Request(`${BASE}/portal-api/${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
      const response = await runsApi(request, { context: resolved.context, productId: PORTAL_CLIENT_ID }, { db: env.DB, salesDb: url });
      return { status: response.status, body: await response.json<Json>() };
    };
  }
  async function asOwner<T>(work: (db: Client) => Promise<T>): Promise<T> {
    const db = new Client({ connectionString: ownerUrl });
    db.on("error", () => undefined);
    await db.connect();
    try {
      return await work(db);
    } finally {
      await db.end();
    }
  }
  /** Both clerks have a vault, and let the worker run by itself. */
  async function turnedOn() {
    await Promise.all(
      [ayesha, sana].map(async (person) => {
        const ask = await asPerson(person);
        expect((await ask("PUT", "vault", { vault_id: hex("vlt") })).status).toBe(200);
        expect((await ask("PUT", "schedule")).status).toBe(200);
      }),
    );
  }
  const begin = (event: Json, more: Json = {}) => {
    const { day: _, ...envelope } = event;
    return inbox("begin", { event: envelope, run: { ...RUN, ...more } });
  };
  return {
    portal,
    ayesha,
    bilal,
    sana,
    packaging: packaging.id,
    paper: paper.id,
    inbox,
    asPerson,
    asOwner,
    turnedOn,
    begin,
    tells: (invoice_number: string, more: Json = {}) => inbox("invoice", { sender: packaging.id, company: "karachi-foods", invoice_number, ...more }),
    setTotal: (number: string, total: number) => asOwner((db) => db.query("UPDATE public.supplier_invoices SET total = $2 WHERE org_id = $1 AND invoice_number = $3", [KARACHI, total, number])),
    // As if Karachi Foods had no morning yet.
    forgetMorning: () => env.DB.prepare('UPDATE "triage_schedule" SET "lastDay" = NULL WHERE "organizationId" = ?').bind(KARACHI).run(),
    /** An event's whole way: on the queue, a run, a session, and what the outer loop found. */
    async wholeRun(event: Json, check: Json): Promise<Json> {
      await inbox("queued", { events: [event] });
      const { body } = await begin(event);
      expect(body, JSON.stringify(body)).toMatchObject({ finished: false, why_not: null });
      await inbox("started", { envelope: envelopeOf(event), run_id: body.run_id, session_id: hex("sess") });
      expect((await inbox("checked", { envelope: envelopeOf(event), run_id: body.run_id, check: { round: 1, problems: [], ...check } })).status).toBe(200);
      return body;
    },
  };
}
export type InboxWorld = Awaited<ReturnType<typeof inboxWorld>>;
