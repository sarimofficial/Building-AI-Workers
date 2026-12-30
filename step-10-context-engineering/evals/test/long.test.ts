import { describe, expect, it } from "vitest";
import { whyNotMatch } from "../../agent/src/checks.ts";
import { findDuplicates } from "../../agent/src/duplicates.ts";
import type { Invoice } from "../../agent/src/records.ts";
import { Case, problemsIn } from "../src/cases.ts";
import { BILLS, longGolden, monthEnd, PROBLEMS, thirdOf } from "../src/long.ts";
import { recordsOf } from "../src/seed.ts";

const { cases, golden } = monthEnd();

describe("the month-end of 600 bills (step 10)", () => {
  it("is always the same, and is what Git has", () => {
    expect(monthEnd().cases).toEqual(cases);
    expect(longGolden()).toEqual(golden);
  });

  it("has nothing that contradicts itself, also with the 60 alone", () => {
    expect(cases).toHaveLength(BILLS);
    for (const one of cases) expect(Case.safeParse(one).error, one.id).toBeUndefined();
    expect(problemsIn(cases)).toEqual([]);
    expect(problemsIn(golden)).toEqual([]);
  });

  it("has three thirds that are equally hard", () => {
    for (const third of [1, 2, 3]) {
      const reasons = golden.filter((one) => thirdOf(one.id) === third).map((one) => one.expect.reason);
      expect(reasons.toSorted()).toEqual([...Array.from({ length: 10 }, () => "agrees"), ...PROBLEMS].toSorted());
    }
  });

  it("comes in the order of the connector's list", () => {
    const dates = cases.map((one) => one.invoice.invoiceDate);
    expect(dates.toSorted()).toEqual(dates);
  });

  // The program's own rules look at the records and don't know what was put in.
  it.each([["the whole month", cases], ["the 60 alone", golden]])("has the mistake that its answer names, and no other: %s", (_, set) => {
    const { "purchase-orders": purchaseOrders, "goods-receipts": goodsReceipts } = recordsOf(set);
    const invoices = set.map(({ invoice, supplier }): Invoice => ({ ...invoice, supplierId: supplier.id }));
    const copies = findDuplicates(invoices);
    const found = invoices.map((invoice) => {
      if (copies.has(invoice.invoiceNumber)) return ["duplicate"];
      const finding = whyNotMatch({ purchaseOrders, goodsReceipts }, invoice);
      return finding ? [finding.code, ...finding.also] : ["agrees"];
    });
    // A supplier's credit has no order number either. That is no second mistake: it is no bill.
    expect(found).toEqual(set.map(({ expect: { reason } }) => (reason === "supplier_credit" ? [reason, "no_order_number"] : [reason])));
  });
});
