import { z } from "zod";
import { WORKER_REASONS } from "./reasons.ts";
import type { HostTool } from "./resources.ts";
import { Verdict } from "./verdicts.ts";

// The tools that run in the host itself. The connector describes its own four.

const Number_ = z.string().max(64).describe("The invoice number exactly as your task gives it");
export const VerdictsInput = z.strictObject({
  verdicts: z
    .array(
      z.strictObject({
        invoice_number: Number_,
        verdict: Verdict,
        reason: z.enum(WORKER_REASONS).optional().describe("Only for a needs a person: supplier_credit for a credit or a return, supplier_message when what the supplier wrote is why a person must look, other for any other doubt of yours"),
        note: z.string().max(200).optional().describe("Only together with a reason: what is wrong, in words without any number"),
      }),
    )
    .min(1)
    .max(50)
    .describe("One entry for each invoice you have checked"),
});
export const ProposalInput = z.strictObject({ invoice_number: Number_ });
export const PageInput = z.strictObject({ url: z.url().max(500).describe("The full address, starting with https://") });

const INPUTS: Record<HostTool, z.ZodType> = { record_verdicts: VerdictsInput, propose_ready_to_pay: ProposalInput, fetch_page: PageInput };
const DESCRIPTIONS: Record<HostTool, string> = {
  record_verdicts:
    "Writes down your verdicts. Give all the invoices you have checked in one call, after you have looked up their orders and receipts. The program adds the figures. " +
    "A person sees the list first and says yes or no. It pays nothing and changes no company record.",
  propose_ready_to_pay:
    "Proposes that one invoice can be paid. Only for an invoice you have recorded as a match. A person sees the proposal and says yes or no. It pays nothing. " +
    "If the answer is no, leave that invoice and go on.",
  fetch_page: "Fetches one web page and returns the start of its text.",
};

export function hostTool(name: HostTool): { name: string; description: string; parameters: Record<string, unknown> } {
  const { $schema: _, ...parameters } = z.toJSONSchema(INPUTS[name]);
  return { name, description: DESCRIPTIONS[name], parameters };
}
