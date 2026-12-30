// What starts a run with nobody there (step 07): each company's own morning, and a supplier's webhook. The portal's own token
// comes from the real token endpoint; the bills are in a real Postgres.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { timeZoneSql } from "../../scripts/inbox-admin-lib.mjs";
import { newWorkerIdentity } from "../../scripts/worker-identity-lib.mjs";
import { INBOX_SCOPE, ORG_CLAIM } from "../../src/auth-options";
import { localNow } from "../../src/schedule";
import { testDatabase } from "../context";
import { at, DAY, envelopeOf, hex, type InboxWorld, inboxWorld, type Json, KARACHI, LAHORE, uuid } from "../inbox-world";
import { BASE, basic, claimsOf, connectAsPerson, mcp, portalAsks, run, tokenRequest } from "../oauth";

let { portal, ayesha, bilal, sana, paper, inbox, asPerson, begin, tells, forgetMorning } = {} as InboxWorld;
beforeAll(async () => {
  ({ portal, ayesha, bilal, sana, paper, inbox, asPerson, begin, tells, forgetMorning } = await inboxWorld(testDatabase("inbox")));
  for (const person of [ayesha, sana]) await (await asPerson(person))("PUT", "vault", { vault_id: hex("vlt") });
});

describe("the portal's own permission", () => {
  const own = (scope?: string) => tokenRequest({ grant_type: "client_credentials", ...(scope && { scope }) }, basic(portal.clientId, portal.clientSecret));
  const knock = (path: string, token?: string) => exports.default.fetch(`${BASE}${path}`, { method: "POST", body: "{}", headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("lasts 15 minutes, names no person and no company, and opens no bill and nobody's list", async () => {
    const { status, body } = await own();
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ expires_in: 900, scope: INBOX_SCOPE });
    expect(claimsOf(body.access_token)[ORG_CLAIM]).toBeUndefined();
    expect((await knock("/inbox-api/mornings", body.access_token)).status).toBe(200);
    expect((await mcp(body.access_token, "tools/list", {})).status).toBe(403);
    expect((await exports.default.fetch(`${BASE}/portal-api/me`, { headers: { authorization: `Bearer ${body.access_token}` } })).status).toBe(403);
    for (const scope of ["payables:read", "runs:own"]) expect((await own(scope)).status, scope).toBe(400);
  });

  it("is refused to everybody else, and no other token opens the inbox", async () => {
    expect((await portalAsks(ayesha.cookie, portal, INBOX_SCOPE, KARACHI)).body.access_token).toBeUndefined();
    const worker = newWorkerIdentity({ organizationId: KARACHI, company: "karachi-foods" });
    await run(worker.sql);
    // Planted bug: somebody wrote the portal's permission into a worker's row. The token endpoint still says no.
    await env.DB.prepare('UPDATE "oauthClient" SET "clientCredentialsScopes" = ? WHERE "clientId" = ?').bind(JSON.stringify([INBOX_SCOPE, "payables:read"]), worker.clientId).run();
    expect((await tokenRequest({ grant_type: "client_credentials", scope: INBOX_SCOPE }, basic(worker.clientId, worker.clientSecret))).status).toBe(400);
    const others = {
      "a company's worker": (await tokenRequest({ grant_type: "client_credentials", scope: "payables:read" }, basic(worker.clientId, worker.clientSecret))).body.access_token,
      "a signed-in person": (await portalAsks(ayesha.cookie, portal, "runs:own", KARACHI)).body.access_token,
      "lent to a run": (await portalAsks(ayesha.cookie, portal, "payables:read offline_access", KARACHI)).body.access_token,
      "a chat app": (await connectAsPerson()).answer.access_token,
    };
    for (const [whose, token] of Object.entries(others)) {
      expect(token, whose).toEqual(expect.any(String));
      expect((await knock("/inbox-api/mornings", token)).status, whose).toBe(403);
    }
    expect((await knock("/inbox-api/mornings")).status).toBe(401);
  });
});

describe("each company's own morning", () => {
  it("reads the clock of the company's own time zone, summer time included", () => {
    expect(localNow(at("2026-12-24T02:00:00"), "Asia/Karachi")).toEqual({ day: "2026-12-24", time: "07:00" });
    expect(localNow(at("2026-12-23T19:30:00"), "Asia/Karachi")).toEqual({ day: "2026-12-24", time: "00:30" });
    expect(localNow(at("2027-01-15T07:00:00"), "Europe/London").time).toBe("07:00");
    expect(localNow(at("2027-07-15T06:00:00"), "Europe/London").time).toBe("07:00");
    expect(() => timeZoneSql("karachi-foods", "Asia/Karachee")).toThrow();
  });

  it("puts one event per company and day on the queue, each at 07:00 by its own clock", async () => {
    expect(await run(timeZoneSql("lahore-traders", "Europe/London"))).toEqual([{ company: "Lahore Traders", timeZone: "Europe/London" }]);
    expect((await (await asPerson(ayesha))("PUT", "schedule")).status).toBe(200);
    expect((await (await asPerson(sana))("PUT", "schedule")).status).toBe(200);
    // Only one clerk's permission per company at a time, and nobody else turns it off.
    const manager = await asPerson(bilal);
    expect((await manager("PUT", "schedule")).status).toBe(409);
    await manager("DELETE", "schedule");
    expect((await manager("GET", "schedule")).body).toMatchObject({ time_zone: "Asia/Karachi", schedule: { clerk: "Ayesha Khan", is_mine: false, is_on: true }, held: [] });

    // The day after tomorrow: whatever time these tests run, nobody's first morning is over by then.
    const day = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    const { time } = localNow(at(`${day}T07:00:00`), "Europe/London");
    const london = at(`${day}T07:00:00`) - (time === "08:00" ? 3_600_000 : 0);
    const companies = async (now: number) => (await inbox("mornings", {}, now)).body.events.map((event: Json) => event.org_id);
    expect(await companies(at(`${day}T01:59:00`))).toEqual([]);
    const first = (await inbox("mornings", {}, at(`${day}T02:00:00`))).body.events;
    expect(first).toEqual([{ org_id: KARACHI, user_id: ayesha.userId, request_id: expect.any(String), event_id: expect.any(String), day }]);
    // It never got to the queue, so the timer gets the same event again. Once it did, there is no second one that day.
    expect((await inbox("mornings", {}, at(`${day}T02:15:00`))).body.events).toEqual(first);
    await inbox("queued", { events: first });
    expect(await companies(at(`${day}T02:30:00`))).toEqual([]);
    expect(await companies(london - 60_000)).toEqual([]);
    expect(await companies(london)).toEqual([LAHORE]);
    // The mark in D1 is only there to let Neon sleep. Without it there is still one event per morning.
    await forgetMorning();
    expect(await companies(at(`${day}T02:45:00`))).not.toContain(KARACHI);
  });

  it("ends after 7 days, and then the clerk has to sign in again", async () => {
    // At noon UTC the morning has come in both companies, whatever the hour is when this test runs.
    const day = new Date(Date.now() + 8 * DAY).toISOString().slice(0, 10);
    expect((await inbox("mornings", {}, at(`${day}T12:00:00`))).body.events).toEqual([]);
    const clerk = await asPerson(sana);
    expect((await clerk("GET", "schedule")).body.schedule).toMatchObject({ is_mine: true, is_on: false, reason: expect.stringContaining("7 days") });
    expect((await clerk("PUT", "schedule")).status).toBe(200);
    expect((await (await asPerson(ayesha))("PUT", "schedule")).status).toBe(200);
  });
});

describe("a supplier's webhook", () => {
  it("speaks for the sender's own company only, and an unknown sender for nobody", async () => {
    expect((await tells("IRM-1187", { company: "lahore-traders" })).status).toBe(403);
    expect((await tells("IRM-1187", { sender: paper })).status).toBe(403);
    expect((await tells("IRM-1187", { sender: "snd_nobody" })).status).toBe(401);
    // Lahore Traders' bill, from Karachi Foods' supplier: there is no such bill.
    expect((await tells("RFM-8801")).body).toEqual({ outcome: "unknown" });
    expect((await tells("IRM-1187", { supplier_id: "S-102" })).body).toEqual({ outcome: "unknown" });
    // The amount in a message is not a field, so nobody can even think it was used.
    expect((await tells("IRM-1187", { total: 1 })).status).toBe(400);
  });

  it("starts one run for one bill, however often it comes", async () => {
    const both = await Promise.all([tells("IRM-1187"), tells("IRM-1187")]);
    // Both came before the event was on the queue, so both get the same one.
    expect(both[0]!.body).toEqual({ outcome: "run", event: { org_id: KARACHI, user_id: ayesha.userId, request_id: expect.any(String), event_id: expect.any(String) } });
    expect(both[1]!.body).toEqual(both[0]!.body);
    const { event } = both[0]!.body;
    await inbox("queued", { events: [event] });
    expect((await tells("IRM-1187")).body).toEqual({ outcome: "duplicate" });
    // The queue may bring one message twice, also at the same moment.
    const [one, two] = await Promise.all([begin(event), begin(event)]);
    expect(one!.body).toMatchObject({ finished: false, why_not: null, trigger: "invoice", only: { invoice_number: "IRM-1187", supplier_id: "S-101", year: 2026 }, hold: [], session_id: null });
    expect(two!.body).toEqual(one!.body);
    const session = hex("sess");
    await inbox("started", { envelope: envelopeOf(event), run_id: one!.body.run_id, session_id: session });
    expect((await begin(event)).body).toMatchObject({ run_id: one!.body.run_id, session_id: session });
    expect((await inbox("run", { envelope: envelopeOf(event), run_id: one!.body.run_id })).body).toMatchObject({ session_id: session, status: null, rounds: 0, bills: ["IRM-1187"], trigger: "invoice", why_not: null });
  });

  it("a message that isn't this event's clerk and company starts nothing", async () => {
    const { event } = (await tells("POT-3301")).body;
    // Side by side: each asks a database on another continent, and none depends on another.
    const strangers = [{ org_id: LAHORE }, { user_id: sana.userId }, { user_id: bilal.userId }, { request_id: uuid() }, { event_id: uuid() }, { org_id: LAHORE, user_id: sana.userId }, { org_id: "nobody" }];
    const answers = await Promise.all(strangers.map((wrong) => begin({ ...event, ...wrong })));
    expect(answers.map(({ status }) => status)).toEqual(strangers.map(() => 404));
    const { body } = await begin(event);
    const others = await Promise.all(
      [{ org_id: LAHORE }, { user_id: sana.userId }].flatMap((wrong) => {
        const envelope = { ...envelopeOf(event), ...wrong };
        return [inbox("run", { envelope, run_id: body.run_id }), inbox("checked", { envelope, run_id: body.run_id, check: { round: 1, problems: [], status: "passed" } })];
      }),
    );
    expect(others.map(({ status }) => status)).toEqual([404, 404, 404, 404]);
  });
});
