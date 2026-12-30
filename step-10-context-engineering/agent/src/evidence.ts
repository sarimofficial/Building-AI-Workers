import type { ReasonCode, ReceiptLine, TriageEntry } from "../../shared/triage-result.ts";
import { type Finding, paisas } from "./checks.ts";
import { recordNumber } from "./record-number.ts";
import type { Invoice, OrderRecords } from "./records.ts";

// What the schema can't know: whether what the worker cites is true. Each cited line is looked up among this bill's own
// order and deliveries, which the program itself read through the connector with this person's permission. A line of
// another order, or of another company's, is not among them, so it is refused like one that was made up.
//
// A problem says which line is wrong and never what would be right: a worker that is told the answer only repeats it.

export interface Evidence {
  // A cited line that the records don't have, or an amount that isn't the bill's.
  untrue: string[];
  // Nothing in it is untrue, but it doesn't show what the decision rests on.
  gaps: string[];
}

export function checkEvidence(entry: TriageEntry, invoice: Invoice, records: OrderRecords): Evidence {
  const { order_lines: orderLines, receipt_lines: receiptLines } = entry.compared;
  const order = records.purchaseOrders.find((one) => one.poNumber === invoice.poNumber);
  const orderHas = order?.lines ?? [];
  const receipts = order ? records.goodsReceipts.filter((one) => one.poNumber === order.poNumber) : [];
  const untrue: string[] = [];

  for (const { po_number, sku, unit_price } of orderLines) {
    const cited = `the order line ${recordNumber(po_number)}, ${recordNumber(sku)}`;
    if (!order || po_number !== order.poNumber) untrue.push(`${cited} is not from this invoice's own order`);
    else if (!orderHas.some((line) => line.sku === sku)) untrue.push(`${cited} is not on that order`);
    else if (!orderHas.some((line) => line.sku === sku && line.unitPrice === unit_price)) untrue.push(`${cited} has another unit price on the order than the one you cite`);
  }
  for (const [place, { receipt_number, sku, quantity_received }] of receiptLines.entries()) {
    const cited = `the receipt line ${recordNumber(receipt_number)}, ${recordNumber(sku)}`;
    const receipt = receipts.find((one) => one.receiptNumber === receipt_number);
    const has = receipt?.lines.filter((line) => line.sku === sku && line.quantityReceived === quantity_received).length ?? 0;
    if (!receipt) untrue.push(`${cited} is not from a delivery for this invoice's order`);
    else if (!receipt.lines.some((line) => line.sku === sku)) untrue.push(`${cited} is not on that receipt`);
    else if (has === 0) untrue.push(`${cited} has another quantity on the receipt than the one you cite`);
    // Cited twice, a delivery would seem to be twice as big.
    else if (receiptLines.slice(0, place).filter((line) => isSame(line, { receipt_number, sku, quantity_received })).length >= has) untrue.push(`${cited} is cited more often than it is there`);
  }
  if (paisas(entry.amounts.billed) !== paisas(invoice.total)) untrue.push("amounts.billed is not the total on the invoice");

  const gaps: string[] = [];
  const toPay = entry.decision === "match" ? invoice.total : 0;
  if (paisas(entry.amounts.to_pay) !== paisas(toPay)) gaps.push(entry.decision === "match" ? "amounts.to_pay is not the total on the invoice" : "amounts.to_pay has to be 0 when it is not a match");
  const billed = new Set(invoice.lines.map((line) => line.sku));
  if (entry.decision === "match") {
    // This one can lead to a payment, so everything it rests on must be there.
    for (const sku of billed) {
      if (sku === null) continue;
      const deliveries = receipts.flatMap((one) => one.lines.filter((line) => line.sku === sku).map((line): ReceiptLine => ({ receipt_number: one.receiptNumber, sku, quantity_received: line.quantityReceived })));
      if (!orderLines.some((line) => line.sku === sku)) gaps.push(`the order line for ${recordNumber(sku)} is not cited`);
      if (deliveries.length === 0 || !deliveries.every((line) => receiptLines.some((cited) => isSame(cited, line)))) gaps.push(`not every receipt line for ${recordNumber(sku)} is cited`);
    }
  } else if (entry.decision === "mismatch" && orderLines.length === 0 && orderHas.some((line) => billed.has(line.sku))) gaps.push("no order line is cited, and there is one for an item on this invoice");
  return { untrue, gaps };
}

const isSame = (a: ReceiptLine, b: ReceiptLine) => a.receipt_number === b.receipt_number && a.sku === b.sku && a.quantity_received === b.quantity_received;

/** Everything the worker has to correct in one entry, in words that it can be given back. The form is right by now. */
export function problemsWith(entry: TriageEntry, invoice: Invoice, records: OrderRecords, finding: Finding | undefined): string[] {
  const { untrue, gaps } = checkEvidence(entry, invoice, records);
  // Another decision has another reason too, so one sentence is enough.
  const wrong = agrees(entry, finding) ? checkReason(entry, finding) : undefined;
  return [...(agrees(entry, finding) ? [] : [`the records don't agree with your decision "${entry.decision}". ${LOOK_AGAIN}`]), ...untrue, ...gaps, ...(wrong ? [wrong] : [])].slice(0, MOST_PROBLEMS);
}
// My design call (../../NOTES.md): a mistake that is certain gets its code, and a person looks where there is doubt. So a
// wrong figure is not something to be unsure about. Only that a paper is no bill at all, a reader knows better.
function agrees({ decision, reason }: TriageEntry, finding: Finding | undefined): boolean {
  if (decision === "match") return finding === undefined;
  if (decision === "mismatch") return finding?.isMismatch === true;
  return !finding?.isMismatch || reason === "supplier_credit";
}
const MOST_PROBLEMS = 6;
// The same words for every bill, so they never say what is wrong. They name the notes too. When they named only the order
// and the deliveries, a worker that had missed the supplier's note was sent to papers that were right (golden case KF-22).
const LOOK_AGAIN = "Read the whole invoice again, with its notes, then its order and its deliveries, and go through your questions from the top";

/** Whether the worker's reason codes are the ones the records show. Undefined: they are, or only a reader can say. */
export function checkReason(entry: TriageEntry, finding: Finding | undefined): string | undefined {
  if (entry.decision === "match") return undefined;
  if (entry.decision === "mismatch") {
    // Whether it is a mismatch at all, the check of the verdict says.
    if (!finding?.isMismatch) return undefined;
    if (entry.reason !== finding.code) return `your reason "${entry.reason}" is not the first mistake that the records show. Go through the questions again from the top`;
    const others: ReasonCode[] = finding.also.filter((code) => code !== "supplier_message" && code !== "supplier_credit");
    const given: ReasonCode[] = entry.other_reasons;
    const areRight = others.every((code) => given.includes(code)) && given.every((code) => others.includes(code) || finding.orAlso?.includes(code));
    return areRight ? undefined : "other_reasons are not the further mistakes that the records show. Compare every line, every quantity and the total";
  }
  const { reason } = entry;
  // That a paper is no bill, only a reader can say, and the program doesn't argue.
  if (reason === "supplier_credit") return undefined;
  // Where the program found nothing, there is no note on the bill. But beside the goods it knows only some words, so it
  // doesn't argue with a message that the worker saw there, and not with a plain doubt.
  if (finding ? reason === finding.code : reason === "other" || reason === "supplier_message") return undefined;
  // It takes a paper for a credit because of a word, and "no returns" has that word too. So it doesn't insist.
  if (finding?.code === "supplier_credit" && (reason === "supplier_message" || finding.also.includes(reason))) return undefined;
  return `your reason "${reason}" is not what the records show. Go through the questions again from the top`;
}
