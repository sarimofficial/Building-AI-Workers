import { MISMATCH_REASONS, type ReasonCode } from "../../shared/triage-result.ts";
import type { GoodsReceipt, Invoice, OrderRecords, PurchaseOrder } from "./records.ts";

const rupees = (amount: number) => amount.toLocaleString("en-US");
// The reason for a match. A long bill is not written out in full.
export function agreement(invoice: Invoice): string {
  const { lines } = invoice;
  const goods = lines.length > 3 ? `${lines.length} lines` : lines.map((line) => `${rupees(line.quantity)} ${line.sku} at ${rupees(line.unitPrice)}`).join(", ");
  return `${goods}, total ${rupees(invoice.total)}: bill, order and delivery agree`;
}

const total = (numbers: number[]) => numbers.reduce((sum, number) => sum + number, 0);
// Money is compared in paisas: rupees with decimals don't add up exactly in a computer.
export const paisas = (amount: number) => Math.round(amount * 100);

export interface Finding {
  // In the company's own figures. With several mistakes: each of them, the main one first.
  why: string;
  // The main code: the first in my fixed order.
  code: ReasonCode;
  // The others on the same bill.
  also: ReasonCode[];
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
    ? { why: "the supplier wrote on it about a credit or a return, so it may not be a bill", code: "supplier_credit", also: [], isMismatch: false }
    : { why: "the supplier wrote something on it, and a person has to read that before it is paid", code: "supplier_message", also: [], isMismatch: false };
}

// A changed bank account is the best known way to steal a payment. My design call for step 09 keeps one code for every
// message and has the program put a warning beside this kind, so it can't get lost among friendly notes.
const MONEY_WORDS = /\b(bank|account|a\/c|acct|iban|raast|khat[ae]h?|easy ?paisa|jazz ?cash|transfer|routing|swift)\b/i;
export const warningOn = ({ notes }: Invoice): string | undefined =>
  MONEY_WORDS.test(notes) ? "The supplier writes about a bank account or a way to pay. Call them on a number you already had before this bill, and change nothing until they confirm it." : undefined;

// The match rule again, in code. Returns what stands in the way of a match, or undefined when every figure agrees.
// The model gives the verdict, but only this can let it through: the model once passed a bill that was 10,000 rupees too high.
export function whyNotMatch(data: OrderRecords, invoice: Invoice): Finding | undefined {
  const written = whatIsWritten(invoice);
  // A return slip often has no order number. That it is no bill says more than the missing number.
  const nothingToCompare = (code: ReasonCode, why: string): Finding => (written?.code === "supplier_credit" ? { ...written, why: `${written.why}, and ${why}`, also: [code] } : { why, code, also: written ? [written.code] : [], isMismatch: false });
  if (invoice.poNumber === null) return nothingToCompare("no_order_number", "it has no purchase order number");
  const order = data.purchaseOrders.find((po) => po.poNumber === invoice.poNumber);
  if (!order) return nothingToCompare("order_not_found", `there is no purchase order ${invoice.poNumber}`);
  const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === order.poNumber);
  if (receipts.length === 0) return nothingToCompare("no_receipt", "there is no goods receipt yet");
  const mistakes = whatDiffers(invoice, order, receipts);
  const [main, ...others] = MISMATCH_REASONS.filter((code) => mistakes.some((one) => one.code === code));
  if (!main) return written;
  const whys = [main, ...others].flatMap((code) => mistakes.filter((one) => one.code === code).map((one) => one.why));
  const shown = whys.length > MOST_WHYS ? [...whys.slice(0, MOST_WHYS), `${whys.length - MOST_WHYS} more differences`] : whys;
  return { why: shown.join("; "), code: main, also: written ? [...others, written.code] : others, isMismatch: true };
}

const MOST_WHYS = 4;
interface Mistake {
  code: (typeof MISMATCH_REASONS)[number];
  why: string;
}
// Every mistake on the bill, so a clerk writes to the supplier once and not once for each.
function whatDiffers(invoice: Invoice, order: PurchaseOrder, receipts: GoodsReceipt[]): Mistake[] {
  const mistakes: Mistake[] = [];
  const pricesOf = (sku: string | null) => order.lines.filter((ordered) => ordered.sku === sku).map((ordered) => ordered.unitPrice);
  for (const { sku, unitPrice } of invoice.lines) {
    const agreed = pricesOf(sku);
    if (agreed.length === 0) mistakes.push({ code: "not_on_order", why: `${sku ?? "a line without an item code"} is not on the order` });
    else if (!agreed.includes(unitPrice)) mistakes.push({ code: "price_differs", why: `${sku} is billed at ${rupees(unitPrice)} and was ordered at ${agreed.map(rupees).join(" or ")}` });
  }
  for (const sku of new Set(invoice.lines.map((line) => line.sku))) {
    // What was never ordered was never received either. That is one mistake, not two.
    if (pricesOf(sku).length === 0) continue;
    const billed = total(invoice.lines.filter((line) => line.sku === sku).map((line) => line.quantity));
    const received = total(receipts.flatMap((receipt) => receipt.lines.filter((line) => line.sku === sku).map((line) => line.quantityReceived)));
    if (billed !== received) mistakes.push({ code: "quantity_differs", why: `${rupees(billed)} of ${sku} are billed and ${rupees(received)} were received` });
  }
  const sum = total(invoice.lines.map((line) => line.quantity * paisas(line.unitPrice))) / 100;
  if (paisas(sum) !== paisas(invoice.total)) mistakes.push({ code: "total_wrong", why: `the bill says ${rupees(invoice.total)} and its lines add up to ${rupees(sum)}` });
  return mistakes;
}
