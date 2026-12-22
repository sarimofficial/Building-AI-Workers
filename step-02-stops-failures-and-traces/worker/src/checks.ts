import type { CompanyData, Invoice } from "./data.ts";

const rupees = (amount: number) => amount.toLocaleString("en-US");
const total = (numbers: number[]) => numbers.reduce((sum, number) => sum + number, 0);

// Does the arithmetic of the match rule again, in code. Returns the first figure that doesn't agree, or undefined when all do.
// The model gives the verdict, but only this can let a match through: it once passed a bill that was 10,000 rupees too high.
export function whyNotMatch(data: CompanyData, invoice: Invoice): string | undefined {
  if (invoice.poNumber === null) return "it has no purchase order number";
  const order = data.purchaseOrders.find((po) => po.poNumber === invoice.poNumber);
  if (!order) return `there is no purchase order ${invoice.poNumber}`;
  const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === order.poNumber);
  if (receipts.length === 0) return "there is no goods receipt yet";

  for (const line of invoice.lines) {
    const agreed = order.lines.filter((ordered) => ordered.sku === line.sku).map((ordered) => ordered.unitPrice);
    if (agreed.length === 0) return `${line.sku ?? "a line without an item code"} is not on the order`;
    if (!agreed.includes(line.unitPrice)) return `${line.sku} is billed at ${rupees(line.unitPrice)} and was ordered at ${agreed.map(rupees).join(" or ")}`;
  }
  for (const sku of new Set(invoice.lines.map((line) => line.sku))) {
    const billed = total(invoice.lines.filter((line) => line.sku === sku).map((line) => line.quantity));
    const received = total(receipts.flatMap((receipt) => receipt.lines.filter((line) => line.sku === sku).map((line) => line.quantityReceived)));
    if (billed !== received) return `${rupees(billed)} of ${sku} are billed and ${rupees(received)} were received`;
  }
  const sum = total(invoice.lines.map((line) => line.quantity * line.unitPrice));
  if (sum !== invoice.total) return `the bill says ${rupees(invoice.total)} and its lines add up to ${rupees(sum)}`;
  return undefined;
}
