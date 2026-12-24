import { expect, it } from "vitest";
import { keyOf, planSession } from "../../src/bills.ts";
import { findDuplicates } from "../../src/duplicates.ts";
import type { Invoice } from "../../src/records.ts";

const line = (sku: string | null, quantity: number, unitPrice = 10): Invoice["lines"][number] => ({ sku, description: "goods", quantity, unitPrice });
const bill = (invoiceNumber: string, lines: Invoice["lines"], change: Partial<Invoice> = {}): Invoice => ({
  invoiceNumber,
  supplierId: "S-1",
  poNumber: "PO-1",
  invoiceDate: "2026-12-01",
  lines,
  total: lines.reduce((sum, one) => sum + one.quantity * one.unitPrice, 0),
  notes: "",
  ...change,
});
const first = bill("A", [line("RICE", 80), line("SALT", 5)]);
const found = (...later: Invoice[]) => [...findDuplicates([first, ...later])];

it("knows a bill that comes a second time, also with its lines in another order or cut into smaller ones", () => {
  expect(found(bill("B", first.lines))).toEqual([["B", { of: "A" }]]);
  expect(found(bill("B", first.lines.toReversed()))).toEqual([["B", { of: "A" }]]);
  expect(found(bill("B", [line("RICE", 50), line("SALT", 5), line("RICE", 30)]))).toEqual([["B", { of: "A" }]]);
  // The one with the earlier date is the first, wherever it stands in the list.
  expect(found(bill("B", first.lines, { invoiceDate: "2026-11-30" }))).toEqual([["A", { of: "B" }]]);
});

it("knows an item that is billed again for the same order, whatever else is on the bill", () => {
  expect(found(bill("B", [line("RICE", 80)]))).toEqual([["B", { of: "A", item: "RICE" }]]);
  expect(found(bill("B", [line("SUGAR", 1), line("SALT", 5, 9)]))).toEqual([["B", { of: "A", item: "SALT" }]]);
});

it("leaves two bills alone that share an order and no item, or an item and no order", () => {
  expect(found(bill("B", [line("SUGAR", 3)]))).toEqual([]);
  expect(found(bill("B", first.lines, { poNumber: "PO-2" }), bill("C", first.lines, { supplierId: "S-2" }), bill("D", first.lines, { poNumber: null }))).toEqual([]);
});

it("settles a second bill without the worker, unless the supplier wrote something on it", () => {
  const copy = bill("B", first.lines);
  const part = bill("C", [line("RICE", 80)]);
  const credit = bill("D", first.lines, { notes: "CREDIT NOTE. The whole lot came back." });
  const slip = bill("E", first.lines.map((one) => ({ ...one, description: "goods, wapsi" })));
  const open = [first, copy, part, credit, slip];
  const plan = planSession(open, open, 1, 15);
  expect(plan.settled.map(([, one]) => [one.invoiceNumber, one.code, one.reason])).toEqual([
    ["B", "duplicate", "duplicate of A"],
    ["C", "duplicate", "RICE is on A too, for the same order"],
    // The clerk decides about this one. It must not be thrown away as a copy when it is money for the company.
    ["E", "duplicate", "duplicate of A. But the supplier wrote beside its goods about a credit or a return, so it may not be a bill at all"],
  ]);
  // A credit for a whole open bill has the same goods and the same total. Its words must reach a reader.
  expect(plan.mine.map((one) => one.invoiceNumber)).toEqual(["A", "D"]);
  expect(plan.repeats).toEqual([[keyOf(credit), "its goods and its total are those of A"]]);
  expect(plan.sessionOf.every((one) => one.batch === 1)).toBe(true);
});
