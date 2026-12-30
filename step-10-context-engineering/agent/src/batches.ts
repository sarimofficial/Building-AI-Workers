import type { Invoice } from "./records.ts";

export interface BatchPlan {
  batches: Invoice[][];
  // Invoices for one order that has more open invoices than fit in a batch.
  tooManyForOneOrder: Invoice[];
}

// Splits the invoices into batches. Invoices for the same order stay together, or no run could see that one is a duplicate.
export function planBatches(invoices: Invoice[], size: number): BatchPlan {
  const groups = new Map<string, Invoice[]>();
  for (const invoice of invoices) {
    const key = invoice.poNumber === null ? `none:${invoice.invoiceNumber}` : `order:${invoice.poNumber}`;
    const group = groups.get(key);
    if (group) group.push(invoice);
    else groups.set(key, [invoice]);
  }

  const batches: Invoice[][] = [];
  const tooManyForOneOrder: Invoice[] = [];
  for (const group of groups.values()) {
    if (group.length > size) {
      tooManyForOneOrder.push(...group);
      continue;
    }
    const fits = batches.find((batch) => batch.length + group.length <= size);
    if (fits) fits.push(...group);
    else batches.push([...group]);
  }
  return { batches, tooManyForOneOrder };
}
