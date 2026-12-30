import type { Invoice } from "./records.ts";

export interface Repeat {
  // The earlier bill.
  of: string;
  // An item that is on both. Undefined when everything is the same, the total too.
  item?: string;
}

const nameOf = ({ sku, description }: Invoice["lines"][number]) => sku ?? description;

// What is on a bill, whatever order its lines are in, and also when one line of 80 is written as 50 and 30.
function goods({ lines }: Invoice): string {
  const alike = Map.groupBy(lines, (line) => JSON.stringify([nameOf(line), line.unitPrice]));
  return JSON.stringify([...alike].map(([key, same]) => [key, same.reduce((sum, line) => sum + line.quantity, 0)]).sort());
}

// Finds every open invoice that asks for the same goods again: the same bill once more, or one with an item that an earlier
// open bill of this supplier has for the same order. A match has to bill everything that came of an item, so two bills
// for one item can't both be right.
// Code decides this, not the model: in our step 2 runs the model called a duplicate a match two times out of three.
// Returns the later invoice's number, with the earlier one. The first one stays as it is.
// `before`: bills that came first whatever their date says, because somebody has decided on them already. They get no
// result of their own: one of them can have the number that a later bill uses again.
export function findDuplicates(invoices: Invoice[], before: Invoice[] = []): Map<string, Repeat> {
  const seen = new Map<string, Invoice[]>();
  const duplicates = new Map<string, Repeat>();
  const isBefore = new Set(before);
  // The sort keeps the listed order for invoices with the same date.
  for (const invoice of [...before, ...invoices.toSorted((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))]) {
    if (invoice.poNumber === null) continue;
    const key = JSON.stringify([invoice.supplierId, invoice.poNumber]);
    const earlier = seen.get(key) ?? [];
    seen.set(key, [...earlier, invoice]);
    const same = earlier.find((one) => one.total === invoice.total && goods(one) === goods(invoice));
    const shares = earlier.flatMap((one) => one.lines.map(nameOf).filter((name) => invoice.lines.some((line) => nameOf(line) === name)).map((item): Repeat => ({ of: one.invoiceNumber, item })));
    const [found] = same ? [{ of: same.invoiceNumber }] : shares;
    if (found && !isBefore.has(invoice)) duplicates.set(invoice.invoiceNumber, found);
  }
  return duplicates;
}
