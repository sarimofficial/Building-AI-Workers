import type { ReasonCode } from "./reasons.ts";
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
  code: ReasonCode;
  // False when there is nothing to compare the bill with yet. The rule sends such a bill to a person and doesn't call it a mismatch.
  isMismatch: boolean;
}

// Words that say a paper is a credit or a return, in English and in Roman Urdu. The list doesn't decide whether a bill is
// held: any note does that. It only helps the clerk read the right reason first.
const CREDIT_WORDS = /\b(credit|return(s|ed)?|refund(ed)?|deduct(ed)?|less(ed)?|wapsi|wapas|kam kar)\b/i;

// My design call of 24 December 2026 (../../NOTES.md): a bill on which the supplier wrote anything at all is never
// proposed for payment, however well its figures agree. A model can miss what the words mean. This can't.
function whatIsWritten({ notes }: Invoice): Finding | undefined {
  if (notes.trim() === "") return undefined;
  return CREDIT_WORDS.test(notes)
    ? { why: "the supplier wrote on it about a credit or a return, so it may not be a bill", code: "supplier_credit", isMismatch: false }
    : { why: "the supplier wrote something on it, and a person has to read that before it is paid", code: "supplier_message", isMismatch: false };
}

// The match rule again, in code. Returns the first thing that stands in the way of a match, or undefined when every figure agrees.
// The model gives the verdict, but only this can let it through: the model once passed a bill that was 10,000 rupees too high.
export function whyNotMatch(data: OrderRecords, invoice: Invoice): Finding | undefined {
  const written = whatIsWritten(invoice);
  // A return slip often has no order number. That it is no bill says more than the missing number.
  const nothingToCompare = (code: ReasonCode, why: string): Finding => (written?.code === "supplier_credit" ? { ...written, why: `${written.why}, and ${why}` } : { why, code, isMismatch: false });
  if (invoice.poNumber === null) return nothingToCompare("no_order_number", "it has no purchase order number");
  const order = data.purchaseOrders.find((po) => po.poNumber === invoice.poNumber);
  if (!order) return nothingToCompare("order_not_found", `there is no purchase order ${invoice.poNumber}`);
  const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === order.poNumber);
  if (receipts.length === 0) return nothingToCompare("no_receipt", "there is no goods receipt yet");
  const differs = whatDiffers(invoice, order, receipts);
  return differs ? { why: differs[1], code: differs[0], isMismatch: true } : written;
}

function whatDiffers(invoice: Invoice, order: PurchaseOrder, receipts: GoodsReceipt[]): [ReasonCode, string] | undefined {
  for (const line of invoice.lines) {
    const agreed = order.lines.filter((ordered) => ordered.sku === line.sku).map((ordered) => ordered.unitPrice);
    if (agreed.length === 0) return ["not_on_order", `${line.sku ?? "a line without an item code"} is not on the order`];
    if (!agreed.includes(line.unitPrice)) return ["price_differs", `${line.sku} is billed at ${rupees(line.unitPrice)} and was ordered at ${agreed.map(rupees).join(" or ")}`];
  }
  for (const sku of new Set(invoice.lines.map((line) => line.sku))) {
    const billed = total(invoice.lines.filter((line) => line.sku === sku).map((line) => line.quantity));
    const received = total(receipts.flatMap((receipt) => receipt.lines.filter((line) => line.sku === sku).map((line) => line.quantityReceived)));
    if (billed !== received) return ["quantity_differs", `${rupees(billed)} of ${sku} are billed and ${rupees(received)} were received`];
  }
  // Added up in paisas: rupees with decimals don't add up exactly in a computer.
  const paisas = (amount: number) => Math.round(amount * 100);
  const sum = total(invoice.lines.map((line) => line.quantity * paisas(line.unitPrice))) / 100;
  if (paisas(sum) !== paisas(invoice.total)) return ["total_wrong", `the bill says ${rupees(invoice.total)} and its lines add up to ${rupees(sum)}`];
  return undefined;
}
