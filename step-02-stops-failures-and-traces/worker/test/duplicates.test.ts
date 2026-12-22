import { describe, expect, it } from "vitest";
import { loadCompany, type Invoice } from "../src/data.ts";
import { findDuplicates } from "../src/duplicates.ts";
import { triageCompany } from "../src/triage.ts";
import { fakeModel, newLedger, reply, verdict } from "./fakes.ts";

const karachi = loadCompany("karachi-foods");
const line = (sku: string | null, quantity: number, unitPrice = 10) => ({ sku, description: "goods", quantity, unitPrice });
const invoice = (invoiceNumber: string, change: Partial<Invoice> = {}): Invoice => ({
  invoiceNumber,
  poNumber: "PO-1",
  supplierId: "S-1",
  invoiceDate: "2026-12-01",
  lines: [line("A", 1), line("B", 2)],
  total: 30,
  notes: "",
  ...change,
});

describe("finding duplicates", () => {
  it("finds the planted duplicate of each company, and nothing else", () => {
    expect([...findDuplicates(karachi.invoices)]).toEqual([["MSD-5547", "MSD-5510"]]);
    expect([...findDuplicates(loadCompany("lahore-traders").invoices)]).toEqual([["RFM-8851", "RFM-8829"]]);
  });

  it("holds the later invoice by date, not by its place in the list", () => {
    expect([...findDuplicates([invoice("late", { invoiceDate: "2026-12-05" }), invoice("early")])]).toEqual([["late", "early"]]);
  });

  it("holds every repeat, and names the first invoice each time", () => {
    expect([...findDuplicates([invoice("1"), invoice("2"), invoice("3")])]).toEqual([["2", "1"], ["3", "1"]]);
  });

  it("sees the same goods in another line order", () => {
    expect(findDuplicates([invoice("1"), invoice("2", { lines: [line("B", 2), line("A", 1)] })]).size).toBe(1);
  });

  it.each([
    ["another order", { poNumber: "PO-2" }],
    ["no order number", { poNumber: null }],
    ["another quantity", { lines: [line("A", 1), line("B", 1)] }],
    ["another amount", { total: 31 }],
    ["another supplier", { supplierId: "S-2" }],
  ])("does not call an invoice with %s a duplicate", (_, change) => {
    expect(findDuplicates([invoice("1", change), invoice("2")]).size).toBe(0);
  });

  it("does not call two invoices without an order number duplicates", () => {
    expect(findDuplicates([invoice("1", { poNumber: null }), invoice("2", { poNumber: null })]).size).toBe(0);
  });
});

describe("a duplicate in a job", () => {
  it("never reaches the model, and stays with a person whatever the model says", async () => {
    const { callModel, sent } = fakeModel(
      reply("tool_calls", null, [["call-a", "list_open_invoices", {}], verdict("MSD-5510"), verdict("MSD-5547", "match")]),
      reply("stop", "Done."),
    );
    const { lines } = await triageCompany({ data: karachi, trigger: "a test", callModel, ledger: newLedger() });
    expect(lines).toHaveLength(15);
    expect(lines.find((l) => l.invoiceNumber === "MSD-5547")).toMatchObject({ verdict: "needs a person", reason: "duplicate of MSD-5510" });
    expect(lines.find((l) => l.invoiceNumber === "MSD-5510")?.verdict).toBe("match");
    const [listed, , refused] = (sent[1]?.messages ?? []).filter((m) => m.role === "tool");
    expect(listed?.content).toContain("MSD-5510");
    expect(listed?.content).not.toContain("MSD-5547");
    expect(refused?.content).toContain("is_error");
  });
});
