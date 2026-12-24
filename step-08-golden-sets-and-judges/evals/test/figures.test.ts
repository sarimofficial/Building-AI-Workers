import { expect, test } from "vitest";
import { whyNotMatch } from "../../agent/src/checks.ts";
import { findDuplicates } from "../../agent/src/duplicates.ts";
import { COMPANIES, goldenCases } from "../src/cases.ts";
import { recordsOf } from "../src/seed.ts";

// Costs nothing and asks no model: does the program's own check, which stands between the worker and a payment, agree
// with the learner on every case, whatever the model says?
test("the program finds what the learner says is wrong with a bill, without a model", () => {
  for (const company of Object.keys(COMPANIES)) {
    const cases = goldenCases().filter((one) => one.company === company);
    const records = recordsOf(cases);
    const order = { purchaseOrders: records["purchase-orders"], goodsReceipts: records["goods-receipts"] };
    const duplicates = findDuplicates(records.invoices);
    for (const { id, invoice, expect: expected } of cases) {
      const found = duplicates.has(invoice.invoiceNumber) ? "duplicate" : (whyNotMatch(order, records.invoices.find((one) => one.invoiceNumber === invoice.invoiceNumber)!)?.code ?? "agrees");
      expect(found, id).toBe(expected.reason);
    }
  }
});
