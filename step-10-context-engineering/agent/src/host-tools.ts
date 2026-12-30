import { z } from "zod";
import { MISMATCH_REASONS, PERSON_REASONS, triageJsonSchema } from "../../shared/triage-result.ts";
import type { HostTool } from "./resources.ts";

// The tools that run in the host itself. The connector describes its own four.

export const ProposalInput = z.strictObject({ invoice_number: z.string().max(64).describe("The invoice number exactly as your task gives it") });
export const PageInput = z.strictObject({ url: z.url().max(500).describe("The full address, starting with https://") });

// A bill and a code, and no room for words: a supplier's sentence must not get into the progress file through the worker.
export const OpenQuestionsInput = z.strictObject({
  questions: z
    .array(z.strictObject({ invoice_number: z.string().min(1).max(64).describe("The invoice number exactly as your task gives it"), reason: z.enum([...MISMATCH_REASONS, ...PERSON_REASONS]).describe("What a person still has to find out about") }))
    .min(1)
    .max(100),
});

const jsonSchemaOf = (input: z.ZodType) => {
  const { $schema: _, ...parameters } = z.toJSONSchema(input);
  return parameters;
};
const PARAMETERS: Record<HostTool, () => Record<string, unknown>> = { submit_triage: triageJsonSchema, propose_ready_to_pay: () => jsonSchemaOf(ProposalInput), fetch_page: () => jsonSchemaOf(PageInput), add_open_questions: () => jsonSchemaOf(OpenQuestionsInput) };
const DESCRIPTIONS: Record<HostTool, string> = {
  submit_triage:
    "Hands in your result. Give all the invoices you have checked in one call, after you have looked up their orders and receipts. " +
    "The program looks up every line you cite, and hands the result back to you when one is not in the records. A person sees the list before it counts. It pays nothing and changes no company record.",
  propose_ready_to_pay:
    "Proposes that one invoice can be paid. Only for an invoice you have handed in as a match. A person sees the proposal and says yes or no. It pays nothing. " +
    "If the answer is no, leave that invoice and go on.",
  fetch_page: "Fetches one web page and returns the start of its text.",
  add_open_questions: "Adds open questions to the progress file of this month-end job: an invoice of this group that you handed in, and the reason why a person has to look at it. Only after your result is recorded.",
};

export function hostTool(name: HostTool): { name: string; description: string; parameters: Record<string, unknown> } {
  return { name, description: DESCRIPTIONS[name], parameters: PARAMETERS[name]() };
}
