import type { GoodsReceipt, Invoice, OrderRecords, PurchaseOrder } from "./records.ts";

const rupees = (amount: number) => amount.toLocaleString("en-US");
// The reason for a match. A long bill is not written out in full.
export function agreement(invoice: Invoice): string {
  const { lines } = invoice;
  const goods = lines.length > 3 ? `${lines.length} lines` : lines.map((line) => `${rupees(line.quantity)} ${line.sku} at ${rupees(line.unitPrice)}`).join(", ");
  return `${goods}, total ${rupees(invoice.total)}: bill, order and delivery agree`;
}

const total = (numbers: number[]) => numbers.reduce((sum, number) => sum + number, 0);

export interface Finding {
  // In the company's own figures.
  why: string;
  // False when there is nothing to compare the bill with yet. The rule sends such a bill to a person and doesn't call it a mismatch.
  isMismatch: boolean;
}

// The match rule again, in code. Returns the first thing that stands in the way of a match, or undefined when every figure agrees.
// The model gives the verdict, but only this can let it through: the model once passed a bill that was 10,000 rupees too high.
export function whyNotMatch(data: OrderRecords, invoice: Invoice): Finding | undefined {
  const nothingToCompare = (why: string): Finding => ({ why, isMismatch: false });
  if (invoice.poNumber === null) return nothingToCompare("it has no purchase order number");
  const order = data.purchaseOrders.find((po) => po.poNumber === invoice.poNumber);
  if (!order) return nothingToCompare(`there is no purchase order ${invoice.poNumber}`);
  const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === order.poNumber);
  if (receipts.length === 0) return nothingToCompare("there is no goods receipt yet");
  const why = whatDiffers(invoice, order, receipts);
  return why === undefined ? undefined : { why, isMismatch: true };
}

function whatDiffers(invoice: Invoice, order: PurchaseOrder, receipts: GoodsReceipt[]): string | undefined {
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
  // Added up in paisas: rupees with decimals don't add up exactly in a computer.
  const paisas = (amount: number) => Math.round(amount * 100);
  const sum = total(invoice.lines.map((line) => line.quantity * paisas(line.unitPrice))) / 100;
  if (paisas(sum) !== paisas(invoice.total)) return `the bill says ${rupees(invoice.total)} and its lines add up to ${rupees(sum)}`;
  return undefined;
}
