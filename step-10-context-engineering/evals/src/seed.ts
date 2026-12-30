import type { Case } from "./cases.ts";

/** The records of one company, put together from its cases, in the form that the connector's own seeding takes. */
export function recordsOf(cases: readonly Case[]) {
  return {
    suppliers: [...new Map(cases.map(({ supplier }) => [supplier.id, supplier])).values()],
    "purchase-orders": cases.flatMap(({ order, supplier }) => (order ? [{ ...order, supplierId: supplier.id }] : [])),
    "goods-receipts": cases.flatMap(({ order, receipts }) => receipts.map((receipt) => ({ ...receipt, poNumber: order!.poNumber }))),
    invoices: cases.map(({ invoice, supplier }) => ({ ...invoice, supplierId: supplier.id })),
  };
}

/** These cases, and the ones that they need. */
export function withNeeded(all: readonly Case[], ids: readonly string[]): Case[] {
  const wanted = new Set(ids);
  for (const one of all) if (wanted.has(one.id)) for (const need of one.needs) wanted.add(need);
  const unknown = ids.filter((id) => !all.some((one) => one.id === id));
  if (unknown.length > 0) throw new Error(`There is no case ${unknown.join(", ")}.`);
  return all.filter(({ id }) => wanted.has(id));
}
