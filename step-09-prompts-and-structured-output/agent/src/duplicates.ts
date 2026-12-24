import type { Invoice } from "./records.ts";

// The same goods, whatever order the lines are in.
function goods(invoice: Invoice): string {
  return JSON.stringify(invoice.lines.map((line) => [line.sku ?? line.description, line.quantity, line.unitPrice]).sort());
}

// Finds every invoice that repeats an earlier one: same order, same goods, same amount.
// Code decides this, not the model: in our step 2 runs the model called a duplicate a match two times out of three.
// Returns the duplicate's number, and the number of the first invoice it repeats.
export function findDuplicates(invoices: Invoice[]): Map<string, string> {
  const first = new Map<string, string>();
  const duplicates = new Map<string, string>();
  // The sort keeps the listed order for invoices with the same date.
  for (const invoice of invoices.toSorted((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))) {
    if (invoice.poNumber === null) continue;
    const key = JSON.stringify([invoice.supplierId, invoice.poNumber, invoice.total, goods(invoice)]);
    const earlier = first.get(key);
    if (earlier === undefined) first.set(key, invoice.invoiceNumber);
    else duplicates.set(invoice.invoiceNumber, earlier);
  }
  return duplicates;
}
