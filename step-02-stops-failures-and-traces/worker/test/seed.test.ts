import { describe, expect, it } from "vitest";
import { COMPANIES, loadCompany, type CompanyData } from "../src/data.ts";

// Facts about the data itself, not about how an invoice should be judged.
function facts(data: CompanyData) {
  const lineSum = (lines: { quantity: number; unitPrice: number }[]) =>
    lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const found = { price: [] as string[], short: [] as string[], total: [] as string[], noPo: [] as string[], noReceipt: [] as string[] };
  for (const invoice of data.invoices) {
    if (lineSum(invoice.lines) !== invoice.total) found.total.push(invoice.invoiceNumber);
    if (invoice.poNumber === null) {
      found.noPo.push(invoice.invoiceNumber);
      continue;
    }
    const order = data.purchaseOrders.find((po) => po.poNumber === invoice.poNumber);
    expect(order, `${invoice.invoiceNumber} names a real order`).toBeDefined();
    expect(order?.supplierId).toBe(invoice.supplierId);
    const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === invoice.poNumber);
    if (receipts.length === 0) {
      found.noReceipt.push(invoice.invoiceNumber);
      continue;
    }
    for (const line of invoice.lines) {
      const ordered = order?.lines.find((l) => l.sku === line.sku);
      const received = receipts.flatMap((r) => r.lines).filter((l) => l.sku === line.sku);
      if (ordered?.unitPrice !== line.unitPrice) found.price.push(invoice.invoiceNumber);
      if (received.reduce((sum, l) => sum + l.quantityReceived, 0) !== line.quantity) found.short.push(invoice.invoiceNumber);
    }
  }
  const orders = data.invoices.map((i) => i.poNumber).filter((po) => po !== null);
  return { ...found, billedTwice: [...new Set(orders.filter((po, i) => orders.indexOf(po) !== i))] };
}

describe("seed data", () => {
  it("has the planted problems for Karachi Foods, and no others", () => {
    expect(facts(loadCompany("karachi-foods"))).toEqual({
      price: ["POT-3301", "CP-0779"],
      short: ["IRM-1203", "MSD-5533"],
      total: [],
      noPo: ["WAPSI-41"],
      noReceipt: ["POT-3340"],
      billedTwice: ["KF-2005"],
    });
  });

  it("has the planted problems for Lahore Traders, and no others", () => {
    expect(facts(loadCompany("lahore-traders"))).toEqual({
      price: ["ADF-077", "CRP-630"],
      short: ["SB-10021"],
      total: ["PDS-458"],
      noPo: ["PDS-470", "RET/2026/15"],
      noReceipt: [],
      billedTwice: ["LT-7006"],
    });
  });

  it.each(COMPANIES)("%s has 15 invoices with different numbers", (company) => {
    const numbers = loadCompany(company).invoices.map((i) => i.invoiceNumber);
    expect(new Set(numbers).size).toBe(15);
  });

  it("the two companies share no suppliers or orders", () => {
    const [a, b] = COMPANIES.map((company) => loadCompany(company));
    const ids = (d?: CompanyData) => [...(d?.suppliers.map((s) => s.id) ?? []), ...(d?.purchaseOrders.map((p) => p.poNumber) ?? [])];
    expect(ids(a).filter((id) => ids(b).includes(id))).toEqual([]);
  });
});
