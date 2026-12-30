// The worker's accepted result (step 09): who can read it, and what is never kept. Against a real Postgres.
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import type { TriageResult } from "../../../shared/triage-result.ts";
import { testDatabase } from "../context";
import { envelopeOf, type InboxWorld, inboxWorld, KARACHI, LAHORE } from "../inbox-world";

let { ayesha, bilal, sana, inbox, asPerson, begin, tells, wholeRun } = {} as InboxWorld;
beforeAll(async () => {
  const world = await inboxWorld(testDatabase("accepted_results"));
  ({ ayesha, bilal, sana, inbox, asPerson, begin, tells, wholeRun } = world);
  await world.turnedOn();
});

const LONG = 120_000;

describe("the worker's accepted result", () => {
  const result: TriageResult = {
    invoices: [
      {
        decision: "match",
        reason: "agrees",
        invoice_number: "IRM-1219",
        compared: { order_lines: [{ po_number: "PO-1", sku: "RICE", unit_price: 50 }], receipt_lines: [{ receipt_number: "GR-1", sku: "RICE", quantity_received: 2 }] },
        amounts: { billed: 100, to_pay: 100 },
        message_to_clerk: "Everything agrees.",
      },
    ],
  };
  // As the Worker's own database role, for one signed-in person. Every query of the Worker runs like this.
  async function as<T>(orgId: string, userId: string, work: (db: Client) => Promise<T>): Promise<T> {
    const db = new Client({ connectionString: testDatabase("accepted_results").url });
    db.on("error", () => undefined);
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [orgId, userId]);
      return await work(db);
    } finally {
      await db.end();
    }
  }

  it("is kept as JSON with its run, and only that run's own person can read it", { timeout: LONG }, async () => {
    const { event } = (await tells("IRM-1219")).body;
    const { run_id } = await wholeRun(event, { status: "passed", covered: ["IRM-1219"], result });
    const read = (orgId: string, userId: string) => as(orgId, userId, async (db) => (await db.query("SELECT result FROM public.runs WHERE run_id = $1", [run_id])).rows);
    const [mine, colleague, otherCompany, mixed] = await Promise.all([read(KARACHI, ayesha.userId), read(KARACHI, bilal.userId), read(LAHORE, sana.userId), read(LAHORE, ayesha.userId)]);
    expect(mine).toEqual([{ result }]);
    expect([colleague, otherCompany, mixed]).toEqual([[], [], []]);
    // No address gives it out: not to the portal in its own name, and not to the person either.
    const answers = await Promise.all([inbox("run", { envelope: envelopeOf(event), run_id }), (await asPerson(ayesha))("GET", `runs/${run_id}`), (await asPerson(ayesha))("GET", "runs")]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(JSON.stringify(answers.map(({ body }) => body))).not.toMatch(/unit_price|to_pay|RICE/);
  });

  it("is refused when it is malformed, wasn't accepted, or is about another bill", { timeout: LONG }, async () => {
    const { event } = (await tells("SSH-226")).body;
    await inbox("queued", { events: [event] });
    const { run_id } = (await begin(event)).body;
    const envelope = envelopeOf(event);
    const [entry] = result.invoices as [TriageResult["invoices"][number]];
    const mine = { invoices: [{ ...entry, invoice_number: "SSH-226" }] };
    const passed = { round: 1, problems: [], status: "passed", covered: ["SSH-226"] };
    const wrong = [
      { ...passed, result: { invoices: [{ ...mine.invoices[0], reason: "price_differs" }] } },
      { ...passed, result: { invoices: [] } },
      { ...passed, result },
      { ...passed, status: "failed", result: mine },
      { round: 1, problems: [], result: mine },
    ];
    const answers = await Promise.all(wrong.map((check) => inbox("checked", { envelope, run_id, check })));
    expect(answers.map(({ status }) => status)).toEqual(wrong.map(() => 400));
    // The database says the same, whoever writes to it.
    const write = (sql: string) => as(KARACHI, ayesha.userId, (db) => db.query(sql, [run_id])).then(() => "written", (error: Error) => error.message);
    expect(await write(`UPDATE public.runs SET result = '{"invoices": []}' WHERE run_id = $1`)).toContain("violates check constraint");
    expect(await write("UPDATE public.runs SET result = '[]', status = 'passed', checked_at = now() WHERE run_id = $1")).toContain("violates check constraint");
    expect((await inbox("checked", { envelope, run_id, check: { ...passed, result: mine } })).status).toBe(200);
  });
});
