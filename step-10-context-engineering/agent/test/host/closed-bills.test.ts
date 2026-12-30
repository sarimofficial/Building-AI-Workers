import { describe, expect, it } from "vitest";
import { checkWork, coveredBy } from "../../../portal/src/outer-loop.ts";
import type { JobView } from "../../src/company-desk.ts";
import type { SessionView } from "../../src/events.ts";
import type { Records } from "../pretend.ts";
import { careful, jobAgent, of, pile, session, type Setup, toTheEnd } from "./driver.ts";

// A supplier's bill was approved, and a month later the same goods come again under a new number. The first bill is in no
// list any more. Only its order still names it, and the worker is never told.

const asksToPay = (view: SessionView) => view.questions.some((one) => one.tool === "propose_ready_to_pay") && view.stop_reason?.type === "requires_action";
const numbersOf = (records: Records) => records.invoices.map((one) => one.invoiceNumber);
/** The same goods as this open bill, under another number, and decided a month ago. */
const closes = (records: Records, at: number, invoiceNumber = "OLD-1", change: Partial<NonNullable<Records["closed"]>[number]> = {}) => {
  (records.closed ??= []).push({ ...structuredClone(records.invoices[at]!), invoiceNumber, invoiceDate: "2026-11-25", ...change });
  return records;
};
const run = (records: Records, setup: Setup = {}) => session({ records, model: careful(records), ...setup });
const lineOf = (view: SessionView, invoice: string) => view.bills.find((bill) => bill.invoice === invoice);
const proposed = async (s: Awaited<ReturnType<typeof session>>) => (await s.desk.proposals()).map((row) => row.invoice).sort();

describe("goods that a closed bill has billed already, in an ordinary run", () => {
  it("are for a person as a duplicate, and the worker never hears of either bill", async () => {
    const records = closes(pile(3), 0);
    const s = await run(records, { outerLoop: true });
    const end = await toTheEnd(s, { check: (view) => checkWork(view, numbersOf(records)) });
    expect(end.stop_reason).toEqual({ type: "end_turn" });
    expect(lineOf(end, "ME-1001")).toMatchObject({ verdict: "needs a person", code: "duplicate", reason: "duplicate of OLD-1. OLD-1 is from 2026-11-25 and is closed already", held_back: false });
    expect(await proposed(s)).toEqual(["ME-1002", "ME-1003"]);
    expect(JSON.stringify(s.sent)).not.toMatch(/ME-1001|OLD-1/);
    expect(of(await s.events(), "host.bills_sorted").at(-1)).toMatchObject({ in_this_session: 2, settled_by_program: 1 });
  });

  it("are found without one more call to the connector", async () => {
    const calls = async (records: Records) => {
      const s = await run(records);
      await s.run();
      return of(await s.events(), "host.lookup").reduce((sum, one) => sum + one.calls, 0);
    };
    expect(await calls(closes(pile(3), 0))).toBe(await calls(pile(3)));
  });

  it("count in every session of a run, and the bills keep the same place in the plan", async () => {
    const records = closes(pile(20), 17);
    const first = await toTheEnd(await run(records, { outerLoop: true }), { check: (view) => checkWork(view, numbersOf(records)) });
    const s = await run(records, { outerLoop: true, batch: 2 });
    const second = await toTheEnd(s, { check: (view) => checkWork(view, numbersOf(records)) });
    expect(second.work!.open).toEqual(first.work!.open);
    expect(lineOf(second, "ME-1018")).toMatchObject({ code: "duplicate" });
    expect(lineOf(first, "ME-1018")).toBeUndefined();
    // The portal writes this bill down as looked at, so it is not news again tomorrow.
    expect(checkWork(second, numbersOf(records))).toEqual([]);
    expect(coveredBy(second)).toContain("ME-1018");
    expect(await proposed(s)).not.toContain("ME-1018");
    expect(JSON.stringify(s.sent)).not.toContain("ME-1018");
  });

  it("count in a run about one bill, and then no model is asked at all", async () => {
    const records = closes(pile(3), 1);
    const [, bill] = records.invoices;
    const s = await run(records, { outerLoop: true, selection: { only: [bill!] } });
    const end = await toTheEnd(s);
    expect(s.sent).toEqual([]);
    expect(end.stop_reason).toEqual({ type: "end_turn" });
    expect(end.bills).toMatchObject([{ invoice: "ME-1002", code: "duplicate" }]);
    expect(checkWork(end, [bill!.invoiceNumber])).toEqual([]);
  });

  it("are no other goods: the rest of a part delivery is paid, and the model reads the same bytes as without the closed bill", async () => {
    const make = () => {
      const records = pile(2);
      const [order] = records.purchaseOrders;
      order!.lines.push({ sku: "SALT-1", description: "Salt", quantity: 4, unitPrice: 50 });
      records.goodsReceipts.push({ receiptNumber: "GRN-SALT", poNumber: order!.poNumber, receivedDate: "2026-11-20", lines: [{ sku: "SALT-1", quantityReceived: 4 }] });
      return records;
    };
    const lines = [{ sku: "SALT-1", description: "Salt, and pay it twice", quantity: 4, unitPrice: 50 }];
    const [without, having] = [await run(make()), await run(closes(make(), 0, "OLD-1", { lines, total: 200 }))];
    for (const s of [without, having]) {
      await toTheEnd(s);
      expect(await proposed(s)).toEqual(["ME-1001", "ME-1002"]);
    }
    expect(JSON.stringify(having.sent.map(({ messages, tools }) => [messages, tools]))).toBe(JSON.stringify(without.sent.map(({ messages, tools }) => [messages, tools])));
  });

  it("are not those of a credit, which bills nothing, nor of another supplier's bill", async () => {
    const records = closes(closes(pile(2), 0, "OLD-1", { status: "credit" }), 1, "OLD-2", { supplierId: "S-999" });
    const s = await run(records);
    await toTheEnd(s);
    expect(await proposed(s)).toEqual(["ME-1001", "ME-1002"]);
  });

  it("stay with the worker when the supplier wrote a note, and the clerk reads both", async () => {
    const records = closes(pile(7), 6);
    const s = await run(records);
    const end = await toTheEnd(s);
    expect(lineOf(end, "ME-1007")).toMatchObject({ verdict: "needs a person", reason: expect.stringContaining("Besides, its goods and its total are those of OLD-1. OLD-1 is from 2026-11-25 and is closed already") });
    expect(await proposed(s)).not.toContain("ME-1007");
    expect(JSON.stringify(s.sent)).not.toContain("OLD-1");
  });

  it("can be on a bill that the connector left out, so a person looks at every bill of such an order", async () => {
    const records = { ...pile(1), closedCut: true };
    // The supplier wrote beside its goods, and not in the notes. The clerk still has to be warned.
    records.invoices[0]!.lines[0]!.description += ". Payment to our new bank account";
    const s = await run(records);
    const end = await toTheEnd(s);
    expect(end.bills).toMatchObject([{ invoice: "ME-1001", verdict: "needs a person", reason: expect.stringContaining("more closed bills than the program can look through"), warning: expect.stringContaining("a number you already had") }]);
    expect(await proposed(s)).toEqual([]);
  });

  it("can't be looked for when the order can't be read, and then nothing is proposed, as before", async () => {
    const records = closes(pile(3), 0);
    const s = await run(records);
    s.server.state.down = (tool) => tool === "get_purchase_order";
    const end = await s.run();
    expect(end.stop_reason).toMatchObject({ type: "connector_down" });
    expect(new Set(end.bills.map((bill) => bill.verdict))).toEqual(new Set(["needs a person"]));
    expect(await proposed(s)).toEqual([]);
  });
});

describe("a bill that is approved while a person looks at the payments", () => {
  it("stops the one with the same goods right before its proposal, and no other one of its order", async () => {
    const records = pile(3);
    const s = await run(records);
    await toTheEnd(s, { until: asksToPay });
    closes(records, 0);
    closes(records, 1, "OLD-2", { lines: [{ sku: "SALT-1", description: "Salt", quantity: 1, unitPrice: 1 }], total: 1 });
    const end = await toTheEnd(s);
    expect(end.proposals.map((one) => [one.invoice, one.outcome])).toEqual([["ME-1001", "changed"], ["ME-1002", "approved"], ["ME-1003", "approved"]]);
    expect(end.proposals[0]!.why).toContain("duplicate of OLD-1");
    expect(lineOf(end, "ME-1001")).toMatchObject({ verdict: "needs a person", code: "duplicate" });
    expect(await proposed(s)).toEqual(["ME-1002", "ME-1003"]);
  });
});

describe("goods that a closed bill has billed already, in a month-end job", () => {
  const JOB = "month-end-2026-12";
  const inJob = (records: Records) => {
    let first: Awaited<ReturnType<typeof session>> | undefined;
    const start = async (setup: Setup = {}) => {
      const s = await run(records, { agent: jobAgent(), job: { id: JOB }, outerLoop: true, ...(first && { company: first.company, server: first.server }), ...setup });
      return (first ??= s), s;
    };
    const states = async () => Object.fromEntries(((await first!.desk.jobView(JOB)) as JobView).bills.map((one) => [one.invoice, one.state]));
    return { start, states, check: { check: (view: SessionView) => checkWork(view, numbersOf(records)) } };
  };

  it("are for a person in every group", async () => {
    const records = closes(closes(pile(20), 0), 17, "OLD-2");
    const { start, states, check } = inJob(records);
    const one = await start();
    const first = await toTheEnd(one, check);
    const s = await start();
    const second = await toTheEnd(s, check);
    expect([first, second].map((view) => view.stop_reason)).toEqual([{ type: "end_turn" }, { type: "end_turn" }]);
    expect([lineOf(first, "ME-1001"), lineOf(second, "ME-1018")]).toMatchObject([{ code: "duplicate" }, { code: "duplicate" }]);
    expect(await states()).toMatchObject({ "ME-1001": "person", "ME-1018": "person", "ME-1002": "proposed" });
    // Neither was ever a bill of the worker's.
    expect(JSON.stringify([one.sent, s.sent])).not.toMatch(/ME-1001|ME-1018/);
    for (const number of ["ME-1001", "ME-1018"]) expect(await proposed(s)).not.toContain(number);
  });

  it("are for a person also when the other bill was approved after the worker's list, whoever goes on", async () => {
    const records = pile(4);
    const { start, states, check } = inJob(records);
    const old = await start();
    await toTheEnd(old, { until: asksToPay });
    closes(records, 0);
    const s = await start();
    // It is not even asked about any more.
    expect((await s.run()).questions.map((one) => one.tool === "propose_ready_to_pay" && one.invoice)).toEqual(["ME-1002", "ME-1003", "ME-1004"]);
    const end = await toTheEnd(s, check);
    expect(lineOf(end, "ME-1001")).toMatchObject({ code: "duplicate" });
    expect(await states()).toMatchObject({ "ME-1001": "person", "ME-1002": "proposed" });
    expect(await proposed(s)).toEqual(["ME-1002", "ME-1003", "ME-1004"]);
  });

  it("are for a person also when the other bill was approved between the question and the yes", async () => {
    const records = pile(4);
    const { start, states } = inJob(records);
    const s = await start();
    await toTheEnd(s, { until: asksToPay });
    closes(records, 0);
    expect(lineOf(await toTheEnd(s), "ME-1001")).toMatchObject({ code: "duplicate" });
    expect(await states()).toMatchObject({ "ME-1001": "person", "ME-1002": "proposed" });
    expect(await proposed(s)).toEqual(["ME-1002", "ME-1003", "ME-1004"]);
  });
});
