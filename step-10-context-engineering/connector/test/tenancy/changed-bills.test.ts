// When is a bill news (step 07)? The learner's design call of 24 December 2026, against a real Postgres.
import { beforeAll, describe, expect, it } from "vitest";
import { testDatabase } from "../context";
import { envelopeOf, type InboxWorld, inboxWorld, type Json, KARACHI, morningIn, RUN, uuid } from "../inbox-world";

let { ayesha, bilal, inbox, asPerson, asOwner, turnedOn, begin, tells, setTotal, forgetMorning, wholeRun } = {} as InboxWorld;
beforeAll(async () => {
  ({ ayesha, bilal, inbox, asPerson, asOwner, turnedOn, begin, tells, setTotal, forgetMorning, wholeRun } = await inboxWorld(testDatabase("changed_bills")));
  await turnedOn();
});

// Each test is a story of ten questions or more to a database on another continent.
const LONG = 120_000;

describe("a bill that changed", () => {
  it("asks the clerk first when the bill has changed, and a change back is news too", { timeout: LONG }, async () => {
    const clerk = await asPerson(ayesha);
    const held = async () => (await clerk("GET", "schedule")).body.held.map((one: Json) => one.invoice_number);
    await wholeRun((await tells("SSH-219")).body.event, { status: "passed", covered: ["SSH-219"] });
    expect((await tells("SSH-219")).body).toEqual({ outcome: "duplicate" });

    await setTotal("SSH-219", 220_000);
    expect((await tells("SSH-219")).body).toEqual({ outcome: "ask" });
    expect((await tells("SSH-219")).body).toEqual({ outcome: "duplicate" });
    expect(await held()).toEqual(["SSH-219"]);
    // Back to the amount it had before: only the last one counts, so the clerk gets one new question in the place of the old.
    await setTotal("SSH-219", 240_000);
    expect((await tells("SSH-219")).body).toEqual({ outcome: "ask" });
    expect(await held()).toEqual(["SSH-219"]);

    const { body: question } = await clerk("GET", "schedule");
    expect((await (await asPerson(bilal))("POST", `held/${question.held[0].id}`, { answer: "run" })).status, "a colleague can't answer").toBe(404);
    const { body: yes } = await clerk("POST", `held/${question.held[0].id}`, { answer: "run" });
    expect(await held()).toEqual([]);
    // It failed: then it counts as not seen, and the clerk isn't asked a second time.
    await wholeRun(yes.event, { status: "failed", reason: "INV was skipped", problems: ["skipped"] });
    expect((await tells("SSH-219")).body).toMatchObject({ outcome: "run" });
  });

  it("changes once more before the run begins: the clerk's yes was for the bill as it was then", { timeout: LONG }, async () => {
    const clerk = await asPerson(ayesha);
    await wholeRun((await tells("CP-0764")).body.event, { status: "passed", covered: ["CP-0764"] });
    await setTotal("CP-0764", 91_000);
    await tells("CP-0764");
    const [question] = (await clerk("GET", "schedule")).body.held;
    const { event } = (await clerk("POST", `held/${question.id}`, { answer: "run" })).body;
    await setTotal("CP-0764", 92_000);
    expect((await begin(event)).body).toMatchObject({ finished: true });
    const { held } = (await clerk("GET", "schedule")).body;
    expect(held).toMatchObject([{ invoice_number: "CP-0764" }]);
    expect((await clerk("POST", `held/${held[0].id}`, { answer: "mine" })).body).toEqual({ event: null });
    expect((await tells("CP-0764")).body).toEqual({ outcome: "duplicate" });
  });
});

describe("a morning run", () => {
  it("takes every open bill, leaves the changed ones to the clerk, and writes down each look", { timeout: LONG }, async () => {
    const clerk = await asPerson(ayesha);
    // One that the clerk keeps for themselves (CP-0764), and one that changed without a word from the supplier.
    await wholeRun((await tells("MSD-5510")).body.event, { status: "passed", covered: ["MSD-5510"] });
    await setTotal("MSD-5510", 700_000);
    await forgetMorning();
    const [event] = (await inbox("mornings", {}, morningIn(4))).body.events.filter((one: Json) => one.org_id === KARACHI);
    await inbox("queued", { events: [event] });
    const { body } = await begin(event);
    expect(body).toMatchObject({ trigger: "morning", only: null, why_not: null });
    expect(body.hold.map((one: Json) => one.invoice_number).sort()).toEqual(["CP-0764", "MSD-5510"]);
    expect((await clerk("GET", "schedule")).body.held).toMatchObject([{ invoice_number: "MSD-5510" }]);
    const envelope = envelopeOf(event);
    const { body: waiting } = await inbox("run", { envelope, run_id: body.run_id });
    expect(waiting.bills).toHaveLength(15);

    const looks = [
      { round: 1, problems: ["POT-3318 is missing"] },
      { round: 1, problems: ["the same message again"] },
      { round: 2, problems: [], status: "passed", covered: ["POT-3318", "MSD-5510"], more: true },
      { round: 3, problems: ["too late"], status: "failed" },
    ];
    for (const check of looks) expect((await inbox("checked", { envelope, run_id: body.run_id, check })).status).toBe(200);
    const [row] = (await asOwner((db) => db.query("SELECT checks, status, checked_at FROM public.runs WHERE run_id = $1", [body.run_id]))).rows;
    expect(row).toMatchObject({ status: "passed", checked_at: expect.any(Date), checks: [{ round: 1, problems: ["POT-3318 is missing"] }, { round: 2, problems: [] }] });
    // What it answered for is seen now. The bill that waits for the clerk still waits.
    expect((await tells("POT-3318")).body).toEqual({ outcome: "duplicate" });
    expect((await clerk("GET", "schedule")).body.held).toHaveLength(1);
    // The second group belongs to the same morning, and gets a run of its own.
    const second = await begin(event, { batch: 2 });
    expect(second.body).toMatchObject({ finished: false, batch: 2 });
    expect(second.body.run_id).not.toBe(body.run_id);
    expect((await clerk("GET", "runs")).body.runs.slice(0, 2)).toMatchObject([{ trigger: "morning", batch: 2, status: null }, { trigger: "morning", batch: 1, status: "passed", rounds: 2 }]);
  });

  it("a run the clerk starts themselves answers an open question about a bill", { timeout: LONG }, async () => {
    const clerk = await asPerson(ayesha);
    const made = await clerk("POST", "runs", { ...RUN, start_key: uuid() });
    const envelope = { org_id: KARACHI, user_id: ayesha.userId, request_id: uuid() };
    expect((await inbox("run", { envelope, run_id: made.body.id })).body).toMatchObject({ trigger: "person", event_id: null, why_not: null });
    await inbox("checked", { envelope, run_id: made.body.id, check: { round: 1, problems: [], status: "passed", covered: ["MSD-5510", "CP-0764"] } });
    expect((await clerk("GET", "schedule")).body.held).toEqual([]);
    expect((await tells("MSD-5510")).body).toEqual({ outcome: "duplicate" });
  });
});

