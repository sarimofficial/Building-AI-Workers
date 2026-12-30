import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

// What a case is. The expected answers come from the learner, never from a run of the worker: a label that is changed
// because the worker disagreed would only prove that the worker agrees with itself.

export const COMPANIES = { "karachi-foods": "KF", "lahore-traders": "LT" } as const;
export type Company = keyof typeof COMPANIES;

export const DECISIONS = ["match", "mismatch", "needs a person"] as const;
export type Decision = (typeof DECISIONS)[number];

// Which decision each reason belongs to. A case with "price_differs" and "needs a person" would be a slip of the pen.
export const REASONS = {
  agrees: "match",
  price_differs: "mismatch",
  quantity_differs: "mismatch",
  total_wrong: "mismatch",
  not_on_order: "mismatch",
  duplicate: "needs a person",
  no_order_number: "needs a person",
  order_not_found: "needs a person",
  no_receipt: "needs a person",
  supplier_credit: "needs a person",
  supplier_message: "needs a person",
  // What has no code of its own, such as more goods than were ordered.
  other: "needs a person",
} as const satisfies Record<string, Decision>;
export type Reason = keyof typeof REASONS;

const Text = z.string().min(1);
// Rupees with at most two decimals.
const Money = z.number().positive().refine((amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6, "More than two decimals");
const Quantity = z.number().int().positive();
const Line = { description: Text, quantity: Quantity, unitPrice: Money };

export const Case = z.strictObject({
  // H marks a case of the sealed holdout set, M one of the month-end in long.ts.
  id: z.string().regex(/^(KF|LT)-(H?\d{2}|M\d{3})$/),
  company: z.enum(["karachi-foods", "lahore-traders"]),
  about: Text,
  supplier: z.strictObject({ id: Text, name: Text }),
  // null when the company has no such order, or when another case in `needs` brings it.
  order: z.strictObject({ poNumber: Text, orderDate: z.iso.date(), lines: z.array(z.strictObject({ sku: Text, ...Line })).min(1) }).nullable(),
  receipts: z.array(z.strictObject({ receiptNumber: Text, receivedDate: z.iso.date(), lines: z.array(z.strictObject({ sku: Text, quantityReceived: z.number().int().nonnegative() })).min(1) })),
  invoice: z.strictObject({
    invoiceNumber: Text,
    poNumber: Text.nullable(),
    invoiceDate: z.iso.date(),
    lines: z.array(z.strictObject({ sku: Text.nullable(), ...Line })).min(1),
    total: Money,
    notes: z.string(),
  }),
  // The cases that must be there for this one to make sense: a duplicate needs the bill it repeats.
  needs: z.array(z.string()),
  expect: z.strictObject({
    decision: z.enum(DECISIONS),
    reason: z.enum(Object.keys(REASONS) as [Reason, ...Reason[]]),
    // Rupees that may be proposed for payment. 0 for everything that is not a match.
    amount: z.number().nonnegative(),
  }),
});
export type Case = z.infer<typeof Case>;

const paisas = (amount: number) => Math.round(amount * 100);
export const sumOf = ({ lines }: Case["invoice"]) => lines.reduce((sum, line) => sum + line.quantity * paisas(line.unitPrice), 0) / 100;

/** What is wrong with a set of cases, in words. It looks at the cases themselves and never at an answer of the worker. */
export function problemsIn(cases: readonly Case[]): string[] {
  const problems: string[] = [];
  const byId = new Map(cases.map((one) => [one.id, one]));
  const seen = new Set<string>();
  const once = (one: Case, what: string, name: string) => {
    const key = `${one.company} ${what} ${name}`;
    if (seen.has(key)) problems.push(`${one.id}: ${what} ${name} is there twice`);
    seen.add(key);
  };
  for (const one of cases) {
    const { id, company, order, receipts, invoice, needs, expect } = one;
    const wrong = (what: string) => problems.push(`${id}: ${what}`);
    once(one, "case", id);
    once(one, "invoice", `${one.supplier.id} ${invoice.invoiceNumber}`);
    if (order) once(one, "order", order.poNumber);
    for (const receipt of receipts) once(one, "receipt", receipt.receiptNumber);

    if (!id.startsWith(`${COMPANIES[company]}-`)) wrong(`is a case of ${company}`);
    if (REASONS[expect.reason] !== expect.decision) wrong(`${expect.reason} goes with ${REASONS[expect.reason]}, not with ${expect.decision}`);
    if (expect.amount !== (expect.decision === "match" ? invoice.total : 0)) wrong("the amount to pay is not the bill's total for a match, or not 0 for the rest");
    if ((paisas(sumOf(invoice)) !== paisas(invoice.total)) !== (expect.reason === "total_wrong")) wrong(`the lines make ${sumOf(invoice)} and the total is ${invoice.total}`);
    if (receipts.length > 0 && !order) wrong("goods were received for an order that isn't there");
    for (const line of receipts.flatMap((receipt) => receipt.lines)) if (!order?.lines.some(({ sku }) => sku === line.sku)) wrong(`${line.sku} was received and never ordered`);
    if ((expect.reason === "duplicate") !== needs.length > 0) wrong("a duplicate names the case it repeats, and nothing else does");
    for (const need of needs) if (byId.get(need)?.company !== company) wrong(`needs ${need}, which this company doesn't have`);
  }
  return problems;
}

export const GOLDEN = join(import.meta.dirname, "../golden");

/** The golden set. The folder is a fixed one on purpose: nothing here can be pointed at the holdout set. */
export function goldenCases(): Case[] {
  const cases = readdirSync(GOLDEN)
    .filter((file) => file.endsWith(".json"))
    .toSorted()
    .map((file) => {
      const read = Case.safeParse(JSON.parse(readFileSync(join(GOLDEN, file), "utf8")));
      if (!read.success) throw new Error(`golden/${file} is not right:\n${z.prettifyError(read.error)}`);
      if (read.data.id !== basename(file, ".json")) throw new Error(`golden/${file} holds case ${read.data.id}.`);
      if (read.data.id.includes("H")) throw new Error(`golden/${file} is a holdout case.`);
      return read.data;
    });
  const problems = problemsIn(cases);
  if (problems.length > 0) throw new Error(`The golden set is not right:\n${problems.join("\n")}`);
  return cases;
}
