// When a clerk's access ends (step 07), when a message can't be handled, and when a bill is forgotten.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { testDatabase } from "../context";
import { DAY, envelopeOf, type InboxWorld, inboxWorld, type Json, KARACHI, LAHORE, morningIn } from "../inbox-world";

let { sana, paper, inbox, asOwner, turnedOn, begin, tells, forgetMorning, wholeRun } = {} as InboxWorld;
beforeAll(async () => {
  ({ sana, paper, inbox, asOwner, turnedOn, begin, tells, forgetMorning, wholeRun } = await inboxWorld(testDatabase("access_ends")));
  await turnedOn();
});

describe("when access ends", () => {
  it("the next run of a clerk who left stops with its reason, and nothing starts after it", { timeout: 120_000 }, async () => {
    const event = (await inbox("invoice", { sender: paper, company: "lahore-traders", invoice_number: "RFM-8801" })).body.event;
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(sana.userId).run();
    const { body } = await begin(event);
    expect(body).toMatchObject({ finished: false, why_not: "the clerk is not a member of this company any more" });
    await inbox("stopped", { envelope: envelopeOf(event), run_id: body.run_id, reason: body.why_not, sign_in_again: true });
    expect((await begin(event)).body).toMatchObject({ finished: true });
    const [row] = (await asOwner((db) => db.query("SELECT session_id, failure, trigger FROM public.runs WHERE run_id = $1", [body.run_id]))).rows;
    expect(row).toEqual({ session_id: null, failure: "the clerk is not a member of this company any more", trigger: "invoice" });
    expect(await env.DB.prepare('SELECT "state", "reason" FROM "triage_schedule" WHERE "organizationId" = ?').bind(LAHORE).first()).toEqual({ state: "needs_sign_in", reason: body.why_not });
    expect((await inbox("invoice", { sender: paper, company: "lahore-traders", invoice_number: "PDS-441" })).body).toEqual({ outcome: "off" });
    expect((await inbox("mornings", {}, Date.now() + 5 * DAY)).body.events.map((one: Json) => one.org_id)).not.toContain(LAHORE);
  });

  it("a message nobody could handle is written down, and its bill counts as not seen", { timeout: 120_000 }, async () => {
    const { event } = (await tells("IRM-1203")).body;
    await inbox("queued", { events: [event] });
    await begin(event);
    await inbox("give-up", { event, reason: "the hosted worker never answered" });
    expect((await begin(event)).body).toMatchObject({ finished: true });
    expect((await tells("IRM-1203")).body).toMatchObject({ outcome: "run" });
  });

  it("remembers a bill for 30 days, and no longer", { timeout: 120_000 }, async () => {
    const decided = async () => (await asOwner((db) => db.query("SELECT 1 FROM public.bill_marks m JOIN public.supplier_invoices i USING (org_id, invoice_id) WHERE i.org_id = $1 AND i.invoice_number = 'POT-3318'", [KARACHI]))).rowCount;
    const morning = async (days: number) => {
      await forgetMorning();
      await inbox("mornings", {}, morningIn(days));
    };
    const age = (days: number) => asOwner((db) => db.query(`UPDATE public.bill_marks SET seen_at = now() - interval '${days} days' WHERE org_id = $1`, [KARACHI]));
    await wholeRun((await tells("POT-3318")).body.event, { status: "passed", covered: ["POT-3318"] });
    await age(29);
    await morning(5);
    expect(await decided()).toBe(1);
    await age(31);
    await morning(6);
    expect(await decided()).toBe(0);
  });
});
