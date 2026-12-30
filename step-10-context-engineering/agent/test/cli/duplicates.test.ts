import { expect, it } from "vitest";
import { closedCopy, keyOf, planSession, settledByProgram } from "../../src/bills.ts";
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

it("takes a bill that a month-end job has for the first one, whatever its date says", () => {
  const taken = bill("A", first.lines, { invoiceDate: "2026-12-20" });
  const copy = bill("B", first.lines, { invoiceDate: "2026-12-01" });
  const other = bill("C", [line("SUGAR", 3)]);
  const open = [copy, other, taken];
  const plan = planSession(open, open, 1, 15, {}, { taken: new Map([[keyOf(taken), settledByProgram("A", "the job has it")]]) });
  expect(plan.mine.map((one) => one.invoiceNumber)).toEqual(["C"]);
  expect(plan.settled.map(([, one]) => [one.invoiceNumber, one.reason])).toEqual([["B", "duplicate of A"], ["A", "the job has it"]]);
});

it("knows a closed bill of the order as the first one, by the same rule", () => {
  const copyOf = (later: Invoice, bills: Invoice[], isCut = false) => {
    const copy = closedCopy(later, { bills, isCut });
    return copy && ("line" in copy ? [copy.line.code, copy.line.reason] : copy.repeat);
  };
  expect(copyOf(bill("B", first.lines), [first])).toEqual(["duplicate", "duplicate of A. A is from 2026-12-01 and is closed already"]);
  expect(copyOf(bill("B", [line("SALT", 1)]), [first])).toEqual(["duplicate", "SALT is on A too, for the same order. A is from 2026-12-01 and is closed already"]);
  expect(copyOf(bill("B", first.lines, { notes: "Please pay." }), [first])).toBe("its goods and its total are those of A. A is from 2026-12-01 and is closed already");
  // The rest of a part delivery, and a bill of somebody else.
  expect(copyOf(bill("B", [line("SUGAR", 3)]), [first])).toBeUndefined();
  expect(copyOf(bill("B", first.lines, { supplierId: "S-2" }), [first])).toBeUndefined();
  // Approved a moment ago, so it is among the closed ones itself.
  expect(copyOf(structuredClone(first), [first])).toBeUndefined();
  // Two closed bills with the same goods, and one of them has the number that this new bill uses again.
  const lastYear = bill("A", first.lines, { invoiceDate: "2025-12-01" });
  expect(copyOf(bill("A", [line("SUGAR", 3)]), [bill("Z", first.lines), lastYear])).toBeUndefined();
  expect(copyOf(first, [lastYear])).toEqual(["duplicate", "duplicate of A. A is from 2025-12-01 and is closed already"]);
  // Not all of them were given, so nobody can say that it is new.
  expect(copyOf(bill("B", [line("SUGAR", 3)]), [first], true)).toEqual(["other", expect.stringContaining("more closed bills than the program can look through")]);
});
