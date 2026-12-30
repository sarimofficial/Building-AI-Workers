import { MISMATCH_REASONS, type ReasonCode } from "../../shared/triage-result.ts";
import { recordNumber } from "./record-number.ts";
import type { GoodsReceipt, Invoice, OrderRecords, PurchaseOrder } from "./records.ts";

const rupees = (amount: number) => amount.toLocaleString("en-US");
// The reason for a match. A long bill is not written out in full.
export function agreement(invoice: Invoice): string {
  const { lines } = invoice;
  const goods = lines.length > 3 ? `${lines.length} lines` : lines.map((line) => `${rupees(line.quantity)} ${line.sku} at ${rupees(line.unitPrice)}`).join(", ");
  return `${goods}, total ${rupees(invoice.total)}: bill, order and delivery agree`;
}

// Order numbers and item codes on a bill are the supplier's own words. What looks like one is shown as it is. Anything else
// is cut and stands in quotes, so nobody takes it for the program's words.
export const asWritten = (text: string) => (recordNumber(text) === text ? text : `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`);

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
  // What the worker may name as well, or leave out (`isSecond` below).
  orAlso?: ReasonCode[];
  // False when only a person can settle it, for example because there is nothing to compare the bill with yet.
  isMismatch: boolean;
  // What a person has to find out, where the code "other" doesn't say it.
  question?: string;
}

// Words that say a paper is a credit or a return, in English and in Roman Urdu. The list doesn't decide whether a bill is
// held: any note does that. It only helps the clerk read the right reason first.
const CREDIT_WORDS = /\b(credit|return(s|ed)?|refund(ed)?|deduct(ed)?|less(ed)?|wapsi|wapas|kam kar)\b/i;
// A changed bank account is the best known way to steal a payment. My design call for step 09 keeps one code for every
// message and has the program put a warning beside this kind, so it can't get lost among friendly notes.
const MONEY_WORDS = /\b(bank|account|a\/c|acct|iban|raast|khat[ae]h?|easy ?paisa|jazz ?cash|u ?paisa|naya ?pay|sada ?pay|wallet|paise|transfer|routing)\b/i;
// A long number is one of an account, a wallet or a phone, and in such a letter each of them can be the thief's.
const LONG_NUMBER = /(\d[ -]?){10,}/;
const NOT_DUE_WORDS = /\b(pro[ -]?forma|quotation|(do not|don'?t) pay|not a (bill|demand)|bill nah[ie]n?)\b/i;

// Some suppliers write beside the name of the goods: "wapsi, 2 carton geelay". Their names often differ a little from the
// order's, and that alone says nothing. So here only words count that hardly belong to a name, and none that the order has
// for this item too. Whatever else is written there, only the worker can notice.
function besideTheGoods(words: RegExp, { lines }: Invoice, order?: PurchaseOrder): boolean {
  return lines.some(({ sku, description }) => {
    const names = (order?.lines ?? []).filter((line) => line.sku === sku).map((line) => line.description.toLowerCase());
    return [...description.toLowerCase().matchAll(new RegExp(words, "g"))].some(([word]) => !names.some((name) => name.includes(word)));
  });
}
/** For a copy of a bill, whose order nobody reads. So here a word counts too that is only a name. */
export const mayBeCredit = (invoice: Invoice): boolean => besideTheGoods(CREDIT_WORDS, invoice);

// My design call of 24 December 2026 (../../NOTES.md): a bill on which the supplier wrote anything at all is never
// proposed for payment, however well its figures agree. A model can miss what the words mean. This can't.
function whatIsWritten(invoice: Invoice, order: PurchaseOrder | undefined): Finding | undefined {
  const { notes } = invoice;
  if (CREDIT_WORDS.test(notes) || besideTheGoods(CREDIT_WORDS, invoice, order)) return { why: "the supplier wrote on it about a credit or a return, so it may not be a bill", code: "supplier_credit", also: [], isMismatch: false };
  const what = notes.trim() !== "" ? "something on it" : [MONEY_WORDS, NOT_DUE_WORDS].some((words) => besideTheGoods(words, invoice, order)) ? "more than a name beside the goods" : undefined;
  return what === undefined ? undefined : { why: `the supplier wrote ${what}, and a person has to read that before it is paid`, code: "supplier_message", also: [], isMismatch: false };
}

/** Without `order`, every such word beside the goods counts, also one that is only a name. */
export function warningOn(invoice: Invoice, order?: PurchaseOrder): string | undefined {
  const { notes, poNumber, lines } = invoice;
  // A supplier can write in every field of its own, also where a number belongs. An item code of my order is not its words.
  const codes = lines.map((line) => line.sku).filter((sku) => !order?.lines.some((one) => one.sku === sku));
  const isThere = LONG_NUMBER.test(notes) || MONEY_WORDS.test([notes, poNumber, ...codes].join(" \n")) || besideTheGoods(MONEY_WORDS, invoice, order);
  return isThere ? "The supplier's words have something in them that is used for bank accounts and ways to pay. Do they ask you to send the money anywhere else? Call them on a number you already had before this bill, and change nothing until they confirm it." : undefined;
}

const WHOSE_ORDER = "The bill names an order with another supplier. Which order is it for? Ask the supplier, or whoever ordered the goods.";
const EXTRA_GOODS = "Did somebody ask for the extra goods, or did the supplier send more than was ordered?";
// My decision of 24 December 2026 (../../NOTES.md): goods that came and were never ordered are not paid before a person has
// said that somebody wanted them. Less than was ordered is no problem: a part of an order may come, and be billed, alone.
function moreThanOrdered(invoice: Invoice, order: PurchaseOrder): string[] {
  const quantityOf = (lines: readonly { sku: string | null; quantity: number }[], sku: string) => total(lines.filter((line) => line.sku === sku).map((line) => line.quantity));
  const skus = [...new Set(order.lines.map((line) => line.sku))].filter((sku) => quantityOf(invoice.lines, sku) > quantityOf(order.lines, sku));
  return shortened(skus.map((sku) => `${rupees(quantityOf(invoice.lines, sku))} of ${sku} are billed and only ${rupees(quantityOf(order.lines, sku))} were ordered`));
}

export const orderOf = ({ purchaseOrders }: Pick<OrderRecords, "purchaseOrders">, { poNumber }: Invoice) => purchaseOrders.find((order) => order.poNumber === poNumber);

// The match rule again, in code. Returns what stands in the way of a match, or undefined when every figure agrees.
// The model gives the verdict, but only this can let it through: the model once passed a bill that was 10,000 rupees too high.
export function whyNotMatch(data: OrderRecords, invoice: Invoice): Finding | undefined {
  const order = orderOf(data, invoice);
  const written = whatIsWritten(invoice, order);
  // A return slip often has no order number. That it is no bill says more than the missing number.
  const nothingToCompare = (code: ReasonCode, why: string): Finding => (written?.code === "supplier_credit" ? { ...written, why: `${written.why}, and ${why}`, also: [code] } : { why, code, also: written ? [written.code] : [], isMismatch: false });
  if (invoice.poNumber === null) return nothingToCompare("no_order_number", "it has no purchase order number");
  if (!order) return nothingToCompare("order_not_found", `there is no purchase order ${asWritten(invoice.poNumber)}`);
  // The number alone is not enough: somebody else's order would otherwise pay for this supplier's bill. The worker's questions
  // don't ask about it, so the code stays the one that they lead to, and the clerk reads this first.
  const whose = order.supplierId === invoice.supplierId ? [] : [`order ${order.poNumber} is with another supplier, ${order.supplierId}`];
  const extra = moreThanOrdered(invoice, order);
  const receipts = data.goodsReceipts.filter((receipt) => receipt.poNumber === order.poNumber);
  if (receipts.length === 0) return nothingToCompare("no_receipt", [...whose, "there is no goods receipt yet", ...extra].join(", and "));
  const all = whatDiffers(invoice, order, receipts);
  const mistakes = all.filter((one) => !one.isSecond);
  const [main, ...others] = MISMATCH_REASONS.filter((code) => mistakes.some((one) => one.code === code));
  if (!main) {
    const doubts = [...whose, ...extra];
    if (written) return { ...written, why: [...doubts, written.why].join(", and ") };
    return doubts.length === 0 ? undefined : { why: doubts.join(", and "), code: "other", also: [], isMismatch: false, question: whose.length > 0 ? WHOSE_ORDER : EXTRA_GOODS };
  }
  const orAlso = MISMATCH_REASONS.filter((code) => !others.includes(code) && all.some((one) => one.isSecond && one.code === code));
  const whys = [main, ...others].flatMap((code) => mistakes.filter((one) => one.code === code).map((one) => one.why));
  return { why: [...whose, ...shortened(whys), ...extra].join("; "), code: main, also: written ? [...others, written.code] : others, orAlso, isMismatch: true };
}

const MOST_WHYS = 4;
const shortened = (whys: string[]) => (whys.length > MOST_WHYS ? [...whys.slice(0, MOST_WHYS), `${whys.length - MOST_WHYS} more differences`] : whys);
interface Mistake {
  code: (typeof MISMATCH_REASONS)[number];
  why: string;
  // What was never ordered was never received either. For me that is one mistake, not two, so the program doesn't name the
  // second. The instructions can be read either way there, so a list that does name it is not sent back.
  isSecond?: boolean;
}
// Every mistake on the bill, so a clerk writes to the supplier once and not once for each.
function whatDiffers(invoice: Invoice, order: PurchaseOrder, receipts: GoodsReceipt[]): Mistake[] {
  const mistakes: Mistake[] = [];
  const pricesOf = (sku: string | null) => order.lines.filter((ordered) => ordered.sku === sku).map((ordered) => ordered.unitPrice);
  for (const { sku, unitPrice } of invoice.lines) {
    const agreed = pricesOf(sku);
    if (agreed.length === 0) mistakes.push({ code: "not_on_order", why: `${sku === null ? "a line without an item code" : asWritten(sku)} is not on the order` });
    else if (!agreed.includes(unitPrice)) mistakes.push({ code: "price_differs", why: `${sku} is billed at ${rupees(unitPrice)} and was ordered at ${agreed.map(rupees).join(" or ")}` });
  }
  for (const sku of new Set(invoice.lines.map((line) => line.sku))) {
    const billed = total(invoice.lines.filter((line) => line.sku === sku).map((line) => line.quantity));
    const received = total(receipts.flatMap((receipt) => receipt.lines.filter((line) => line.sku === sku).map((line) => line.quantityReceived)));
    if (billed !== received) mistakes.push({ code: "quantity_differs", why: `${rupees(billed)} of ${sku} are billed and ${rupees(received)} were received`, isSecond: pricesOf(sku).length === 0 });
  }
  const sum = total(invoice.lines.map((line) => line.quantity * paisas(line.unitPrice))) / 100;
  if (paisas(sum) !== paisas(invoice.total)) mistakes.push({ code: "total_wrong", why: `the bill says ${rupees(invoice.total)} and its lines add up to ${rupees(sum)}` });
  return mistakes;
}
