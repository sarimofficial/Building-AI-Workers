import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planBatches } from "../src/batches.ts";
import { COMPANIES, loadCompany, type Invoice } from "../src/data.ts";
import { COMPANY_DAILY_DOLLARS } from "../src/limits.ts";
import type { CallModel } from "../src/loop.ts";
import { triageCompany } from "../src/triage.ts";
import { fakeModel, newLedger, reply, verdict } from "./fakes.ts";

const karachi = loadCompany("karachi-foods");
const invoice = (invoiceNumber: string, poNumber: string | null): Invoice => ({
  invoiceNumber,
  poNumber,
  supplierId: "S-1",
  invoiceDate: "2026-12-01",
  lines: [],
  total: 0,
  notes: "",
});

describe("batches", () => {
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

describe("a job", () => {
  const job = (callModel: CallModel, data = karachi, ledger = newLedger()) => triageCompany({ data, trigger: "a test", callModel, ledger });

  it("sends every invoice to a person when one order has more than a batch holds", async () => {
    // Different amounts, so that none is a duplicate.
    const invoices = Array.from({ length: 16 }, (_, i) => ({ ...invoice(`I-${i}`, "PO-A"), total: i }));
    const { callModel, sent } = fakeModel();
    const { lines } = await job(callModel, { ...karachi, invoices });
    expect(sent).toHaveLength(0);
    expect(lines).toHaveLength(16);
    expect(lines[0]?.reason).toContain("more than 15 open invoices for order PO-A");
  });

  it("goes on with the next batch when one run fails, and still answers for every invoice", async () => {
    const invoices = Array.from({ length: 30 }, (_, i) => invoice(`I-${i}`, `PO-${i}`));
    const { callModel } = fakeModel(reply("something_new", null), reply("tool_calls", null, [verdict("I-15")]), reply("stop", "Done."));
    const { runs, lines } = await job(callModel, { ...karachi, invoices });
    expect(runs.map((r) => r.stopReason)).toEqual(["failed", "finished"]);
    expect(lines).toHaveLength(30);
    expect(lines.filter((line) => line.reached).map((line) => line.invoiceNumber)).toEqual(["I-15"]);
  });

  it("calls no model once the company's daily limit is used up", async () => {
    const ledger = newLedger();
    ledger.add("karachi-foods", COMPANY_DAILY_DOLLARS);
    const { callModel, sent } = fakeModel();
    const { lines } = await job(callModel, karachi, ledger);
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
    const { callModel } = fakeModel(reply("stop", "Done."));
    const { runs } = await job(callModel, karachi, ledger);
    expect(runs[0]?.limits.dollars).toBeCloseTo(0.002, 6);
  });

  it("counts each company's spending on its own, and starts again the next day", async () => {
    let day = "2026-12-22T23:00:00Z";
    const ledger = newLedger(() => new Date(day));
    const { callModel } = fakeModel(reply("stop", "Done."));
    const { runs } = await job(callModel, karachi, ledger);
    expect(ledger.today("karachi-foods")).toEqual({ dollars: runs[0]?.dollars, runs: 1 });
    expect(ledger.today("lahore-traders")).toEqual({ dollars: 0, runs: 0 });
    day = "2026-12-23T01:00:00Z";
    expect(ledger.today("karachi-foods")).toEqual({ dollars: 0, runs: 0 });
  });

  it.each(COMPANIES)("for %s never opens or sends another company's records", async (company) => {
    const opened: string[] = [];
    const data = loadCompany(company, (path) => {
      opened.push(path.replaceAll("\\", "/"));
      return readFileSync(path, "utf8");
    });
    const { callModel } = fakeModel(
      reply("tool_calls", null, [
        ["call-a", "list_open_invoices", {}],
        ["call-b", "get_goods_receipt", { purchase_order_number: "KF-2001" }],
        ["call-c", "get_goods_receipt", { purchase_order_number: "LT-7001" }],
      ]),
      reply("stop", "Done."),
    );
    const { runs } = await job(callModel, data);
    expect(opened).toHaveLength(4);
    expect(opened.every((path) => path.includes(`/data/${company}/`))).toBe(true);
    // The other company's order is an error, and none of its data is in the conversation.
    expect(runs[0]?.toolCalls.filter((call) => call.isError)).toHaveLength(1);
    const [otherSupplier, otherReceipt] = company === "karachi-foods" ? ["Ravi Flour Mills", "GR-901"] : ["Indus Rice Mills", "GR-501"];
    expect(JSON.stringify(runs[0]?.messages)).not.toContain(otherSupplier);
    expect(JSON.stringify(runs[0]?.messages)).not.toContain(otherReceipt);
  });
});
