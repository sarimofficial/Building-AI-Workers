import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Case, GOLDEN, goldenCases, problemsIn, REASONS } from "../src/cases.ts";
import { signOffRow } from "../src/sign-off.ts";

const cases = goldenCases();
const change = (id: string, edit: (one: Case) => void): string[] => {
  const copy = structuredClone(cases);
  edit(copy.find((one) => one.id === id)!);
  return problemsIn(copy);
};

test("the golden set has at least 40 cases, from both companies, and every reason is in it", () => {
  expect(cases.length).toBeGreaterThanOrEqual(40);
  for (const company of ["karachi-foods", "lahore-traders"]) expect(cases.filter((one) => one.company === company).length).toBeGreaterThanOrEqual(15);
  expect(new Set(cases.map((one) => one.expect.reason))).toEqual(new Set(Object.keys(REASONS)));
});

test("every problem planted in step 1 is in it", () => {
  const invoices = cases.map((one) => one.invoice.invoiceNumber);
  for (const planted of ["POT-3301", "IRM-1203", "MSD-5547", "WAPSI-41", "SB-10021", "ADF-077", "RFM-8851", "RET/2026/15"]) expect(invoices).toContain(planted);
});

test("a slip in a case is found", () => {
  expect(problemsIn(cases)).toEqual([]);
  expect(change("KF-01", (one) => (one.invoice.total += 1))).toHaveLength(2);
  expect(change("KF-01", (one) => (one.expect.decision = "mismatch"))).toHaveLength(2);
  expect(change("KF-02", (one) => (one.expect.amount = one.invoice.total))).toHaveLength(1);
  expect(change("KF-01", (one) => (one.company = "lahore-traders"))).toContain("KF-01: is a case of lahore-traders");
  expect(change("KF-01", (one) => (one.receipts[0]!.lines[0]!.sku = "NOT-ORDERED"))).toEqual(["KF-01: NOT-ORDERED was received and never ordered"]);
  expect(change("KF-11", (one) => (one.needs = ["LT-06"]))).toEqual(["KF-11: needs LT-06, which this company doesn't have"]);
  expect(change("KF-11", (one) => (one.needs = []))).toHaveLength(1);
  expect(change("KF-01", (one) => (one.invoice = structuredClone(cases.find(({ id }) => id === "KF-12")!.invoice)))).toHaveLength(2);
});

test("each case is as the learner confirmed it, and nothing else is signed off", () => {
  const rows = readFileSync(join(GOLDEN, "README.md"), "utf8").split(/\r?\n/).filter((line) => /`[0-9a-f]{12}` \|$/.test(line));
  expect(rows).toEqual(cases.map(signOffRow));
});
