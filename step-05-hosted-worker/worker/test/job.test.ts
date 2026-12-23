import { describe, expect, it } from "vitest";
import type { Engine } from "../src/engine.ts";
import { planBatches } from "../src/batches.ts";
import { COMPANY_DAILY_DOLLARS } from "../src/limits.ts";
import type { Invoice } from "../src/records.ts";
import { triageCompany } from "../src/triage.ts";
import { COMPANIES, connectorFor, ENGINES, fails, loadSeed, newLedger, nobodyThere, reply, taskOf, verdict } from "./fakes.ts";

const karachi = loadSeed("karachi-foods");
const invoice = (invoiceNumber: string, poNumber: string | null): Invoice => ({
  invoiceNumber,
  poNumber,
  supplierId: "S-1",
  invoiceDate: "2026-12-01",
  lines: [],
  total: 0,
  notes: "",
});

describe.concurrent("batches", () => {
  it("splits 600 invoices into 40 batches of 15, each invoice once", () => {
    const invoices = Array.from({ length: 600 }, (_, i) => invoice(`I-${i}`, `PO-${i}`));
    const { batches } = planBatches(invoices, 15);
    expect(batches).toHaveLength(40);
    expect(batches.flat().map((i) => i.invoiceNumber).sort()).toEqual(invoices.map((i) => i.invoiceNumber).sort());
  });

  it("keeps two invoices for the same order in one batch, however far apart they are", () => {
    const invoices = [invoice("first", "PO-A"), ...Array.from({ length: 40 }, (_, i) => invoice(`I-${i}`, `PO-${i}`)), invoice("second", "PO-A")];
    const { batches } = planBatches(invoices, 15);
    expect(batches.every((batch) => batch.length <= 15)).toBe(true);
    const numbers = batches.map((batch) => batch.map((i) => i.invoiceNumber));
    expect(numbers.find((batch) => batch.includes("first"))).toContain("second");
  });

  it("does not treat invoices without an order number as one order", () => {
    expect(planBatches(Array.from({ length: 20 }, (_, i) => invoice(`I-${i}`, null)), 15).batches).toHaveLength(2);
  });
});

describe.concurrent.each(ENGINES)("a job, on %s", (_, fakeModel) => {
  const job = (engine: Engine, seed = karachi, ledger = newLedger()) => triageCompany({ company: seed.company, connector: connectorFor(seed), trigger: "a test", engine, ledger, ...nobodyThere() });

  it("sends every invoice to a person when one order has more than a batch holds", async () => {
    // Different amounts, so that none is a duplicate.
    const invoices = Array.from({ length: 16 }, (_, i) => ({ ...invoice(`I-${i}`, "PO-A"), total: i }));
    const { engine, sent } = fakeModel();
    const { lines } = await job(engine, { ...karachi, invoices });
    expect(sent).toHaveLength(0);
    expect(lines).toHaveLength(16);
    expect(lines[0]?.reason).toContain("more than 15 open invoices for order PO-A");
  });

  it("goes on with the next batch when one run fails, and still answers for every invoice", async () => {
    const invoices = Array.from({ length: 30 }, (_, i) => invoice(`I-${i}`, `PO-${i}`));
    const { engine } = fakeModel(fails(403), reply("tool_use", null, [verdict("I-15")]), reply("end_turn", "Done."));
    const { runs, lines } = await job(engine, { ...karachi, invoices });
    expect(runs.map((r) => r.stopReason)).toEqual(["failed", "finished"]);
    expect(lines).toHaveLength(30);
    expect(lines.filter((line) => line.reached).map((line) => line.invoiceNumber)).toEqual(["I-15"]);
  });

  it("calls no model once the company's daily limit is used up", async () => {
    const ledger = newLedger();
    ledger.add("karachi-foods", COMPANY_DAILY_DOLLARS);
    const { engine, sent } = fakeModel();
    const { lines } = await job(engine, karachi, ledger);
    expect(sent).toHaveLength(0);
    expect(lines).toHaveLength(15);
    // The duplicate costs nothing to find, so it is still named.
    const reasons = lines.map((line) => line.reason);
    expect(reasons.filter((reason) => reason === "not checked: the company's daily limit was used up")).toHaveLength(14);
    expect(reasons).toContain("duplicate of MSD-5510");
  });

  it("gives a run no more money than the company has left today", async () => {
    const ledger = newLedger();
    ledger.add("karachi-foods", COMPANY_DAILY_DOLLARS - 0.002);
    const { engine } = fakeModel(reply("end_turn", "Done."));
    const { runs } = await job(engine, karachi, ledger);
    expect(runs[0]?.limits.dollars).toBeCloseTo(0.002, 6);
  });

  it("counts each company's spending on its own, and starts again the next day", async () => {
    let day = "2026-12-22T23:00:00Z";
    const ledger = newLedger(() => new Date(day));
    const { engine } = fakeModel(reply("end_turn", "Done."));
    const { runs } = await job(engine, karachi, ledger);
    expect(ledger.today("karachi-foods")).toEqual({ dollars: runs[0]?.dollars, runs: 1 });
    expect(ledger.today("lahore-traders")).toEqual({ dollars: 0, runs: 0 });
    day = "2026-12-23T01:00:00Z";
    expect(ledger.today("karachi-foods")).toEqual({ dollars: 0, runs: 0 });
  });

  it.each(COMPANIES)("for %s has nothing of the other company in the conversation", async (company) => {
    const { engine, sent } = fakeModel(
      reply("tool_use", null, [
        ["call-a", "list_open_invoices", {}],
        ["call-b", "get_goods_receipt", { po_number: "KF-2001" }],
        ["call-c", "get_goods_receipt", { po_number: "LT-7001" }],
      ]),
      reply("end_turn", "Done."),
    );
    const { runs } = await job(engine, loadSeed(company));
    // The other company's order is an error, and none of its data is in the conversation.
    expect(runs[0]?.toolCalls.filter((call) => call.isError)).toHaveLength(1);
    const [otherSupplier, otherReceipt] = company === "karachi-foods" ? ["Ravi Flour Mills", "GR-901"] : ["Indus Rice Mills", "GR-501"];
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain(otherSupplier);
    expect(JSON.stringify(sent)).not.toContain(otherReceipt);
  });

  it("reads every page of the list, and finds a duplicate across pages", async () => {
    // 70 invoices are two pages. The last one repeats the first.
    const line = { sku: "A", description: "", quantity: 1, unitPrice: 5 };
    const invoices = Array.from({ length: 70 }, (_, i) => ({ ...invoice(`I-${i}`, i === 69 ? "PO-0" : `PO-${i}`), lines: [line], total: 5 }));
    const { engine } = fakeModel(...Array.from({ length: 5 }, () => reply("end_turn", "Done.")));
    const { lines } = await job(engine, { ...karachi, invoices });
    expect(lines.map((one) => one.invoiceNumber)).toEqual(invoices.map((one) => one.invoiceNumber));
    expect(lines.at(-1)?.reason).toBe("duplicate of I-0");
  });

  it("leaves an invoice alone that a person decided on while the worker was reading", async () => {
    const { engine, sent } = fakeModel(reply("end_turn", "Done."));
    const { lines } = await job(engine, { ...karachi, decided: ["IRM-1187"] });
    expect(taskOf(sent[0])).not.toContain("IRM-1187");
    expect(lines[0]).toEqual({ invoiceNumber: "IRM-1187", verdict: "needs a person", reason: "not checked: it was not open any more, or could not be read", reached: false, heldBack: true });
    expect(lines).toHaveLength(15);
  });

  it("sends two open invoices with one number to a person, each with its own line", async () => {
    const twins = [invoice("INV-1", "PO-A"), { ...invoice("INV-1", "PO-B"), supplierId: "S-2" }, { ...invoice("INV-1", "PO-C"), invoiceDate: "2025-12-01" }];
    const { engine, sent } = fakeModel(reply("end_turn", "Done."));
    const { lines } = await job(engine, { ...karachi, invoices: [...twins, invoice("INV-2", "PO-D")] });
    expect(taskOf(sent[0])).toContain('["INV-2"]');
    expect(lines.map((line) => line.invoiceNumber)).toEqual(["INV-2", "INV-1", "INV-1", "INV-1"]);
    expect(lines.slice(1).map((line) => [line.verdict, /supplier (\S+), (\S+)/.exec(line.reason)?.slice(1)])).toEqual([
      ["needs a person", ["S-1", "2026-12-01"]],
      ["needs a person", ["S-2", "2026-12-01"]],
      ["needs a person", ["S-1", "2025-12-01"]],
    ]);
  });
});
