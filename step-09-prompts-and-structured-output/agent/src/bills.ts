import type { ReasonCode } from "../../shared/triage-result.ts";
import { NOT_CHECKED, questionFor } from "./acceptance.ts";
import { planBatches } from "./batches.ts";
import { asWritten, mayBeCredit, warningOn } from "./checks.ts";
import { findDuplicates, type Repeat } from "./duplicates.ts";
import type { Invoice, InvoiceName } from "./records.ts";
import type { TriageLine } from "./verdicts.ts";

// Two suppliers can write the same number, and one supplier can use it again next year.
export const keyOf = ({ invoiceNumber, supplierId, invoiceDate }: InvoiceName) => JSON.stringify([supplierId, invoiceNumber, invoiceDate.slice(0, 4)]);

// No verdict on this one: a person has to start from the bill itself.
export const toPerson = (invoiceNumber: string, why: string): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason: `not checked: ${why}`, code: "held_back", also: [], question: NOT_CHECKED, reached: false, heldBack: true });
// The program itself knows why this one is for a person.
const settledByProgram = (invoiceNumber: string, reason: string, code: ReasonCode = "other"): TriageLine => ({ invoiceNumber, verdict: "needs a person", reason, code, also: [], question: questionFor(code), reached: true, heldBack: false });

const itemAgain = ({ of, item }: Repeat) => item && `${asWritten(item)} is on ${of} too, for the same order`;

export interface SessionPlan {
  // The bills this session's model gets.
  mine: Invoice[];
  // Every bill this session must account for at the end.
  answersFor: InvoiceName[];
  // The ones that no model needs to see, with their lines. The first session has them.
  settled: [key: string, line: TriageLine][];
  batches: number;
  // Bills in `mine` with goods that an earlier open bill has too, and what a clerk should read about that.
  repeats: [key: string, why: string][];
  // Which session answers for which bill. Whoever checks the work can count with this that every bill is in exactly one.
  sessionOf: { invoice: string; batch: number }[];
}
// What a run is about, when it isn't simply every open bill.
export interface Selection {
  // Only these, for a run that a supplier's webhook started. The others are still read, to find duplicates.
  only?: InvoiceName[] | undefined;
  // These changed, and the clerk hasn't said yet what to do. So no verdict on them.
  hold?: InvoiceName[] | undefined;
}

// Which of a company's open bills one session gets. The same bills always give the same plan, so session 2 of 2 needs nothing from session 1.
export function planSession(allNamed: InvoiceName[], open: Invoice[], batch: number, size: number, { only, hold = [] }: Selection = {}): SessionPlan {
  const wanted = only && new Set(only.map(keyOf));
  const held = new Set(hold.map(keyOf));
  const isWanted = (invoice: InvoiceName) => !wanted || wanted.has(keyOf(invoice));
  const named = allNamed.filter(isWanted);
  const settled: [string, TriageLine][] = [];
  // No model reads these bills, so the warning about a new bank account comes from here.
  const warnings = new Map(open.map((invoice) => [keyOf(invoice), warningOn(invoice)]));
  const settle = (invoice: InvoiceName, line: TriageLine) => settled.push([keyOf(invoice), { ...line, warning: warnings.get(keyOf(invoice)) }]);
  // Duplicates go to a person before any model call, so no reply of the model's can turn one into a match. One on which the
  // supplier wrote something goes to the worker all the same. It can be a credit for the whole bill, its words are for a
  // reader, and any note keeps it from being a match (checks.ts).
  const duplicates = findDuplicates(open);
  const sameNumber = Map.groupBy(open, ({ invoiceNumber }) => invoiceNumber);
  const toCheck = open.filter(isWanted).filter((invoice) => {
    const { invoiceNumber } = invoice;
    const earlier = duplicates.get(invoiceNumber);
    if (held.has(keyOf(invoice))) settle(invoice, settledByProgram(invoiceNumber, "this bill has changed since it was last checked, and the clerk has to say first what to do with it"));
    else if ((sameNumber.get(invoiceNumber)?.length ?? 0) > 1) {
      // The model names an invoice by its number, so with two of them nobody could tell which one a verdict is for.
      settle(invoice, settledByProgram(invoiceNumber, `another open invoice has the same number. This one is from supplier ${invoice.supplierId}, ${invoice.invoiceDate}`));
    } else if (earlier !== undefined && invoice.notes.trim() === "") settle(invoice, settledByProgram(invoiceNumber, `${itemAgain(earlier) ?? `duplicate of ${earlier.of}`}${mayBeCredit(invoice) ? ". But the supplier wrote beside its goods about a credit or a return, so it may not be a bill at all" : ""}`, "duplicate"));
    else return true;
    return false;
  });
  const { batches, tooManyForOneOrder } = planBatches(toCheck, size);
  for (const invoice of tooManyForOneOrder) settle(invoice, toPerson(invoice.invoiceNumber, `more than ${size} open invoices for order ${invoice.poNumber}`));
  const read = new Set(open.map(keyOf));
  for (const invoice of named) if (!read.has(keyOf(invoice))) settle(invoice, toPerson(invoice.invoiceNumber, "it was not open any more, or could not be read"));

  const placed = new Map([...settled.map(([key]): [string, number] => [key, 1]), ...batches.flatMap((group, i) => group.map((invoice): [string, number] => [keyOf(invoice), i + 1]))]);
  // 0: in no session. That can't happen, and if it does, the check of the whole list says so.
  const sessionOf = named.map((invoice) => ({ invoice: invoice.invoiceNumber, batch: placed.get(keyOf(invoice)) ?? 0 }));
  const mine = batches[batch - 1] ?? [];
  const repeats = mine.flatMap((invoice): [string, string][] => {
    const earlier = duplicates.get(invoice.invoiceNumber);
    return earlier ? [[keyOf(invoice), itemAgain(earlier) ?? `its goods and its total are those of ${earlier.of}`]] : [];
  });
  if (batch > 1) return { mine, answersFor: mine, settled: [], repeats, batches: batches.length, sessionOf };
  const keys = new Set([...settled.map(([key]) => key), ...mine.map(keyOf)]);
  return { mine, answersFor: named.filter((invoice) => keys.has(keyOf(invoice))), settled, repeats, batches: batches.length, sessionOf };
}
