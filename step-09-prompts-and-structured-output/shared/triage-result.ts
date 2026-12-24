import { z } from "zod";

// What the worker hands in, defined once. The model's tool gets its JSON Schema from here, and the host, the outer loop
// and the connector parse with the same schema. So no two parts can have a different idea of what a result is.
//
// The schema holds the form: a decision from three, a reason from my list, a question whenever a person is needed. Whether
// a cited line is true is another matter, and only ../agent/src/evidence.ts can say that.

// ---------- The reason codes: my design call of 24 December 2026 (../NOTES.md) ----------

// In my fixed order. A bill with several of these mistakes gets the first as its main code, and the others beside it.
export const MISMATCH_REASONS = ["not_on_order", "price_differs", "quantity_differs", "total_wrong"] as const;
// other: no code fits, or two seem to. Then the question says what the doubt is.
export const PERSON_REASONS = ["supplier_credit", "no_order_number", "order_not_found", "no_receipt", "supplier_message", "other"] as const;
// Only the program gives these, so the schema doesn't let the worker claim them.
export const PROGRAM_REASONS = ["duplicate", "held_back"] as const;

export const ReasonCode = z.enum(["agrees", ...MISMATCH_REASONS, ...PERSON_REASONS, ...PROGRAM_REASONS]);
export type ReasonCode = z.infer<typeof ReasonCode>;

// ---------- The result ----------

const RecordNumber = z.string().min(1).max(64);
const Words = z.string().trim().min(1).max(200);

// The parts with an id are written once in the JSON Schema and named there, which keeps the model's tool short and readable.
const OrderLine = z.strictObject({ po_number: RecordNumber, sku: RecordNumber, unit_price: z.number() }).meta({ id: "OrderLine" });
const ReceiptLine = z.strictObject({ receipt_number: RecordNumber, sku: RecordNumber, quantity_received: z.number() }).meta({ id: "ReceiptLine" });
export type OrderLine = z.infer<typeof OrderLine>;
export type ReceiptLine = z.infer<typeof ReceiptLine>;

// What every decision has.
const Bill = {
  invoice_number: RecordNumber.describe("Exactly as your task gives it"),
  compared: z
    .strictObject({ order_lines: z.array(OrderLine).max(50), receipt_lines: z.array(ReceiptLine).max(100) })
    .meta({ id: "Compared", description: "The order and receipt lines of the items on this invoice, copied from the tools' answers. Empty lists when there are none" }),
  amounts: z
    .strictObject({
      billed: z.number().describe("The total on the invoice"),
      to_pay: z.number().nonnegative().describe("The same total for a match, 0 for everything else"),
    })
    .meta({ id: "Amounts" }),
  message_to_clerk: Words.describe("One short sentence, in words without any number"),
};

export const TriageEntry = z.discriminatedUnion(
  "decision",
  [
    z.strictObject({ decision: z.literal("match"), reason: z.literal("agrees"), ...Bill }),
    z.strictObject({
      decision: z.literal("mismatch"),
      reason: z.enum(MISMATCH_REASONS),
      other_reasons: z.array(z.enum(MISMATCH_REASONS)).max(3).describe("Any further mistake on the same invoice. Usually empty"),
      ...Bill,
    }),
    z.strictObject({
      decision: z.literal("needs_person"),
      reason: z.enum(PERSON_REASONS),
      question: Words.describe("What a person must find out to settle this invoice, in words without any number"),
      ...Bill,
    }),
  ],
  { error: "decision is match, mismatch or needs_person" },
);
export type TriageEntry = z.infer<typeof TriageEntry>;

export const TriageResult = z.strictObject({ invoices: z.array(TriageEntry).min(1).max(50).describe("One entry for each invoice you have checked") });
export type TriageResult = z.infer<typeof TriageResult>;

/** The same schema for the model's tool. Never written by hand, so it can't fall behind. */
export function triageJsonSchema(): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(TriageResult, { io: "input" });
  return schema;
}

// A field in the wrong place is named when it is one of mine, for example a question on a match. Any other name could be a
// supplier's words, so those are only counted.
const MY_FIELDS = new Set(["decision", "reason", "other_reasons", "question", ...Object.keys(Bill), ...["order_lines", "receipt_lines", "billed", "to_pay"], ...Object.keys(OrderLine.shape), ...Object.keys(ReceiptLine.shape)]);
function tooMany(keys: string[]): string {
  const mine = keys.filter((key) => MY_FIELDS.has(key));
  const strange = keys.length - mine.length;
  return [...(mine.length > 0 ? [`${mine.join(" and ")} ${mine.length === 1 ? "doesn't" : "don't"} belong here`] : []), ...(strange > 0 ? [`${strange} field${strange === 1 ? "" : "s"} too many`] : [])].join(", and ");
}

/**
 * What is wrong with the form of a result, one line for each problem, so that whoever made it can correct exactly that.
 * It names places and my own words, and nothing that stood in the result.
 */
export function problemsOf(error: z.ZodError, most = 5): string[] {
  const lines = error.issues.map((issue) => {
    const place = issue.path.map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`)).join("").replace(/^\./, "");
    return `${place || "the result"}: ${issue.code === "unrecognized_keys" ? tooMany(issue.keys) : issue.message}`.slice(0, 200);
  });
  return lines.length > most ? [...lines.slice(0, most), `and ${lines.length - most} more like these`] : lines;
}
